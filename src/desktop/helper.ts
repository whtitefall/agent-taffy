import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

/** 截屏和鼠标键盘操作的后端；测试里可以换成假的 */
export interface DesktopBackend {
  /** 发一条命令，返回 "ok" 后面用制表符分开的字段 */
  request(cmd: string, ...args: (string | number)[]): Promise<string[]>;
  dispose(): void;
}

/**
 * Windows 上的实现：常驻一个 PowerShell 进程，里面用 C# 调 user32 的 SendInput / SetCursorPos
 * 和 System.Drawing 截屏。不需要额外的原生依赖，也不用管理员权限。
 *
 * 协议（一行一条，全是 ASCII）：
 *   请求  id \t 命令 \t 参数...      文本参数用 base64
 *   回复  id \t ok \t 字段...  或  id \t err \t base64(错误信息)
 * 坐标一律是物理像素（进程开启了 DPI 感知）。
 */
export const HELPER_SCRIPT = String.raw`
param([string]$CancelFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::ASCII
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class TaffyDesktop {
  public static string CancelFile;
  static void CheckCancelled() {
    if (!string.IsNullOrEmpty(CancelFile) && File.Exists(CancelFile))
      throw new OperationCanceledException("desktop action cancelled");
  }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);

  const uint INPUT_MOUSE = 0;
  const uint INPUT_KEYBOARD = 1;
  const uint KEYUP = 0x2;
  const uint UNICODE = 0x4;
  const uint EXTENDED = 0x1;

  public static void Init() {
    Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
    bool ok = false;
    try { ok = SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    if (!ok) { try { SetProcessDPIAware(); } catch (Exception) { } }
  }

  static string B64(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s)); }
  static string Unb64(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }
  static int I(string[] a, int i) { return int.Parse(a[i], CultureInfo.InvariantCulture); }

  public static string Handle(string line) {
    string[] a = line.Split('\t');
    string id = a[0];
    try {
      string r = Run(a);
      return id + "\tok" + (r.Length > 0 ? "\t" + r : "");
    } catch (Exception e) {
      return id + "\terr\t" + B64(e.Message);
    }
  }

  static string Run(string[] a) {
    CheckCancelled();
    switch (a[1]) {
      case "ping": return "";
      case "screens": return Screens();
      case "shot": return Shot(I(a, 2), I(a, 3), I(a, 4), I(a, 5), I(a, 6), I(a, 7));
      case "cursor": { POINT p; GetCursorPos(out p); return p.X + "\t" + p.Y; }
      case "move": Move(I(a, 2), I(a, 3)); return "";
      case "click": Click(I(a, 2), I(a, 3), a[4], I(a, 5)); return "";
      case "drag": Drag(I(a, 2), I(a, 3), I(a, 4), I(a, 5), a[6]); return "";
      case "scroll": Scroll(I(a, 2), I(a, 3), I(a, 4), I(a, 5)); return "";
      case "type": TypeText(Unb64(a[2])); return "";
      case "keys": Keys(a[2]); return "";
      case "windows": return B64(Windows());
      case "focus": Focus(new IntPtr(long.Parse(a[2], CultureInfo.InvariantCulture))); return "";
      default: throw new Exception("unknown command " + a[1]);
    }
  }

  static string Screens() {
    List<string> parts = new List<string>();
    foreach (Screen s in Screen.AllScreens) {
      Rectangle b = s.Bounds;
      string p = b.X + "," + b.Y + "," + b.Width + "," + b.Height + "," + (s.Primary ? "1" : "0");
      if (s.Primary) parts.Insert(0, p); else parts.Add(p);
    }
    return string.Join("|", parts.ToArray());
  }

  static string Shot(int x, int y, int w, int h, int ow, int oh) {
    using (Bitmap full = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(full)) {
        g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
      }
      using (Bitmap scaled = new Bitmap(ow, oh, PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(scaled)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.DrawImage(full, new Rectangle(0, 0, ow, oh), new Rectangle(0, 0, w, h), GraphicsUnit.Pixel);
        }
        ImageCodecInfo jpeg = null;
        foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) { if (c.MimeType == "image/jpeg") jpeg = c; }
        EncoderParameters ep = new EncoderParameters(1);
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 85L);
        using (MemoryStream ms = new MemoryStream()) {
          scaled.Save(ms, jpeg, ep);
          return Convert.ToBase64String(ms.ToArray());
        }
      }
    }
  }

  static INPUT MouseInput(uint flags, int data, int dx, int dy) {
    INPUT i = new INPUT();
    i.type = INPUT_MOUSE;
    i.u.mi.dwFlags = flags;
    i.u.mi.mouseData = unchecked((uint)data);
    i.u.mi.dx = dx;
    i.u.mi.dy = dy;
    return i;
  }

  static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
    INPUT i = new INPUT();
    i.type = INPUT_KEYBOARD;
    i.u.ki.wVk = vk;
    i.u.ki.wScan = scan;
    i.u.ki.dwFlags = flags;
    return i;
  }

  static void Send(params INPUT[] inputs) {
    uint n = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (n != inputs.Length) throw new Exception("SendInput failed (" + Marshal.GetLastWin32Error() + ")");
  }

  // 先发一个绝对坐标的移动事件（有的程序只认输入事件），再用 SetCursorPos 精确落点
  static void Move(int x, int y) {
    CheckCancelled();
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    if (vw > 1 && vh > 1) {
      int nx = (int)Math.Round((x - vx) * 65535.0 / (vw - 1));
      int ny = (int)Math.Round((y - vy) * 65535.0 / (vh - 1));
      Send(MouseInput(0x0001 | 0x8000 | 0x4000, 0, nx, ny));
    }
    SetCursorPos(x, y);
    Thread.Sleep(30);
  }

  static void Buttons(string b, out uint down, out uint up) {
    if (b == "right") { down = 0x8; up = 0x10; }
    else if (b == "middle") { down = 0x20; up = 0x40; }
    else { down = 0x2; up = 0x4; }
  }

  static void Click(int x, int y, string b, int count) {
    Move(x, y);
    uint down, up;
    Buttons(b, out down, out up);
    for (int k = 0; k < count; k++) {
      CheckCancelled();
      Send(MouseInput(down, 0, 0, 0), MouseInput(up, 0, 0, 0));
      if (k + 1 < count) Thread.Sleep(60);
    }
  }

  static void Drag(int x1, int y1, int x2, int y2, string b) {
    uint down, up;
    Buttons(b, out down, out up);
    Move(x1, y1);
    Send(MouseInput(down, 0, 0, 0));
    try {
      Thread.Sleep(80);
      int steps = 20;
      for (int k = 1; k <= steps; k++) {
        Move(x1 + (x2 - x1) * k / steps, y1 + (y2 - y1) * k / steps);
      }
      Thread.Sleep(80);
    } finally {
      Send(MouseInput(up, 0, 0, 0));
    }
  }

  static void Scroll(int x, int y, int notchesUp, int notchesRight) {
    Move(x, y);
    for (int k = 0; k < Math.Abs(notchesUp); k++) { CheckCancelled(); Send(MouseInput(0x0800, notchesUp > 0 ? 120 : -120, 0, 0)); Thread.Sleep(20); }
    for (int k = 0; k < Math.Abs(notchesRight); k++) { CheckCancelled(); Send(MouseInput(0x1000, notchesRight > 0 ? 120 : -120, 0, 0)); Thread.Sleep(20); }
  }

  // 按 Unicode 逐字输入，不经过输入法，中文也能直接打
  static void TypeText(string s) {
    foreach (char c in s) {
      CheckCancelled();
      if (c == '\r') continue;
      if (c == '\n') Send(KeyInput(0x0D, 0, 0), KeyInput(0x0D, 0, KEYUP));
      else if (c == '\t') Send(KeyInput(0x09, 0, 0), KeyInput(0x09, 0, KEYUP));
      else Send(KeyInput(0, c, UNICODE), KeyInput(0, c, UNICODE | KEYUP));
      Thread.Sleep(5);
    }
  }

  // "vk:ext,vk:ext"：依次按下，再倒序松开
  static void Keys(string spec) {
    List<INPUT> downs = new List<INPUT>();
    foreach (string part in spec.Split(',')) {
      string[] kv = part.Split(':');
      ushort vk = ushort.Parse(kv[0], CultureInfo.InvariantCulture);
      uint flags = kv.Length > 1 && kv[1] == "1" ? EXTENDED : 0;
      downs.Add(KeyInput(vk, (ushort)MapVirtualKey(vk, 0), flags));
    }
    int pressed = 0;
    try {
      foreach (INPUT d in downs) { CheckCancelled(); Send(d); pressed++; Thread.Sleep(15); }
    } finally {
      for (int k = pressed - 1; k >= 0; k--) {
        INPUT u = downs[k];
        u.u.ki.dwFlags |= KEYUP;
        Send(u);
        Thread.Sleep(10);
      }
    }
  }

  static string Windows() {
    StringBuilder sb = new StringBuilder();
    IntPtr fg = GetForegroundWindow();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      int len = GetWindowTextLength(h);
      if (len == 0) return true;
      int cloaked = 0;
      try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch (Exception) { }
      if (cloaked != 0) return true;
      StringBuilder t = new StringBuilder(len + 1);
      GetWindowText(h, t, t.Capacity);
      RECT r;
      GetWindowRect(h, out r);
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      string proc = "";
      try { proc = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
      string state = IsIconic(h) ? "min" : (h == fg ? "front" : "");
      sb.Append(h.ToInt64()).Append('\t').Append(proc).Append('\t')
        .Append(r.Left).Append(',').Append(r.Top).Append(',').Append(r.Right - r.Left).Append(',').Append(r.Bottom - r.Top)
        .Append('\t').Append(state).Append('\t')
        .Append(t.ToString().Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ')).Append('\n');
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }

  static void Focus(IntPtr h) {
    if (!IsWindow(h)) throw new Exception("window not found");
    if (IsIconic(h)) ShowWindow(h, 9);
    // Windows 不让后台进程随便抢前台；先轻按一下 Alt 就允许了
    Send(KeyInput(0x12, 0, 0), KeyInput(0x12, 0, KEYUP));
    SetForegroundWindow(h);
    Thread.Sleep(150);
    if (GetForegroundWindow() != h) throw new Exception("Windows did not let the window come to the front");
  }
}
'@
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing, System.Windows.Forms
[TaffyDesktop]::Init()
[TaffyDesktop]::CancelFile = $CancelFile
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Length -eq 0) { continue }
  [Console]::Out.WriteLine([TaffyDesktop]::Handle($line))
  [Console]::Out.Flush()
}
`;

