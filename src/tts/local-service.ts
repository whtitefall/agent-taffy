import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface LocalServiceConfig {
  version: "original" | "2.3";
  dataDir?: string;
  device?: "auto" | "cuda" | "cpu";
}

/** A structural subset of TtsConfig, so other providers remain a no-op. */
interface Config {
  provider: string;
  url?: string;
  localService?: false | LocalServiceConfig;
}

export interface LocalServicePlan {
  version: "original" | "2.3";
  dataDir: string;
  port: number;
  device: "auto" | "cuda" | "cpu";
  scriptPath: string;
  healthUrl: string;
}

interface Options {
  baseDir: string;
  localAppData: string;
  platform?: NodeJS.Platform;
  /** Test seams: no Python or PowerShell is launched by the unit tests. */
  probeHealth?: (url: string) => Promise<unknown | null>;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  existsSync?: (filename: string) => boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export class LocalTaffyServiceManager {
  private readonly baseDir: string;
  private readonly localAppData: string;
  private readonly platform: NodeJS.Platform;
  private readonly inflight = new Map<number, { profile: string; promise: Promise<void> }>();
  private readonly stopped = new AbortController();

  constructor(private readonly options: Options) {
    this.baseDir = path.resolve(options.baseDir);
    this.localAppData = path.resolve(options.localAppData);
    this.platform = options.platform ?? process.platform;
  }

  private defaultDataDir(version: LocalServicePlan["version"]): string {
    return path.join(this.localAppData, "agent-taffy", version === "2.3" ? "tts-v23" : "tts");
  }

  private normalized(filename: string): string {
    const resolved = path.resolve(filename);
    return this.platform === "win32" ? resolved.replaceAll("/", "\\").toLowerCase() : resolved;
  }

  plan(cfg: Config): LocalServicePlan | null {
    if (this.platform !== "win32" || cfg.provider !== "http" || !cfg.url || cfg.localService === false) return null;
    let url: URL;
    try { url = new URL(cfg.url); } catch { return null; }
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) ||
        url.pathname !== "/tts" || url.username || url.password) return null;
    const port = Number(url.port || 80);
    if (!cfg.localService && port !== 9880) return null;
    const config = cfg.localService || { version: "original" as const };
    if (config.version !== "original" && config.version !== "2.3") throw new Error("本地语音服务版本必须是 original 或 2.3");
    const device = config.device ?? "auto";
    if (!["auto", "cuda", "cpu"].includes(device)) throw new Error("本地语音设备必须是 auto、cuda 或 cpu");
    return {
      version: config.version,
      dataDir: config.dataDir ? path.resolve(this.baseDir, config.dataDir) : this.defaultDataDir(config.version),
      port,
      device,
      scriptPath: path.join(this.baseDir, "scripts", config.version === "2.3" ? "start-taffy-v23.ps1" : "start-local-tts.ps1"),
      healthUrl: `http://127.0.0.1:${port}/health`,
    };
  }

  ensure(cfg: Config): Promise<void> {
    const plan = this.plan(cfg);
    if (!plan) return Promise.resolve();
    if (this.stopped.signal.aborted) return Promise.reject(this.stopped.signal.reason);
    const profile = JSON.stringify([plan.version, this.normalized(plan.dataDir), plan.device]);
    const existing = this.inflight.get(plan.port);
    if (existing) {
      if (existing.profile !== profile) return Promise.reject(new Error(`端口 ${plan.port} 正在准备另一份塔菲语音配置，请等待后重试`));
      return existing.promise;
    }
    const promise = this.prepare(plan).finally(() => {
      if (this.inflight.get(plan.port)?.promise === promise) this.inflight.delete(plan.port);
    });
    this.inflight.set(plan.port, { profile, promise });
    return promise;
  }

  private async probe(healthUrl: string): Promise<unknown | null> {
    this.stopped.signal.throwIfAborted();
    if (this.options.probeHealth) return this.options.probeHealth(healthUrl);
    try {
      const response = await fetch(healthUrl, {
        redirect: "error",
        signal: AbortSignal.any([this.stopped.signal, AbortSignal.timeout(2000)]),
      });
      const text = await response.text();
      if (text.length > 65536) throw new Error("语音服务健康响应过大");
      try { return JSON.parse(text) ?? {}; } catch { return {}; }
    } catch (error) {
      this.stopped.signal.throwIfAborted();
      if ((error as { cause?: { code?: string } })?.cause?.code === "ECONNREFUSED") return null;
      throw new Error(`无法检查本地语音服务：${errorMessage(error)}`);
    }
  }

  private ready(plan: LocalServicePlan, value: unknown): boolean {
    if (!value || typeof value !== "object") throw new Error(`端口 ${plan.port} 的服务不是本项目的塔菲语音服务`);
    const health = value as Record<string, unknown>;
    if (health.service !== "agent-taffy-tts") throw new Error(`端口 ${plan.port} 已由其他服务使用`);
    const version = health.model_version;
    const matchesVersion = plan.version === "2.3" ? version === "2.3" : version == null || version === "original";
    if (!matchesVersion) throw new Error(`端口 ${plan.port} 的塔菲模型版本与配置 ${plan.version} 不一致`);
    const customDataDir = this.normalized(plan.dataDir) !== this.normalized(this.defaultDataDir(plan.version));
    if (Object.hasOwn(health, "model_dir")) {
      if (typeof health.model_dir !== "string" || !health.model_dir.trim() || !path.isAbsolute(health.model_dir)) {
        throw new Error(`端口 ${plan.port} 的现有服务报告了无效的模型目录`);
      }
      if (this.normalized(health.model_dir) !== this.normalized(path.join(plan.dataDir, "model"))) {
        throw new Error(`端口 ${plan.port} 的模型目录与配置不一致`);
      }
    } else if (customDataDir) {
      throw new Error(`端口 ${plan.port} 的现有服务未报告模型目录，无法确认自定义 DataDir；请先更新该服务`);
    }
    if (health.error) throw new Error(`塔菲模型加载失败：${String(health.error).slice(0, 500)}`);
    if (typeof health.ready !== "boolean") throw new Error(`端口 ${plan.port} 的塔菲健康信息不完整`);
    if (!health.ready) return false;
    if (health.sample_rate !== 44100) throw new Error(`塔菲语音采样率不匹配：${String(health.sample_rate)}`);
    if ((plan.device === "cpu" && health.device !== "cpu") ||
        (plan.device === "cuda" && (typeof health.device !== "string" || !health.device.startsWith("cuda")))) {
      throw new Error(`端口 ${plan.port} 的语音设备与请求 ${plan.device} 不一致`);
    }
    return true;
  }

  private async prepare(plan: LocalServicePlan): Promise<void> {
    const deadline = Date.now() + (this.options.timeoutMs ?? 200000);
    const health = await this.probe(plan.healthUrl);
    if (health !== null) {
      if (this.ready(plan, health)) return;
    } else {
      const required = [
        path.join(plan.dataDir, "venv", "Scripts", "python.exe"),
        path.join(plan.dataDir, "model", "deployment.json"),
        plan.scriptPath,
        path.join(this.baseDir, "scripts", "taffy-local-server.py"),
        ...(plan.version === "2.3" ? [path.join(this.baseDir, "scripts", "taffy-v23-server.py")] : []),
      ];
      const exists = this.options.existsSync ?? fs.existsSync;
      const missing = required.find((filename) => !exists(filename));
      if (missing) throw new Error(`本地塔菲尚未部署或安装包资源缺失：${missing}。请先运行 ${plan.version === "2.3" ? "tts:v23:setup" : "tts:setup"}`);
      await this.launch(plan, deadline);
    }
    while (Date.now() < deadline) {
      const value = await this.probe(plan.healthUrl);
      if (value !== null && this.ready(plan, value)) return;
      await this.pause(Math.min(this.options.pollIntervalMs ?? 1000, Math.max(1, deadline - Date.now())));
    }
    throw new Error(`塔菲语音启动超时，请查看 ${path.join(plan.dataDir, "server.stderr.log")}`);
  }

  private launch(plan: LocalServicePlan, deadline: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const executable = process.env.WINDIR
        ? path.join(process.env.WINDIR, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "powershell.exe";
      const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", plan.scriptPath,
        "-DataDir", plan.dataDir, "-Port", String(plan.port), "-Device", plan.device, "-Background"];
      let child: ChildProcess;
      let output = "";
      let finished = false;
      let exited = false;
      let diagnosticTimer: ReturnType<typeof setTimeout> | undefined;
      const append = (chunk: unknown) => { output = (output + String(chunk)).slice(-6000); };
      const finish = (error?: Error, terminate = false) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearTimeout(diagnosticTimer);
        this.stopped.signal.removeEventListener("abort", abort);
        child?.stdout?.off("data", append);
        child?.stderr?.off("data", append);
        // Stop only the owned launcher. Its background Python may hold the write handles open.
        if (terminate && !exited) child?.kill();
        child?.stdout?.destroy();
        child?.stderr?.destroy();
        if (error) reject(error); else resolve();
      };
      const reportExit = (code: number | null) => {
        const detail = output.trim();
        finish(code === 0 ? undefined : new Error(`语音服务启动失败（退出码 ${String(code)}）${detail ? `：${detail}` : ""}`));
      };
      const abort = () => finish(new Error("语音服务启动等待已取消"), true);
      const timer = setTimeout(() => finish(new Error(`启动语音服务超时，请查看 ${path.join(plan.dataDir, "server.stderr.log")}`), true), Math.max(1, deadline - Date.now()));
      this.stopped.signal.addEventListener("abort", abort, { once: true });
      try {
        this.stopped.signal.throwIfAborted();
        child = (this.options.spawn ?? spawn)(executable, args, {
          cwd: this.baseDir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
        });
        child.stdout?.on("data", append);
        child.stderr?.on("data", append);
        child.on("error", (error) => finish(new Error(`无法启动语音服务：${error.message}`)));
        child.once("exit", (code) => {
          if (finished) return;
          exited = true;
          // Recheck /health as soon as PowerShell exits successfully; "close" can
          // wait on inherited pipes for as long as background Python is running.
          if (code === 0) finish();
          // Let buffered stderr reach us on failure, but never depend on "close".
          else diagnosticTimer = setTimeout(() => reportExit(code), 100);
        });
        child.once("close", reportExit);
      } catch (error) { finish(new Error(`无法启动语音服务：${errorMessage(error)}`)); }
    });
  }

  private pause(milliseconds: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const signal = this.stopped.signal;
      signal.throwIfAborted();
      const done = () => { signal.removeEventListener("abort", abort); resolve(); };
      const timer = setTimeout(done, milliseconds);
      const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  /** Cancels our readiness monitors/PowerShell launchers, never the shared Python service. */
  dispose(): void {
    this.stopped.abort(new Error("语音服务启动管理已关闭"));
  }
}
