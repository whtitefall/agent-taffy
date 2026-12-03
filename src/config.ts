import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

export type TtsConfig =
  | { provider: "none" }
  | {
      provider: "edge";
      /** 微软 Edge 在线语音名，默认是可爱的通用女声“晓伊” */
      voice: string;
      rate?: string;
      pitch?: string;
    }
  | {
      provider: "http";
      /**
       * 你自己有使用权的声音模型服务（如本地 GPT-SoVITS api_v2）。
       * URL 里的 {text} 会被替换成 URL 编码后的文本；返回体需是音频（wav/mp3/ogg）。
       */
      url: string;
      method?: "GET" | "POST";
      /** POST 时的 JSON 模板，字符串值里的 {text} 会被替换 */
      body?: Record<string, unknown>;
      headers?: Record<string, string>;
    };

export interface AppConfig {
  /** Claude 模型 ID */
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  /**
   * 登录方式：
   * - "subscription"（默认）：用 Claude Pro/Max 订阅登录（claude.exe auth login），忽略 ANTHROPIC_API_KEY
   * - "apiKey"：用 ANTHROPIC_API_KEY（Console 按量付费）
   */
  auth: "subscription" | "apiKey";
  /** 宠物包目录（含 pet.json 和 spritesheet）；留空则自动查找 */
  petDir: string;
  /** 宠物显示缩放 */
  scale: number;
  /** 助手可以读写文件的工作目录 */
  workDir: string;
  tts: TtsConfig;
  /** 记住的会话 ID，用于下次启动续聊 */
  sessionId?: string;
}

const DEFAULTS: AppConfig = {
  model: "claude-opus-5-5",
  effort: "medium",
  auth: "subscription",
  petDir: "",
  scale: 0.75,
  workDir: "",
  tts: {
    provider: "edge",
    voice: "zh-CN-XiaoyiNeural",
    rate: "+5%",
    pitch: "+15%",
  },
};

export function configPath(): string {
  return path.join(app.getPath("userData"), "config.json");
}

export function loadConfig(): AppConfig {
  const p = configPath();
  let user: Partial<AppConfig> = {};
  try {
    user = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    // 首次启动：写一份默认配置方便用户修改
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(DEFAULTS, null, 2), "utf8");
  }
  const cfg: AppConfig = { ...DEFAULTS, ...user, tts: { ...DEFAULTS.tts, ...(user.tts ?? {}) } as TtsConfig };
  if (!cfg.workDir) cfg.workDir = path.join(app.getPath("home"), "TaffyWorkspace");
  fs.mkdirSync(cfg.workDir, { recursive: true });
  return cfg;
}

export function saveConfig(cfg: AppConfig): void {
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), "utf8");
}