interface Pending {
  resolve(fields: string[]): void;
  reject(err: Error): void;
  timer: NodeJS.Timeout;
}

export class DesktopHelper implements DesktopBackend {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private generation = 0;
  private closed = false;
  private cancelFile: string | null = null;
  private rejectStart: ((error: Error) => void) | null = null;
  private startTimer: NodeJS.Timeout | null = null;

  // A process factory permits offline transport tests without starting PowerShell.
  constructor(
    private timeoutMs = 20_000,
    private factory?: (cancelFile: string) => ChildProcessWithoutNullStreams,
    private stopGraceMs = 250,
  ) {}

  async request(cmd: string, ...args: (string | number)[]): Promise<string[]> {
    if (this.closed) throw new Error("桌面控制已关闭");
    if (process.platform !== "win32" && !this.factory) throw new Error("看屏幕、操作鼠标键盘目前只支持 Windows");
    const generation = this.generation;
    await this.start();
    if (this.closed || this.generation !== generation) throw new Error("桌面操作已取消");
    const proc = this.proc;
    if (!proc) throw new Error("桌面控制进程没有启动");
    const id = this.nextId++;
    return new Promise<string[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.reset(new Error(`桌面操作超时（${cmd}）`), proc);
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      proc.stdin.write([id, cmd, ...args.map(String)].join("\t") + "\n", (error) => {
        if (error) this.reset(error, proc);
      });
    });
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    const cancelFile = path.join(os.tmpdir(), `agent-taffy-desktop-cancel-${randomUUID()}`);
    const proc = this.factory ? this.factory(cancelFile) : this.spawn(cancelFile);
    this.proc = proc;
    this.cancelFile = cancelFile;
    let stderr = "";
    proc.stderr.on("data", (d) => (stderr = (stderr + String(d)).slice(-2000)));

