import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_EDGE_TTS, type EdgeTtsConfig, type TtsConfig } from "./config.js";
import { withReadiness } from "./ready.js";

/**
 * 可插拔语音合成。返回音频字节和 MIME 类型，由渲染进程播放。
 *
 * 内置三种来源：
 *   - edge：微软 Edge 在线通用音色
 *   - http：任何返回音频的 HTTP 服务（自定义模型接入点之一）
 *   - module：你自己写的 JS 模块（自定义模型接入点之二，最灵活）
 *
 * 默认通过 http 调用本机 Taffy-Bert-VITS2，模型权重位于应用数据目录。
 */
export interface TtsResult {
  audio: Buffer;
  mime: string;
}

export interface TtsProvider {
  /** 返回 null 表示这句不朗读；signal 用于打断正在进行的合成 */
  synthesize(text: string, signal?: AbortSignal): Promise<TtsResult | null>;
  dispose?(): void;
}

/**
 * "module" 提供者加载的模块需要满足的接口：
 *   export function createTts(options) { return { async synthesize(text, signal) { ... } } }
 * synthesize 返回 { audio, mime }，audio 可以是 Buffer / Uint8Array / ArrayBuffer；返回 null 表示不读。
 * 也可以用 default 导出代替 createTts。
 */
export interface TtsPlugin {
  synthesize(text: string, signal?: AbortSignal): Promise<TtsPluginResult | null> | TtsPluginResult | null;
  dispose?(): void;
}
export interface TtsPluginResult {
  audio: Buffer | Uint8Array | ArrayBuffer;
  mime?: string;
}

class NoneTts implements TtsProvider {
  async synthesize() {
    return null;
  }
}

/** config.json 里写了不认识的提供者（拼错了，或者是别的版本写进去的）：交给 FallbackTts 改用默认音色并提示 */
class UnknownTts implements TtsProvider {
  constructor(private provider: unknown) {}
  async synthesize(): Promise<TtsResult | null> {
    throw new Error(`config.json 里的 tts.provider "${String(this.provider)}" 不认识（可选 edge / http / module / none）`);
  }
}

class EdgeTts implements TtsProvider {
  private tts: MsEdgeTTS | null = null;
  constructor(private cfg: EdgeTtsConfig) {}

  private async client(): Promise<MsEdgeTTS> {
    if (!this.tts) {
      const t = new MsEdgeTTS();
      await t.setMetadata(this.cfg.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      this.tts = t;
    }
    return this.tts;
  }

  async synthesize(text: string) {
    try {
      const t = await this.client();
      const { audioStream } = t.toStream(escapeXml(text), { rate: this.cfg.rate, pitch: this.cfg.pitch });
      const chunks: Buffer[] = [];
      for await (const c of audioStream) chunks.push(c as Buffer);
      return { audio: Buffer.concat(chunks), mime: "audio/mpeg" };
    } catch (e) {
      this.tts = null; // 连接断了下次重建
      throw e;
    }
  }
}

class HttpTts implements TtsProvider {
  constructor(private cfg: Extract<TtsConfig, { provider: "http" }>) {}

