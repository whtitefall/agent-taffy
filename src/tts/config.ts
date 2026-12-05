export type EdgeTtsConfig = {
  provider: "edge";
  /** 微软 Edge 在线语音名，默认是可爱的通用女声“晓伊” */
  voice: string;
  rate?: string;
  pitch?: string;
};

export interface LocalTaffyServiceConfig {
  /** 旧版与 2.3 使用不同的安装环境，不根据自定义端口猜测模型版本。 */
  version: "original" | "2.3";
  /** TTS 安装目录（包含 venv 和 model）；留空使用此版本的默认目录。 */
  dataDir?: string;
  device?: "auto" | "cuda" | "cpu";
}

/**
 * 语音设置。默认调用本机 Taffy-Bert-VITS2；也支持 Edge 和自定义语音模块。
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
      /** 打开桌宠时自动启动/复用已安装的本地塔菲；false 则由外部管理服务。 */
      localService?: false | LocalTaffyServiceConfig;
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

export const DEFAULT_LOCAL_TTS: Extract<TtsConfig, { provider: "http" }> = {
  provider: "http",
  url: "http://127.0.0.1:9880/tts",
  method: "POST",
  timeoutMs: 120000,
  fallback: false,
  localService: { version: "original" },
  body: {
    text: "{text}", speaker: "taffy", sdp_ratio: 0.2,
    noise_scale: 0.6, noise_scale_w: 0.8, length_scale: 1,
  },
};
