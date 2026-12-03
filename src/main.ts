import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, shell, Tray } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TaffyAgent } from "./agent.js";
import { configPath, loadConfig, saveConfig, type AppConfig } from "./config.js";
import { ANIMATIONS, CELL_H, CELL_W, loadPet } from "./pet.js";
import { createTts, speakable, type TtsProvider } from "./tts/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const WIN_W = 380;
const WIN_H = 460;

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let cfg: AppConfig;
let agent: TaffyAgent;
let tts: TtsProvider;

function send(channel: string, ...args: unknown[]) {
  win?.webContents.send(channel, ...args);
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  win = new BrowserWindow({
    width: WIN_W,
    height: WIN_H,
    x: workArea.x + workArea.width - WIN_W - 24,
    y: workArea.y + workArea.height - WIN_H,
    transparent: true,
    frame: false,
    resizable: false,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(ROOT, "src", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true);
  // 透明区域默认点击穿透，渲染进程在鼠标移到塔菲/气泡上时再关掉
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(ROOT, "renderer", "index.html"));
}

function createTray(sheetDataUrl: string | null) {
  let icon = nativeImage.createEmpty();
  if (sheetDataUrl) {
    try {
      const img = nativeImage.createFromDataURL(sheetDataUrl);
      if (!img.isEmpty()) icon = img.crop({ x: 0, y: 0, width: CELL_W, height: CELL_H }).resize({ width: 16, height: 16 });
    } catch {
      /* 某些平台 nativeImage 不支持 webp，就用空图标 */
    }
  }
  tray = new Tray(icon);
  tray.setToolTip("塔菲");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "显示 / 隐藏", click: () => (win?.isVisible() ? win.hide() : win?.show()) },
      { label: "和塔菲说话 (Alt+T)", click: () => send("open-input") },
      { label: "开始新对话", click: () => newConversation() },
      { type: "separator" },
      { label: "打开配置文件", click: () => shell.openPath(configPath()) },
      { label: "打开工作目录", click: () => shell.openPath(cfg.workDir) },
      { type: "separator" },
      { label: "退出", click: () => app.quit() },
    ]),
  );
}

function newConversation() {
  agent.resetSession();
  cfg.sessionId = undefined;
  saveConfig(cfg);
  send("agent:state", "waving");
  send("bubble:set", "新的一天，新的冒险！主人想让本小姐做什么？");
}

function describeTool(name: string, input: Record<string, unknown>): string {
  const pick = (k: string) => (typeof input[k] === "string" ? String(input[k]) : "");
  const detail = pick("command") || pick("file_path") || pick("url") || pick("query") || pick("pattern");
  return detail ? `${name}: ${detail.slice(0, 300)}` : name;
}

async function speak(text: string) {
  const t = speakable(text);
  if (!t) return;
  try {
    const r = await tts.synthesize(t);
    if (r) send("tts:play", { b64: r.audio.toString("base64"), mime: r.mime });
  } catch (e) {
    console.warn("[tts]", e);
  }
}

function registerIpc() {
  ipcMain.handle("pet:get", () => {
    const pet = loadPet(cfg.petDir);
    return {
      pet: pet ? { name: pet.manifest.displayName, sheet: pet.spritesheetDataUrl } : null,
      animations: ANIMATIONS,
      cell: { w: CELL_W, h: CELL_H },
      scale: cfg.scale,
      configPath: configPath(),
    };
  });

  ipcMain.on("mouse:ignore", (_e, ignore: boolean) => {
    win?.setIgnoreMouseEvents(ignore, { forward: true });
  });

  // 拖动：渲染进程报告鼠标在屏幕上的位移
  let dragOrigin: { mx: number; my: number; wx: number; wy: number } | null = null;
  ipcMain.on("drag:start", (_e, mx: number, my: number) => {
    if (!win) return;
    const [wx, wy] = win.getPosition();
    dragOrigin = { mx, my, wx, wy };
  });
  ipcMain.on("drag:move", (_e, mx: number, my: number) => {
    if (!win || !dragOrigin) return;
    win.setPosition(Math.round(dragOrigin.wx + mx - dragOrigin.mx), Math.round(dragOrigin.wy + my - dragOrigin.my));
  });
  ipcMain.on("drag:end", () => (dragOrigin = null));

  ipcMain.on("agent:cancel", () => agent.cancel());
  ipcMain.on("agent:new", () => newConversation());

  ipcMain.on("agent:send", (_e, text: string) => {
    void agent.send(text, {
      onState: (s) => send("agent:state", s),
      onTextDelta: (d) => send("agent:delta", d),
      onTool: (name, input) => send("agent:tool", describeTool(name, input)),
      onSession: (id) => {
        if (cfg.sessionId !== id) {
          cfg.sessionId = id;
          saveConfig(cfg);
        }
      },
      onDone: (full) => {
        send("agent:done", full);
        void speak(full);
      },
      onError: (m) => {
        send("agent:error", m);
        void speak(m);
      },
      askPermission: async (toolName, input) => {
        if (!win) return false;
        win.show();
        const { response } = await dialog.showMessageBox(win, {
          type: "question",
          buttons: ["允许", "拒绝"],
          defaultId: 1,
          cancelId: 1,
          title: "塔菲想要执行操作",
          message: "塔菲想要执行下面的操作，可以吗？",
          detail: describeTool(toolName, input),
        });
        return response === 0;
      },
    });
  });
}

app.whenReady().then(() => {
  cfg = loadConfig();
  const persona = fs.readFileSync(path.join(ROOT, "prompts", "taffy.md"), "utf8");
  agent = new TaffyAgent(cfg, persona);
  tts = createTts(cfg.tts);

  registerIpc();
  createWindow();
  const pet = loadPet(cfg.petDir);
  createTray(pet?.spritesheetDataUrl ?? null);

  globalShortcut.register("Alt+T", () => {
    win?.show();
    send("open-input");
  });
});

app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());
