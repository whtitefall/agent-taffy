import { query, type McpServerConfig, type PermissionResult, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AppConfig } from "./config.js";
import type { MemoryStore } from "./memory.js";
import { createMemoryServer, MEMORY_SERVER, MEMORY_TOOLS, memoryPrompt } from "./memory-tools.js";
import type { PetState } from "./pet.js";
import { classifyRisk, type Decision, type Risk } from "./safety.js";
import { DesktopHelper } from "./desktop/helper.js";
import { createDesktopServer, DESKTOP_READONLY_TOOLS, DESKTOP_SERVER } from "./desktop/server.js";

export interface TurnHandlers {
  onState(state: PetState): void;
  onTextDelta(delta: string): void;
  onTool(name: string, input: Record<string, unknown>): void;
  onDone(fullText: string): void;
  onError(message: string): void;
  /** 需要主人确认的工具调用；返回 true 表示允许。risk.high 表示删文件、改系统设置这类高危操作 */
  askPermission(toolName: string, input: Record<string, unknown>, risk: Risk, signal: AbortSignal): Promise<boolean>;
  /** 每一步操作和它是怎么被放行/拒绝的，写进操作日志 */
  onAction(toolName: string, input: Record<string, unknown>, decision: Decision, risk: Risk): void;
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
    private memory: MemoryStore | null = null,
    private runQuery: typeof query = query,
  ) {}

  /** 长期记忆打开时，每轮都把最新的记忆拼进系统提示词，并提供记忆工具 */
  private memoryOptions(signal: AbortSignal): { systemPrompt: string; tools: string[]; servers: Record<string, McpServerConfig> } {
    if (!this.memory || this.cfg.memory === false) return { systemPrompt: this.persona, tools: [], servers: {} };
    return {
      systemPrompt: `${this.persona.trimEnd()}\n\n${memoryPrompt(this.memory)}\n`,
      tools: MEMORY_TOOLS,
      servers: { [MEMORY_SERVER]: createMemoryServer(this.memory, () => this.cfg.memory !== false && !signal.aborted) },
    };
  }

  get busy(): boolean {
    return this.abort !== null;
  }

  cancel(): void {
    this.abort?.abort();
    this.desktop?.cancel();
  }

  dispose(): void {
    this.abort?.abort();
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
    const controller = new AbortController();
    this.abort = controller;
    h.onState("waiting");
    let full = "";
    let streamedThisMessage = false;
    const desktopOn = Boolean(this.cfg.desktopControl && this.desktop);

    try {
      const mem = this.memoryOptions(controller.signal);
      const automaticTools = [...AUTO_ALLOWED, ...mem.tools, ...(desktopOn ? DESKTOP_READONLY_TOOLS : [])];
      const q = this.runQuery({
        prompt: text,
        options: {
          model: this.cfg.model,
          effort: this.cfg.effort,
          systemPrompt: mem.systemPrompt,
          cwd: this.cfg.workDir,
          resume: this.cfg.sessionId,
          includePartialMessages: true,
          allowedTools: automaticTools,
          mcpServers: {
            ...mem.servers,
            ...(desktopOn && this.desktop
              ? { [DESKTOP_SERVER]: createDesktopServer(this.desktop, {
                  onEmergencyStop: () => this.cancel(),
                  isEnabled: () => this.cfg.desktopControl && !controller.signal.aborted,
                }) }
              : {}),
          },
          permissionMode: "default",
          // 不加载用户自己的 Claude Code 设置/CLAUDE.md，保持塔菲人设干净
          settingSources: [],
          abortController: controller,
          env: authEnv(this.cfg.auth),
          canUseTool: async (toolName, input): Promise<PermissionResult> => {
            // 信任模式：不打扰主人，直接执行（每一步仍会在气泡里显示正在做什么）；
            // 但删文件、改系统设置这类高危操作仍然先问一句
            const risk = classifyRisk(toolName, input);
            const auto = automaticTools.includes(toolName) || (this.cfg.trustMode && !(risk.high && this.cfg.confirmRisky));
            const ok = !controller.signal.aborted && (auto || (await h.askPermission(toolName, input, risk, controller.signal)));
            const allowed = ok && !controller.signal.aborted;
            h.onAction(toolName, input, allowed ? auto ? "自动放行" : "已允许" : "已拒绝", risk);
            return allowed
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
                const input = (block.input ?? {}) as Record<string, unknown>;
                h.onState("running");
                h.onTool(block.name, input);
                // SDK 自动允许的工具不会经过 canUseTool；记忆改写也要记录。
                if (automaticTools.includes(block.name)) {
                  const readOnly = (AUTO_ALLOWED.includes(block.name) && block.name !== "TodoWrite") || DESKTOP_READONLY_TOOLS.includes(block.name);
                  h.onAction(block.name, input, readOnly ? "只读" : "自动放行", { high: false });
                }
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
