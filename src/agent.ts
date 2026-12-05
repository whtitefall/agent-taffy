import { query, type PermissionResult, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AppConfig } from "./config.js";
import type { PetState } from "./pet.js";
import { DesktopHelper } from "./desktop/helper.js";
import { createDesktopServer, DESKTOP_READONLY_TOOLS, DESKTOP_SERVER } from "./desktop/server.js";

export interface TurnHandlers {
  onState(state: PetState): void;
  onTextDelta(delta: string): void;
  onTool(name: string, input: Record<string, unknown>): void;
  onDone(fullText: string): void;
  onError(message: string): void;
  /** 需要主人确认的工具调用；返回 true 表示允许 */
  askPermission(toolName: string, input: Record<string, unknown>): Promise<boolean>;
  onSession(sessionId: string): void;
}

/** 只读、无副作用的工具：直接放行 */
const AUTO_ALLOWED = ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite"];

export class TaffyAgent {
  private abort: AbortController | null = null;
  /** 看屏幕、动鼠标键盘的常驻辅助进程（只在 Windows 上，第一次用到时才启动） */
  private desktop = process.platform === "win32" ? new DesktopHelper() : null;

  constructor(
    private cfg: AppConfig,
    private persona: string,
  ) {}

  get busy(): boolean {
    return this.abort !== null;
  }

  cancel(): void {
    this.abort?.abort();
  }

  dispose(): void {
    this.desktop?.dispose();
  }

  resetSession(): void {
    this.cfg.sessionId = undefined;
  }

  async send(text: string, h: TurnHandlers): Promise<void> {
    if (this.abort) {
      h.onError("本小姐还在忙上一件事呢，等一下下～");
      return;
    }
    this.abort = new AbortController();
    h.onState("waiting");
    let full = "";
    let streamedThisMessage = false;
    const desktopOn = Boolean(this.cfg.desktopControl && this.desktop);

    try {
      const q = query({
        prompt: text,
        options: {
          model: this.cfg.model,
          effort: this.cfg.effort,
          systemPrompt: this.persona,
          cwd: this.cfg.workDir,
          resume: this.cfg.sessionId,
          includePartialMessages: true,
          allowedTools: desktopOn ? [...AUTO_ALLOWED, ...DESKTOP_READONLY_TOOLS] : AUTO_ALLOWED,
          mcpServers:
            desktopOn && this.desktop
              ? { [DESKTOP_SERVER]: createDesktopServer(this.desktop, { onEmergencyStop: () => this.cancel() }) }
              : undefined,
          permissionMode: "default",
          // 不加载用户自己的 Claude Code 设置/CLAUDE.md，保持塔菲人设干净
          settingSources: [],
          abortController: this.abort,
          env: authEnv(this.cfg.auth),
          canUseTool: async (toolName, input): Promise<PermissionResult> => {
            // 信任模式：不打扰主人，直接执行（每一步仍会在气泡里显示正在做什么）
            const ok = this.cfg.trustMode || (await h.askPermission(toolName, input));
            return ok
              ? { behavior: "allow", updatedInput: input }
              : { behavior: "deny", message: "主人拒绝了这个操作" };
          },
        },
      });

      for await (const msg of q as AsyncIterable<SDKMessage>) {
        switch (msg.type) {
          case "system":
            if (msg.subtype === "init") h.onSession(msg.session_id);
            break;

          case "stream_event": {
            if (msg.parent_tool_use_id) break; // 子代理的输出不进气泡
            const ev = msg.event;
            if (ev.type === "message_start") streamedThisMessage = false;
            if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
              if (!streamedThisMessage) {
                streamedThisMessage = true;
                if (full) {
                  full += "\n";
                  h.onTextDelta("\n");
                }
                h.onState("review");
              }
              full += ev.delta.text;
              h.onTextDelta(ev.delta.text);
            }
            break;
          }

          case "assistant": {
            if (msg.parent_tool_use_id) break;
            for (const block of msg.message.content) {
              if (block.type === "tool_use") {
                h.onState("running");
                h.onTool(block.name, (block.input ?? {}) as Record<string, unknown>);
              }
            }
            if (msg.error) h.onError(friendlyError(msg.error));
            break;
          }

          case "result":
            h.onSession(msg.session_id);
            if (msg.subtype === "success") {
              h.onDone(full || ("result" in msg ? String(msg.result ?? "") : ""));
            } else {
              h.onError(`这次没做完（${msg.subtype}）`);
            }
            break;
        }
      }
    } catch (e) {
      if (this.abort?.signal.aborted) h.onError("好嘛，不做了～");
      else h.onError(e instanceof Error ? e.message : String(e));
    } finally {
      this.abort = null;
    }
  }
}

/** 订阅模式下去掉 API key 相关变量，否则 SDK 会优先用 key 计费 */
function authEnv(auth: AppConfig["auth"]): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "agent-taffy/0.1.0" };
  if (auth !== "apiKey") {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  return env;
}

function friendlyError(code: string): string {
  switch (code) {
    case "authentication_failed":
      return "还没登录呢～主人在项目文件夹运行 node_modules\\@anthropic-ai\\claude-agent-sdk-win32-x64\\claude.exe auth login 用订阅账号登录一下吧";
    case "rate_limit":
      return "说太多话被限流了，歇一会儿再来～";
    case "billing_error":
      return "额度不够了呢……如果是 API key 没充值，可以在配置里把 auth 改成 subscription 用订阅额度";
    case "overloaded":
      return "服务器有点忙，稍后再试试";
    default:
      return `出错了：${code}`;
  }
}
