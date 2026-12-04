import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_STT, resolveStt, type SttConfig } from "./stt/config.js";
import { DEFAULT_EDGE_TTS, DEFAULT_LOCAL_TTS, type EdgeTtsConfig, type TtsConfig } from "./tts/config.js";

export type { SttConfig, TtsConfig };

export interface RemoteConfig {
  /** 是否开启手机遥控；默认关闭，在托盘菜单里打开 */
  enabled: boolean;
  /** 监听端口 */
  port: number;
  /** 配对码（第一次开启时自动生成）；改掉它就能让已配对的手机失效 */
  token: string;
  /** 默认只接受局域网地址；除非你知道自己在做什么，不要改成 true */
  allowPublic?: boolean;
}

export const DEFAULT_REMOTE: RemoteConfig = { enabled: false, port: 8787, token: "" };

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
  /** 语音输入（语音转文字） */
  stt: SttConfig;
  /** 手机遥控（局域网接口），见 src/remote/server.ts */
  remote: RemoteConfig;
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
  tts: DEFAULT_LOCAL_TTS,
  stt: DEFAULT_STT,
  remote: DEFAULT_REMOTE,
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
  const cfg: AppConfig = { ...DEFAULTS, ...user, tts: resolveTts(user.tts), stt: resolveStt(user.stt), remote: { ...DEFAULT_REMOTE, ...(user.remote ?? {}) } };
  if (!cfg.workDir) cfg.workDir = path.join(app.getPath("home"), "TaffyWorkspace");
  fs.mkdirSync(cfg.workDir, { recursive: true });
  return cfg;
}

/** 只有 edge 才补默认值，其他提供者按用户写的原样使用 */
function resolveTts(user: Partial<TtsConfig> | undefined): TtsConfig {
  if (!user || !user.provider) return { ...DEFAULT_LOCAL_TTS, ...(user ?? {}) } as TtsConfig;
  if (user.provider === "edge") return { ...DEFAULT_EDGE_TTS, ...user } as EdgeTtsConfig;
  return user as TtsConfig;
}

export function saveConfig(cfg: AppConfig): void {
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), "utf8");
}
