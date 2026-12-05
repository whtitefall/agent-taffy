import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_STT, resolveStt, type SttConfig } from "./stt/config.js";
import { DEFAULT_EDGE_TTS, DEFAULT_LOCAL_TTS, type EdgeTtsConfig, type TtsConfig } from "./tts/config.js";

export type { SttConfig, TtsConfig };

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
  /**
   * 信任模式：塔菲用工具（运行命令、打开浏览器、改文件等）时不再弹窗确认，直接执行。
   * 这不是 Windows 管理员权限，她仍然只拥有你当前账户的权限。
   */
  trustMode: boolean;
  /**
   * 安全兜底：即使开着信任模式，删文件、改注册表/系统设置、关机、卸载软件这类高危操作也先弹窗确认。
   * 默认 true；改成 false 则信任模式下全部直接执行（不推荐）。所有操作都会记进操作日志。
   */
  confirmRisky: boolean;
  /**
   * 长期记忆：塔菲把主人的习惯、常用路径、待办等记在 userData\memory.json，下次打开还记得。
   * 关掉后不再读取也不再记新的（已有的记忆文件保留，可在托盘菜单“塔菲的记忆”里查看或清空）。
   */
  memory: boolean;
  /** 允许塔菲截屏看桌面、操作鼠标和键盘（仅 Windows） */
  desktopControl: boolean;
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
  trustMode: true,
  confirmRisky: true,
  memory: true,
  desktopControl: true,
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
  const cfg: AppConfig = { ...DEFAULTS, ...user, tts: resolveTts(user.tts), stt: resolveStt(user.stt) };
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
