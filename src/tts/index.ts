import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import type { TtsConfig } from "../config.js";

/**
 * 可插拔语音合成。返回音频字节和 MIME 类型，由渲染进程播放。
 *
 * 关于声音：本项目不包含、也不会训练任何真人主播的声音克隆。
 * 默认用微软 Edge 的通用中文女声；如果你有某个声音模型的合法使用权，
 * 可以把它部署成本地 HTTP 服务（例如 GPT-SoVITS 的 api_v2），用 "http" 提供者接进来。
 */
export interface TtsProvider {
  synthesize(text: string): Promise<{ audio: Buffer; mime: string } | null>;
}

class NoneTts implements TtsProvider {
  async synthesize() {
    return null;
  }
}

class EdgeTts implements TtsProvider {
  private tts: MsEdgeTTS | null = null;
  constructor(private cfg: Extract<TtsConfig, { provider: "edge" }>) {}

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

  async synthesize(text: string) {
    const method = this.cfg.method ?? (this.cfg.body ? "POST" : "GET");
    const url = this.cfg.url.replaceAll("{text}", encodeURIComponent(text));
    const body = this.cfg.body ? JSON.stringify(fill(this.cfg.body, text)) : undefined;
    const res = await fetch(url, {
      method,
      body: method === "POST" ? body : undefined,
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...(this.cfg.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`TTS 服务返回 ${res.status}`);
    const mime = res.headers.get("content-type")?.split(";")[0] || "audio/wav";
    return { audio: Buffer.from(await res.arrayBuffer()), mime };
  }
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

export function createTts(cfg: TtsConfig): TtsProvider {
  switch (cfg.provider) {
    case "edge":
      return new EdgeTts(cfg);
    case "http":
      return new HttpTts(cfg);
    default:
      return new NoneTts();
  }
}
