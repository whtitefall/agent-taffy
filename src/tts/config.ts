export type EdgeTtsConfig = {
  provider: "edge";
  /** 微软 Edge 在线语音名，默认是可爱的通用女声“晓伊” */
  voice: string;
  rate?: string;
  pitch?: string;
};

/**
 * 语音设置。默认用 Edge 通用音色；"http" 和 "module" 是预留给自定义语音模型的接入点，
 * 不绑定任何具体模型，接什么由你决定（请只接你有使用权的声音）。
 */
export type TtsConfig =
  | { provider: "none" }
  | EdgeTtsConfig
  | {
      /** 调用一个返回音频的 HTTP 服务（本地或远程都可以） */
      provider: "http";
      /** URL 里的 {text} 会被替换成 URL 编码后的文本 */
      url: string;
      method?: "GET" | "POST";
      /** POST 的 JSON 模板，所有字符串值里的 {text} 会被替换成要朗读的文本 */
      body?: Record<string, unknown>;
      headers?: Record<string, string>;
      /**
       * 服务返回 JSON 而不是音频时，填 base64 音频所在的字段路径（如 "data.audio"）。
       * 不填则把响应体直接当音频（wav/mp3/ogg 等）。
       */
      audioField?: string;
      /** 返回 JSON 时音频的 MIME 类型，默认 audio/wav */
      audioMime?: string;
      /** 超时毫秒数，默认 60000 */
      timeoutMs?: number;
      /** 出错时改用默认音色朗读，默认 true */
      fallback?: boolean;
    }
  | {
      /** 加载你自己写的 JS 模块（.mjs），在里面调用任何语音模型 */
      provider: "module";
      /** 模块路径，相对路径以项目根目录为基准，例如 "tts-plugins/example.mjs" */
      path: string;
      /** 原样传给模块的 createTts(options) */
      options?: Record<string, unknown>;
      /** 出错时改用默认音色朗读，默认 true */
      fallback?: boolean;
    };

export const DEFAULT_EDGE_TTS: EdgeTtsConfig = {
  provider: "edge",
  voice: "zh-CN-XiaoyiNeural",
  rate: "+5%",
  pitch: "+15%",
};