    this.ready = new Promise<void>((resolve, reject) => {
      this.rejectStart = reject;
      this.startTimer = setTimeout(() => this.reset(new Error("桌面控制进程启动超时"), proc), 60_000);
      const lines = readline.createInterface({ input: proc.stdout });
      lines.on("line", (line) => {
        if (this.proc !== proc) return;
        if (line === "ready") {
          if (this.startTimer) clearTimeout(this.startTimer);
          this.startTimer = null;
          this.rejectStart = null;
          resolve();
          return;
        }
        const [id, status, ...fields] = line.split("\t");
        const p = this.pending.get(Number(id));
        if (!p) return;
        this.pending.delete(Number(id));
        clearTimeout(p.timer);
        if (status === "ok") p.resolve(fields);
        else p.reject(new Error(Buffer.from(fields[0] ?? "", "base64").toString("utf8") || "桌面操作失败"));
      });
      const fail = (error: Error) => this.reset(error, proc);
      proc.stdin.on("error", fail);
      proc.on("error", fail);
      proc.on("exit", (code) => {
        lines.close();
        fail(new Error(`桌面控制进程退出了（${code}）${stderr ? "：" + stderr.trim() : ""}`));
      });
    });
    this.ready.catch(() => undefined);
    return this.ready;
  }

  private spawn(cancelFile: string): ChildProcessWithoutNullStreams {
    const script = path.join(os.tmpdir(), `agent-taffy-desktop-${createHash("sha1").update(HELPER_SCRIPT).digest("hex").slice(0, 10)}.ps1`);
    // 带 BOM 写成 UTF-8，Windows PowerShell 才不会把中文注释当乱码
    fs.writeFileSync(script, "﻿" + HELPER_SCRIPT, "utf8");
    return spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-CancelFile", cancelFile], {
      windowsHide: true,
    });
  }

  private reset(error: Error, expected = this.proc): void {
    if (expected !== this.proc) return; // A retired process must not cancel its replacement.
    const proc = this.proc;
    const cancelFile = this.cancelFile;
    this.generation++;
    this.proc = null;
    this.ready = null;
    this.cancelFile = null;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
    this.rejectStart?.(error);
    this.rejectStart = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
    if (!proc) return;
    // Let C# notice cancellation and run its finally blocks (release held keys or
    // mouse buttons) before terminating. No further commands go to this process.
    try { if (cancelFile) fs.writeFileSync(cancelFile, "cancel", "utf8"); } catch {}
    const cleanup = () => { try { if (cancelFile) fs.rmSync(cancelFile, { force: true }); } catch {} };
    const timer = setTimeout(() => { proc.kill(); cleanup(); }, this.stopGraceMs);
    timer.unref();
    proc.once("exit", () => { clearTimeout(timer); cleanup(); });
  }

  cancel(): void {
    this.reset(new Error("桌面操作已取消"));
  }

  dispose(): void {
    this.closed = true;
    this.reset(new Error("桌面控制已关闭"));
  }
}
