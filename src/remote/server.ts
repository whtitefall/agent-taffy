import crypto from "node:crypto";
import fs from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";

/**
 * 手机遥控：在局域网里开一个小 HTTP 服务，让 iPhone（网页版或原生 App）当塔菲的遥控器。
 * Claude 仍然在这台电脑上跑（用电脑上登录的订阅额度），手机只收发文字、播放声音。
 *
 * 接口（除了 /api/health 和网页文件，都要带 Authorization: Bearer <token>）：
 *   GET  /api/health                  → { ok, app }
 *   GET  /api/info                    → { name, busy, pet: { name, cell, animations } | null, tts }
 *   GET  /api/pet/sheet               → 宠物 spritesheet 图片（只从电脑本地读取，仓库里没有素材）
 *   POST /api/chat     { text }       → NDJSON 流，每行一个事件（见 RemoteEvent）
 *   POST /api/permission { id, allow } → 回答 chat 流里的 permission 事件
 *   POST /api/cancel                  → 停止当前回答
 *   POST /api/new                     → 开始新对话
 *   POST /api/tts      { text }       → 用电脑上配置的语音朗读，返回音频字节
 */

export type RemoteEvent =
  | { type: "state"; state: string }
  | { type: "delta"; text: string }
  | { type: "tool"; detail: string }
  | { type: "permission"; id: string; tool: string; detail: string }
  | { type: "done"; text: string }
  | { type: "error"; message: string };

export interface RemoteSink {
  onState(state: string): void;
  onTextDelta(delta: string): void;
  onTool(detail: string): void;
  onDone(fullText: string): void;
  onError(message: string): void;
  askPermission(toolName: string, detail: string): Promise<boolean>;
}

export interface RemotePet {
  name: string;
  sheet: Buffer;
  mime: string;
  cell: { w: number; h: number };
  animations: Record<string, { row: number; durations: number[] }>;
}

export interface RemoteDeps {
  /** 跑一轮对话；返回的 Promise 在这一轮结束（done 或 error）后完成 */
  runTurn(text: string, sink: RemoteSink): Promise<void>;
  busy(): boolean;
  cancel(): void;
  newConversation(): void;
  getPet(): RemotePet | null;
  synthesize(text: string, signal: AbortSignal): Promise<{ audio: Buffer; mime: string } | null>;
  ttsEnabled(): boolean;
}

export interface RemoteOptions {
  port: number;
  token: string;
  host?: string;
  /** 默认只接受局域网/本机地址的连接 */
  allowPublic?: boolean;
  /** 手机网页文件所在目录 */
  webDir?: string;
  /** 等手机回答权限请求的最长时间，超时按拒绝处理 */
  permissionTimeoutMs?: number;
}

const MAX_BODY = 64 * 1024;
const MAX_TEXT = 8000;

export function generateToken(): string {
  return crypto.randomBytes(18).toString("base64url");
}

/** 本机在局域网里的 IPv4 地址，给手机连接用 */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === "IPv4" && !a.internal) out.push(a.address);
    }
  }
  // 常见家用网段排前面
  return out.sort((a, b) => rank(a) - rank(b));
  function rank(ip: string) {
    if (ip.startsWith("192.168.")) return 0;
    if (ip.startsWith("10.")) return 1;
    if (isPrivate(ip)) return 2;
    return 3;
  }
}

/** 私有网段、本机、链路本地、CGNAT（Tailscale 等）地址 */
export function isPrivate(addr: string | undefined): boolean {
  if (!addr) return false;
  let ip = addr;
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip === "::1" || ip.toLowerCase().startsWith("fe80:") || /^f[cd]/i.test(ip)) return true;
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

