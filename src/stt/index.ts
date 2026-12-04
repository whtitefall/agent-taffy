import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { SttConfig } from "./config.js";
import { ensureModelFiles, findSenseVoice, SENSEVOICE_BASE_URL, SENSEVOICE_DIRNAME, SENSEVOICE_FILES } from "./model.js";

/**
 * 可插拔语音识别。渲染进程录好 16kHz 单声道音频交给主进程，这里转成文字。
 *
 *   - sensevoice：本地离线识别（默认，中文优先）
 *   - http：发给任何识别服务（通用接入点）
 *   - module：你自己写的 JS 模块（通用接入点）
 */
export interface SttInput {
  /** 单声道 PCM，取值范围 [-1, 1] */
  samples: Float32Array;
  sampleRate: number;
  /** 同一段音频编码成 16 位 WAV，方便直接上传 */
  wav: Buffer;
}

export interface SttProvider {
  transcribe(input: SttInput): Promise<string>;
  /** 提前加载模型（可选） */
  warmup?(): Promise<void>;
}

/**
 * "module" 提供者加载的模块需要满足的接口：
 *   export function createStt(options) { return { async transcribe({ samples, sampleRate, wav }) { return "文字" } } }
 * transcribe 返回字符串，或 { text } 对象。也可以用 default 导出代替 createStt。
 */
export interface SttPlugin {
  transcribe(input: SttInput): Promise<string | { text: string }> | string | { text: string };
}

export interface SttEnv {
  /** "module" 提供者相对路径的基准目录（项目根目录） */
  baseDir: string;
  /** 应用数据目录，默认的模型放在这里 */
  dataDir: string;
  /** 下载进度等状态提示 */
  onStatus?: (msg: string) => void;
}

class NoneStt implements SttProvider {
  async transcribe(): Promise<string> {
    throw new Error("语音输入已关闭（stt.provider 为 none）");
  }
}

class UnknownStt implements SttProvider {
  constructor(private provider: unknown) {}
  async transcribe(): Promise<string> {
    throw new Error(`config.json 里的 stt.provider "${String(this.provider)}" 不认识（可选 sensevoice / http / module / none）`);
  }
}

// ---------------- SenseVoice（本地） ----------------

type SherpaRecognizer = {
  createStream(): { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void };
  decodeAsync(stream: unknown): Promise<{ text?: string }>;
};

class SenseVoiceStt implements SttProvider {
  private recognizer: Promise<SherpaRecognizer> | null = null;
  constructor(
    private cfg: Extract<SttConfig, { provider: "sensevoice" }>,
    private env: SttEnv,
  ) {}

  private get dir(): string {
    return this.cfg.modelDir || path.join(this.env.dataDir, "models", SENSEVOICE_DIRNAME);
  }

  /** 模型已经下载过才预热，没下载过就等第一次用的时候再说 */
  async warmup(): Promise<void> {
    if (findSenseVoice(this.dir)) await this.load();
  }

  private load(): Promise<SherpaRecognizer> {
    if (!this.recognizer) {
      this.recognizer = (async () => {
        let paths = findSenseVoice(this.dir);
        if (!paths) {
          await ensureModelFiles(this.dir, SENSEVOICE_FILES, this.cfg.downloadBaseUrl || SENSEVOICE_BASE_URL, this.env.onStatus);
          paths = findSenseVoice(this.dir);
          if (!paths) throw new Error(`模型目录 ${this.dir} 里没有找到 model.int8.onnx 和 tokens.txt`);
        }
        let sherpa: { OfflineRecognizer: { createAsync(c: unknown): Promise<SherpaRecognizer> } };
        try {
          sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
        } catch (e) {
          throw new Error(`语音识别引擎加载失败，试试重新运行 npm install：${e instanceof Error ? e.message : e}`);
        }
        return sherpa.OfflineRecognizer.createAsync({
          featConfig: { sampleRate: 16000, featureDim: 80 },
          modelConfig: {
            senseVoice: {
              model: paths.model,
              language: this.cfg.language ?? "auto",
              useInverseTextNormalization: 1, // 加标点、数字转阿拉伯数字
            },
            tokens: paths.tokens,
            numThreads: this.cfg.numThreads ?? 2,
            provider: "cpu",
            debug: 0,
          },
        });
      })();
      this.recognizer.catch(() => (this.recognizer = null)); // 失败了下次重试
    }
    return this.recognizer;
  }