  async synthesize(text: string, signal?: AbortSignal) {
    const timeoutMs = this.cfg.timeoutMs ?? 60_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("TTS 的 timeoutMs 必须是正数");
    const timeout = AbortSignal.timeout(timeoutMs);
    const method = this.cfg.method ?? (this.cfg.body ? "POST" : "GET");
    const url = this.cfg.url.replaceAll("{text}", encodeURIComponent(text));
    const body = method === "POST" && this.cfg.body ? JSON.stringify(fill(this.cfg.body, text)) : undefined;
    try {
      const res = await fetch(url, {
        method,
        body,
        headers: { ...(body ? { "content-type": "application/json" } : {}), ...(this.cfg.headers ?? {}) },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => "");
        let detail = raw.slice(0, 200);
        try {
          const j = JSON.parse(raw) as { detail?: unknown };
          if (typeof j?.detail === "string") detail = j.detail;
        } catch {
          /* 不是 JSON，原样显示 */
        }
        throw new Error(`TTS 服务返回 HTTP ${res.status}${detail ? `：${detail}` : ""}`);
      }

      if (this.cfg.audioField) {
        const json = (await res.json()) as unknown;
        const value = getPath(json, this.cfg.audioField);
        if (typeof value !== "string" || !value) throw new Error(`语音服务的返回里没有找到字段 ${this.cfg.audioField}`);
        return decodeBase64Audio(value, this.cfg.audioMime ?? "audio/wav");
      }

      const mime = res.headers.get("content-type")?.split(";")[0]?.trim() || "audio/wav";
      if (!mime.startsWith("audio/") && mime !== "application/octet-stream") {
        throw new Error(`TTS 服务返回的内容不是音频（${mime}）。如果它返回 JSON，请在配置里设置 audioField`);
      }
      const audio = Buffer.from(await res.arrayBuffer());
      if (!audio.length) throw new Error("TTS 服务返回了空音频");
      return { audio, mime: mime === "application/octet-stream" ? "audio/wav" : mime };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (timeout.aborted) throw new Error(`TTS 请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
      throw error;
    }
  }
}

class ModuleTts implements TtsProvider {
  private plugin: Promise<TtsPlugin> | null = null;
  constructor(
    private cfg: Extract<TtsConfig, { provider: "module" }>,
    private baseDir: string,
  ) {}

  private load(): Promise<TtsPlugin> {
    if (!this.plugin) {
      const file = path.resolve(this.baseDir, this.cfg.path);
      // 加时间戳，托盘里“重新加载语音设置”时能读到改过的代码
      const url = `${pathToFileURL(file).href}?v=${Date.now()}`;
      this.plugin = import(url).then(async (mod) => {
        const factory = mod.createTts ?? mod.default;
        const p = typeof factory === "function" ? await factory(this.cfg.options ?? {}) : factory;
        if (!p || typeof p.synthesize !== "function") {
          throw new Error(`${this.cfg.path} 需要导出 createTts(options)，并返回带 synthesize(text) 的对象`);
        }
        return p as TtsPlugin;
      });
      this.plugin.catch(() => (this.plugin = null)); // 加载失败下次重试
    }
    return this.plugin;
  }

  async synthesize(text: string, signal?: AbortSignal) {
    const plugin = await this.load();
    const r = await plugin.synthesize(text, signal);
    if (!r) return null;
    return { audio: toBuffer(r.audio), mime: r.mime || "audio/wav" };
  }

  dispose() {
    this.plugin?.then((p) => p.dispose?.()).catch(() => {});
    this.plugin = null;
  }
}

/** 自定义语音出错时改用默认音色，保证塔菲总能说话；主动打断（signal）时不兜底 */
class FallbackTts implements TtsProvider {
  private disposed = false;
  constructor(
    private primary: TtsProvider,
    private backup: TtsProvider,
    private onFallback?: (err: unknown) => void,
  ) {}

  async synthesize(text: string, signal?: AbortSignal) {
    if (this.disposed) throw new DOMException("语音已卸载", "AbortError");
    try {
      return await this.primary.synthesize(text, signal);
    } catch (e) {
      if (this.disposed || signal?.aborted) throw e;
      this.onFallback?.(e);
      return this.backup.synthesize(text, signal);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.primary.dispose?.();
    this.backup.dispose?.();
  }
}

function toBuffer(a: Buffer | Uint8Array | ArrayBuffer): Buffer {
  if (Buffer.isBuffer(a)) return a;
  if (a instanceof ArrayBuffer) return Buffer.from(a);
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength);
}

function decodeBase64Audio(value: string, defaultMime: string): TtsResult {
  const m = /^data:([^;,]+)(?:;[^,]*)?,(.*)$/s.exec(value);
  return m
    ? { audio: Buffer.from(m[2]!, "base64"), mime: m[1]! }
    : { audio: Buffer.from(value, "base64"), mime: defaultMime };
}

function getPath(obj: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function fill(v: unknown, text: string): unknown {
  if (typeof v === "string") return v.replaceAll("{text}", text);
  if (Array.isArray(v)) return v.map((x) => fill(x, text));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, text)]));
  return v;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
}

/** 朗读前清理：去掉代码块、Markdown 符号，太长就只读第一段 */
export function speakable(text: string, max = 200): string {
  let t = text.replace(/```[\s\S]*?```/g, "（代码略）").replace(/[`*_#>|]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1");
  t = t.replace(/\s+/g, " ").trim();
  if (t.length > max) {
    const cut = t.slice(0, max);
    const end = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"), cut.lastIndexOf("~"));
    t = end > 40 ? cut.slice(0, end + 1) : cut + "……";
  }
  return t;
}

/**
 * @param baseDir   "module" 提供者相对路径的基准目录（项目根目录）
 * @param onFallback 自定义语音出错、改用默认音色时回调
 */
export function createTts(cfg: TtsConfig, baseDir = process.cwd(), onFallback?: (err: unknown) => void, ensureReady?: () => Promise<void>): TtsProvider {
  switch (cfg.provider) {
    case "edge":
      return new EdgeTts(cfg);
    case "http":
    case "module": {
      const primary = cfg.provider === "http" ? new HttpTts(cfg) : new ModuleTts(cfg, baseDir);
      const custom = cfg.provider === "http" && ensureReady ? withReadiness(primary, ensureReady) : primary;
      return cfg.fallback === false ? custom : new FallbackTts(custom, new EdgeTts(DEFAULT_EDGE_TTS), onFallback);
    }
    case "none":
      return new NoneTts();
    default:
      // 不认识的提供者也别直接哑掉：用默认音色，并提示配置写错了
      return new FallbackTts(new UnknownTts((cfg as { provider?: unknown }).provider), new EdgeTts(DEFAULT_EDGE_TTS), onFallback);
  }
}
