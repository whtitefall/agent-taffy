import fs from "node:fs";
import path from "node:path";

/**
 * 安全兜底：信任模式下大部分操作直接放行，但删文件、改系统设置这类
 * 一旦做错很难挽回的操作，仍然先弹窗问主人。
 */
export interface Risk {
  high: boolean;
  /** 给主人看的原因，例如“删除文件” */
  reason?: string;
}

const NO_RISK: Risk = { high: false };

/** 命令开头或分隔符之后的位置，避免把单词中间的字母当成命令 */
const CMD = String.raw`(?:^|[\s;&|(\x60{'"]|\$\()`;

const RISKY_COMMANDS: Array<[RegExp, string]> = [
  // 删除
  [new RegExp(CMD + String.raw`(?:sudo\s+)?(?:rm|rmdir|unlink|shred)(?:\.exe)?(?=\s|['"]|$)`, "i"), "删除文件"],
  [new RegExp(CMD + String.raw`(?:del|erase|rd)(?=\s|['"]|$)`, "i"), "删除文件"],
  [/\b(?:Remove-Item|Clear-RecycleBin|Clear-Content)\b/i, "删除文件"],
  [new RegExp(CMD + String.raw`(?:ri|rni)\s`, "i"), "删除文件"],
  [/\bfind\b[^\n]*\s-delete\b/i, "删除文件"],
  [/\[(?:System\.)?IO\.(?:File|Directory)\]::Delete/i, "删除文件"],
  [/\bgit\s+(?:clean\s+-\w*f|reset\s+--hard|push\b[^\n]*(?:--force\b|\s-f\b)|stash\s+(?:drop|clear)\b)/i, "删除改动或强制覆盖 Git 历史"],
  // Git 的 -D 强制删分支，-d 只允许删已合并分支；选项大小写不能一起忽略。
  [/\b[gG][iI][tT](?:\.[eE][xX][eE])?\s+branch\s+-D\b/, "删除改动或强制覆盖 Git 历史"],
  [/\b(?:format(?:\.com)?\s+[a-z]:|diskpart|mkfs|cipher\s+\/w)|\bdd\s+if=/i, "格式化或擦除磁盘"],
  // 系统设置
  [/\breg(?:\.exe)?\s+(?:add|delete|import|load|unload|restore|copy)\b|\bregedit\b/i, "修改注册表"],
  [/\b(?:Set|New|Remove|Rename)-ItemProperty\b|\bNew-Item\b[^\n]*\b(?:HKLM|HKCU|HKCR|HKU|Registry)::?/i, "修改注册表"],
  [/\b(?:bcdedit|bootrec|sfc|dism)\b/i, "修改系统启动或系统文件"],
  [/\b(?:shutdown|Restart-Computer|Stop-Computer|logoff)\b/i, "关机、重启或注销"],
  [/\bsc(?:\.exe)?\s+(?:config|delete|stop|create|failure)\b|\b(?:Set|Stop|New|Remove)-Service\b/i, "修改系统服务"],
  [/\b(?:taskkill|Stop-Process)\b|\bkill\s+-9\b|\bpkill\b/i, "强制结束程序（可能丢失未保存的内容）"],
  [/\bnetsh\b|\b(?:New|Set|Remove)-NetFirewall\w*|\b(?:Disable|Set)-NetAdapter\w*/i, "修改网络或防火墙设置"],
  [/\b(?:Set|Add|Remove)-MpPreference\b/i, "修改 Windows 安全中心设置"],
  [/\bSet-ExecutionPolicy\b/i, "修改 PowerShell 执行策略"],
  [/\bschtasks(?:\.exe)?\s+\/(?:create|delete|change)\b|\b(?:Register|Unregister|Set)-ScheduledTask\b/i, "修改计划任务"],
  [/\b(?:icacls|takeown|cacls|attrib)\b|\bSet-Acl\b|\bchmod\s+-R\b|\bchown\b/i, "修改文件权限"],
  [/\bsetx\b|\[Environment\]::SetEnvironmentVariable/i, "修改系统环境变量"],
  [/\brunas\b|-Verb\s+RunAs\b|\bsudo\b/i, "请求管理员权限"],
  [/\b(?:winget|choco|scoop)\s+(?:uninstall|remove)\b|\bmsiexec(?:\.exe)?\s+\/x\b|\bUninstall-\w+/i, "卸载软件"],
  [/\bwmic\b[^\n]*\b(?:delete|call)\b/i, "修改系统设置"],
  [/System32|drivers[\\/]+etc[\\/]+hosts/i, "改动系统目录"],
];

/** 写进这些位置等于改系统：Windows 目录、程序目录、开机启动 */
const SYSTEM_PATHS = [
  /^[a-z]:[\\/]+windows(?:[\\/]|$)/i,
  /^[a-z]:[\\/]+program files(?: \(x86\))?(?:[\\/]|$)/i,
  /^[a-z]:[\\/]+programdata(?:[\\/]|$)/i,
  /[\\/]start menu[\\/]+programs[\\/]+startup(?:[\\/]|$)/i,
  /^\/(?:etc|usr|bin|sbin|boot|system|library)(?:\/|$)/i,
];

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** 判断一次工具调用是不是高危操作 */
export function classifyRisk(toolName: string, input: Record<string, unknown>): Risk {
  if (SHELL_TOOLS.has(toolName)) {
    const command = typeof input.command === "string" ? input.command : "";
    for (const [re, reason] of RISKY_COMMANDS) {
      if (re.test(command)) return { high: true, reason };
    }
    return NO_RISK;
  }
  if (WRITE_TOOLS.has(toolName)) {
    const file = String(input.file_path ?? input.notebook_path ?? "");
    if (SYSTEM_PATHS.some((re) => re.test(file))) return { high: true, reason: "改动系统目录里的文件" };
    return NO_RISK;
  }
  // 其他插件提供的工具（MCP 等）：名字里带删除、卸载这类字眼的也先问
  if (/(?:delete|remove|trash|uninstall|erase|wipe|format|kill)/i.test(toolName)) {
    return { high: true, reason: "删除或卸载" };
  }
  return NO_RISK;
}

export type Decision = "只读" | "自动放行" | "已允许" | "已拒绝";

export interface ActionRecord {
  time?: Date;
  tool: string;
  detail: string;
  decision: Decision;
  reason?: string;
}

/** 操作日志：每一步一行，存在数据目录的 actions.log，可以直接用记事本打开回看 */
export class ActionLog {
  constructor(
    readonly file: string,
    private maxBytes = 1024 * 1024,
  ) {}

  add(r: ActionRecord): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      this.rotate();
      if (!fs.existsSync(this.file)) fs.writeFileSync(this.file, "﻿", "utf8"); // BOM 让记事本按 UTF-8 打开
      fs.appendFileSync(this.file, formatRecord(r) + "\r\n", "utf8");
    } catch {
      // 写日志失败不能影响塔菲干活
    }
  }

  /** 超过上限就把旧日志改名为 actions.old.log，只留一份旧的 */
  private rotate(): void {
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return;
    }
    if (size < this.maxBytes) return;
    const old = this.file.replace(/\.log$/, "") + ".old.log";
    fs.rmSync(old, { force: true });
    fs.renameSync(this.file, old);
  }
}

export function formatRecord(r: ActionRecord): string {
  const t = r.time ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
  const reason = r.reason ? `（高危：${r.reason}）` : "";
  const detail = r.detail.replace(/\s*[\r\n]+\s*/g, " ⏎ ");
  return `${stamp}  [${r.decision}]${reason}  ${detail}`;
}