  async transcribe(input: SttInput): Promise<string> {
    const rec = await this.load();
    const stream = rec.createStream();
    stream.acceptWaveform({ samples: input.samples, sampleRate: input.sampleRate });
    const result = await rec.decodeAsync(stream);
    return (result.text ?? "").trim();
  }
}

// ---------------- HTTP ----------------

class HttpStt implements SttProvider {
  constructor(private cfg: Extract<SttConfig, { provider: "http" }>) {}

  async transcribe(input: SttInput): Promise<string> {
    const headers: Record<string, string> = { ...(this.cfg.headers ?? {}) };
    let body: BodyInit;
    if (this.cfg.format === "multipart") {
      const form = new FormData();
      for (const [k, v] of Object.entries(this.cfg.fields ?? {})) form.append(k, v);
      form.append(this.cfg.fileField ?? "file", new Blob([new Uint8Array(input.wav)], { type: "audio/wav" }), "speech.wav");
      body = form;
    } else {
      headers["content-type"] ??= "audio/wav";
      body = new Uint8Array(input.wav);
    }
    const res = await fetch(this.cfg.url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 60_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`识别服务返回 HTTP ${res.status}: ${raw.slice(0, 200)}`);

    const type = res.headers.get("content-type") ?? "";
    if (type.includes("json") || /^\s*[{[]/.test(raw)) {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return raw.trim();
      }
      const field = this.cfg.textField ?? "text";
      const value = getPath(json, field);
      if (typeof value !== "string") throw new Error(`识别服务的返回里没有找到文字字段 ${field}`);
      return value.trim();
    }
    return raw.trim();
  }
}

// ---------------- 自定义模块 ----------------

class ModuleStt implements SttProvider {
  private plugin: Promise<SttPlugin> | null = null;
  constructor(
    private cfg: Extract<SttConfig, { provider: "module" }>,
    private baseDir: string,
  ) {}

  private load(): Promise<SttPlugin> {
    if (!this.plugin) {
      const file = path.resolve(this.baseDir, this.cfg.path);
      const url = `${pathToFileURL(file).href}?v=${Date.now()}`;
      this.plugin = import(url).then(async (mod) => {
        const factory = mod.createStt ?? mod.default;
        const p = typeof factory === "function" ? await factory(this.cfg.options ?? {}) : factory;
        if (!p || typeof p.transcribe !== "function") {
          throw new Error(`${this.cfg.path} 需要导出 createStt(options)，并返回带 transcribe(audio) 的对象`);
        }
        return p as SttPlugin;
      });
      this.plugin.catch(() => (this.plugin = null));
    }
    return this.plugin;
  }

  async transcribe(input: SttInput): Promise<string> {
    const r = await (await this.load()).transcribe(input);
    const text = typeof r === "string" ? r : r?.text;
    if (typeof text !== "string") throw new Error("自定义识别模块需要返回字符串或 { text }");
    return text.trim();
  }
}

// ---------------- 工具函数 ----------------

/** Float32 PCM → 16 位单声道 WAV */
export function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

function getPath(obj: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

export function createStt(cfg: SttConfig, env: SttEnv): SttProvider {
  switch (cfg.provider) {
    case "sensevoice":
      return new SenseVoiceStt(cfg, env);
    case "http":
      return new HttpStt(cfg);
    case "module":
      return new ModuleStt(cfg, env.baseDir);
    case "none":
      return new NoneStt();
    default:
      return new UnknownStt((cfg as { provider?: unknown }).provider);
  }
}
