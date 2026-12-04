import { BrowserWindow, clipboard } from "electron";
import QRCode from "qrcode";
import { generateToken, lanAddresses, RemoteServer, type RemoteDeps } from "./server.js";
import type { AppConfig } from "../config.js";

/** 电脑端的手机遥控开关、配对二维码窗口 */
export class RemoteControl {
  private server: RemoteServer | null = null;
  private pairWin: BrowserWindow | null = null;

  constructor(
    private cfg: AppConfig,
    private deps: RemoteDeps,
    private opts: { webDir: string; save(): void; note(msg: string): void },
  ) {}

  get running(): boolean {
    return this.server !== null;
  }

  /** 按配置启动或关闭服务 */
  async apply(): Promise<void> {
    await this.server?.stop();
    this.server = null;
    const r = this.cfg.remote;
    if (!r.enabled) return;
    if (!r.token) {
      r.token = generateToken();
      this.opts.save();
    }
    const server = new RemoteServer(this.deps, {
      port: r.port,
      token: r.token,
      allowPublic: r.allowPublic === true,
      webDir: this.opts.webDir,
    });
    try {
      await server.start();
      this.server = server;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      this.opts.note(code === "EADDRINUSE"
        ? `手机遥控的端口 ${r.port} 被占用了，可以在配置里改 remote.port`
        : `手机遥控没能启动：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async setEnabled(on: boolean): Promise<void> {
    this.cfg.remote.enabled = on;
    this.opts.save();
    await this.apply();
    if (on && this.server) await this.showPairing();
    if (!on) this.pairWin?.close();
  }

  /** 换一个配对码，已经配对的手机需要重新扫码 */
  async resetToken(): Promise<void> {
    this.cfg.remote.token = generateToken();
    this.opts.save();
    await this.apply();
    if (this.pairWin && !this.pairWin.isDestroyed()) await this.showPairing();
  }

  pairingUrls(): string[] {
    const port = this.server?.port ?? this.cfg.remote.port;
    const token = encodeURIComponent(this.cfg.remote.token);
    return lanAddresses().map((ip) => `http://${ip}:${port}/#token=${token}`);
  }

  async showPairing(): Promise<void> {
    if (!this.server) {
      this.opts.note("手机遥控还没开启");
      return;
    }
    const urls = this.pairingUrls();
    if (!urls.length) {
      this.opts.note("没找到局域网地址，电脑连上 Wi-Fi 或网线了吗？");
      return;
    }
    const qr = await QRCode.toDataURL(urls[0], { margin: 1, width: 280 });
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const html = `<!doctype html><meta charset="utf-8"><title>手机配对</title>
<style>body{font-family:"Microsoft YaHei",sans-serif;margin:16px;text-align:center;color:#333}
img{width:280px;height:280px}code{display:block;word-break:break-all;font-size:12px;margin:6px 0;user-select:all}
p{font-size:13px;line-height:1.5;margin:8px 0}small{color:#888}</style>
<p>手机和电脑连同一个 Wi-Fi，用 iPhone 相机扫码打开，<br>或者在 塔菲 App 里扫码。</p>
<img src="${qr}" alt="QR">
${urls.map((u) => `<code>${esc(u)}</code>`).join("")}
<p><small>这个链接里带着配对码，别发给别人。<br>想让旧的配对失效：托盘菜单 → 重新生成配对码。</small></p>`;

    if (this.pairWin && !this.pairWin.isDestroyed()) this.pairWin.close();
    const win = new BrowserWindow({
      width: 380,
      height: 520 + Math.max(0, urls.length - 1) * 36,
      title: "手机配对",
      resizable: false,
      minimizable: false,
      maximizable: false,
      autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    });
    this.pairWin = win;
    win.on("closed", () => {
      if (this.pairWin === win) this.pairWin = null;
    });
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  }

  copyLink(): void {
    const u = this.pairingUrls()[0];
    if (u) {
      clipboard.writeText(u);
      this.opts.note("配对链接已复制");
    }
  }

  async dispose(): Promise<void> {
    await this.server?.stop();
    this.server = null;
  }
}