function tokenOk(header: string | undefined, token: string): boolean {
  if (!token || !header?.startsWith("Bearer ")) return false;
  const a = crypto.createHash("sha256").update(header.slice(7)).digest();
  const b = crypto.createHash("sha256").update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "请求太大了");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* 下面统一报错 */
  }
  throw new HttpError(400, "请求内容不是 JSON 对象");
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function json(res: ServerResponse, status: number, body: unknown) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": data.length, "cache-control": "no-store" });
  res.end(data);
}

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export class RemoteServer {
  private server: Server | null = null;
  private pending = new Map<string, { resolve(v: boolean): void; timer: NodeJS.Timeout }>();
  private activeTurn = false;

  constructor(private deps: RemoteDeps, private opts: RemoteOptions) {}

  get port(): number {
    const a = this.server?.address();
    return a && typeof a === "object" ? a.port : this.opts.port;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = createServer((req, res) => {
      this.handle(req, res).catch((e) => {
        if (res.headersSent) return res.destroy();
        if (e instanceof HttpError) json(res, e.status, { error: e.message });
        else {
          console.warn("[remote]", e);
          json(res, 500, { error: "电脑端出错了" });
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.opts.port, this.opts.host ?? "0.0.0.0", () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.server = server;
  }

  async stop(): Promise<void> {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve(false);
      this.pending.delete(id);
    }
    const s = this.server;
    this.server = null;
    if (!s) return;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections();
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (!this.opts.allowPublic && !isPrivate(req.socket.remoteAddress)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = url.pathname;

    if (!p.startsWith("/api/")) return this.serveStatic(p, req, res);
    if (p === "/api/health" && req.method === "GET") return json(res, 200, { ok: true, app: "agent-taffy" });
    if (!tokenOk(req.headers.authorization, this.opts.token)) throw new HttpError(401, "配对码不对，请在电脑上重新扫码");

    const route = `${req.method} ${p}`;
    switch (route) {
      case "GET /api/info": {
        const pet = this.deps.getPet();
        return json(res, 200, {
          name: pet?.name ?? "塔菲",
          busy: this.deps.busy(),
          pet: pet ? { name: pet.name, cell: pet.cell, animations: pet.animations } : null,
          tts: this.deps.ttsEnabled(),
        });
      }
      case "GET /api/pet/sheet": {
        const pet = this.deps.getPet();
        if (!pet) throw new HttpError(404, "电脑上没有找到宠物素材");
        res.writeHead(200, { "content-type": pet.mime, "content-length": pet.sheet.length, "cache-control": "private, max-age=3600" });
        res.end(pet.sheet);
        return;
      }
      case "POST /api/chat":
        return this.chat(req, res);
      case "POST /api/permission": {
        const body = await readJson(req);
        const id = typeof body.id === "string" ? body.id : "";
        const p = this.pending.get(id);
        if (!p) throw new HttpError(404, "这个请求已经过期了");
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.resolve(body.allow === true);
        return json(res, 200, { ok: true });
      }
      case "POST /api/cancel":
        this.deps.cancel();
        return json(res, 200, { ok: true });
      case "POST /api/new":
        this.deps.newConversation();
        return json(res, 200, { ok: true });
      case "POST /api/tts":
        return this.tts(req, res);
    }
    throw new HttpError(404, "没有这个接口");
  }

  private async chat(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) throw new HttpError(400, "说点什么吧");
    if (text.length > MAX_TEXT) throw new HttpError(413, "一次说的太长了");
    if (this.activeTurn || this.deps.busy()) throw new HttpError(409, "本小姐还在忙上一件事呢，等一下下～");

    this.activeTurn = true;
    res.writeHead(200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    });
    res.flushHeaders();
    let open = true;
    const emit = (ev: RemoteEvent) => {
      if (open && !res.writableEnded) res.write(JSON.stringify(ev) + "\n");
    };
    // 手机断开（锁屏、切到后台）时这一轮继续在电脑上跑完，只是不再推送
    res.on("close", () => (open = false));
    const keepAlive = setInterval(() => open && res.write("\n"), 15000);
    const myPermissions = new Set<string>();

    try {
      await this.deps.runTurn(text, {
        onState: (state) => emit({ type: "state", state }),
        onTextDelta: (d) => emit({ type: "delta", text: d }),
        onTool: (detail) => emit({ type: "tool", detail }),
        onDone: (full) => emit({ type: "done", text: full }),
        onError: (message) => emit({ type: "error", message }),
        askPermission: (tool, detail) => {
          if (!open) return Promise.resolve(false);
          const id = crypto.randomUUID();
          myPermissions.add(id);
          return new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
              this.pending.delete(id);
              resolve(false);
            }, this.opts.permissionTimeoutMs ?? 120_000);
            this.pending.set(id, { resolve, timer });
            emit({ type: "permission", id, tool, detail });
          });
        },
      });
    } finally {
      clearInterval(keepAlive);
      for (const id of myPermissions) {
        const p = this.pending.get(id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(id);
          p.resolve(false);
        }
      }
      this.activeTurn = false;
      if (!res.writableEnded) res.end();
    }
  }

  private async tts(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) throw new HttpError(400, "没有要朗读的文字");
    if (text.length > MAX_TEXT) throw new HttpError(413, "要朗读的文字太长了");
    const ac = new AbortController();
    res.on("close", () => ac.abort());
    const r = await this.deps.synthesize(text, ac.signal);
    if (!r) {
      res.writeHead(204).end();
      return;
    }
    res.writeHead(200, { "content-type": r.mime, "content-length": r.audio.length, "cache-control": "no-store" });
    res.end(r.audio);
  }

  private serveStatic(p: string, req: IncomingMessage, res: ServerResponse) {
    const dir = this.opts.webDir;
    if (!dir || (req.method !== "GET" && req.method !== "HEAD")) throw new HttpError(404, "没有这个页面");
    const rel = p === "/" ? "index.html" : decodeURIComponent(p).replace(/^\/+/, "");
    const file = path.resolve(dir, rel);
    if (!file.startsWith(path.resolve(dir) + path.sep)) throw new HttpError(404, "没有这个页面");
    let data: Buffer;
    try {
      data = fs.readFileSync(file);
    } catch {
      throw new HttpError(404, "没有这个页面");
    }
    res.writeHead(200, {
      "content-type": STATIC_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      "content-length": data.length,
      "cache-control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : data);
  }
}
