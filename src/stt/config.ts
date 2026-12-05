/**
 * 语音输入（语音转文字）设置。
 * 默认用本地离线的 SenseVoice（中文优先，也能识别英、日、韩、粤语），第一次使用时自动下载模型。
 * "http" 和 "module" 是预留的通用接入点，可以换成任何识别服务或模型。
 */
export interface SttCommonConfig {
  /** 识别完直接发给塔菲；false 则填进输入框让你改完再发。默认 true */
  autoSend?: boolean;
  /** 开始/结束语音输入的全局快捷键，默认 Alt+V */
  hotkey?: string;
  /** 说完后停顿多久自动结束（毫秒），默认 1200 */
  silenceMs?: number;
  /** 一次最长录多少秒，默认 30 */
  maxSeconds?: number;
  /**
   * 免按键说话：push（默认，按快捷键或 🎤 才录音）、wake（麦克风常开，喊唤醒词再说）、
   * always（麦克风常开，听到的每句话都发给她）。在托盘或右键菜单里切换
   */
  listenMode?: ListenMode;
  /** wake 模式的唤醒词，默认 ["塔菲"]（“塔菲”另外认几个常见的同音写法） */
  wakeWords?: string[];
  /** 喊她开始的对话，她回完后多少秒内接着说不用再喊唤醒词，默认 8 */
  followUpSeconds?: number;
}

export type ListenMode = "push" | "wake" | "always";
export const LISTEN_MODES: ListenMode[] = ["push", "wake", "always"];

export type SttProviderConfig =
  | { provider: "none" }
  | {
      /** 本地离线识别（sherpa-onnx + SenseVoice Small） */
      provider: "sensevoice";
      /** auto / zh / en / ja / ko / yue，默认 auto（自动判断，中英混说也行） */
      language?: "auto" | "zh" | "en" | "ja" | "ko" | "yue";
      /** 模型目录，留空则放在应用数据目录下；里面需要 model.int8.onnx（或 model.onnx）和 tokens.txt */
      modelDir?: string;
      /** 模型下载地址前缀，默认 Hugging Face；网络不通时可以换成镜像 */
      downloadBaseUrl?: string;
      /** 推理线程数，默认 2 */
      numThreads?: number;
    }
  | {
      /** 把录音发给一个 HTTP 识别服务 */
      provider: "http";
      url: string;
      /**
       * raw（默认）：请求体就是 16kHz 单声道 WAV；
       * multipart：表单上传，字段名见 fileField（兼容常见的 /v1/audio/transcriptions 接口）
       */
      format?: "raw" | "multipart";
      /** multipart 时音频文件的字段名，默认 file */
      fileField?: string;
      /** multipart 时附带的其他表单字段，例如 { "model": "...", "language": "zh" } */
      fields?: Record<string, string>;
      headers?: Record<string, string>;
      /** 返回 JSON 时文字所在的字段路径，默认 text；返回纯文本则直接使用 */
      textField?: string;
      /** 超时毫秒数，默认 60000 */
      timeoutMs?: number;
    }
  | {
      /** 加载你自己写的 JS 模块（.mjs），在里面调用任何识别模型 */
      provider: "module";
      /** 模块路径，相对路径以项目根目录为基准，例如 "stt-plugins/example.mjs" */
      path: string;
      /** 原样传给模块的 createStt(options) */
      options?: Record<string, unknown>;
    };

export type SttConfig = SttCommonConfig & SttProviderConfig;

export const DEFAULT_STT_COMMON: Required<SttCommonConfig> = {
  autoSend: true,
  hotkey: "Alt+V",
  silenceMs: 1200,
  maxSeconds: 30,
  listenMode: "push",
  wakeWords: ["塔菲"],
  followUpSeconds: 8,
};

export const DEFAULT_STT: SttConfig = {
  ...DEFAULT_STT_COMMON,
  provider: "sensevoice",
  language: "auto",
};

/** 只有 sensevoice（或没写）才补默认的引擎设置；通用选项总是补默认值 */
export function resolveStt(user: Partial<SttConfig> | undefined): SttConfig {
  if (!user || !user.provider || user.provider === "sensevoice") return { ...DEFAULT_STT, ...(user ?? {}) } as SttConfig;
  return { ...DEFAULT_STT_COMMON, ...user } as SttConfig;
}
