import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, Tray } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TaffyAgent } from "./agent.js";
import { configPath, loadConfig, saveConfig, type AppConfig } from "./config.js";
import { ANIMATIONS, CELL_H, CELL_W, loadPet, type LoadedPet } from "./pet.js";
import { RemoteControl } from "./remote/desktop.js";
import type { RemotePet, RemoteSink } from "./remote/server.js";
import { DEFAULT_STT_COMMON } from "./stt/config.js";
import { createStt, encodeWav, type SttProvider } from "./stt/index.js";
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
let stt: SttProvider;
let speech: AbortController | null = null;
let conversationVersion = 0;
let remote: RemoteControl;
let remotePet: RemotePet | null | undefined;

function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, ...args);
  }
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
      // 快捷键触发的录音和朗读都没有页面内的点击，需要允许无手势播放/录音
      autoplayPolicy: "no-user-gesture-required",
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
  tray.setContextMenu(buildTrayMenu());
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: "显示 / 隐藏", click: () => (win?.isVisible() ? win.hide() : win?.show()) },
    { label: "和塔菲说话 (Alt+T)", click: () => send("open-input") },
    { label: `语音输入 (${voiceHotkey()})`, click: () => send("voice:toggle"), enabled: cfg.stt.provider !== "none" },
    { label: "开始新对话", click: () => newConversation() },
    { type: "separator" },
    {
      label: "手机遥控",
      type: "checkbox",
      checked: cfg.remote.enabled,
      click: (item) => void remote.setEnabled(item.checked).then(() => tray?.setContextMenu(buildTrayMenu())),
    },
    { label: "手机配对二维码…", click: () => void remote.showPairing(), enabled: cfg.remote.enabled },
    { label: "复制配对链接", click: () => remote.copyLink(), enabled: cfg.remote.enabled },
    { label: "重新生成配对码", click: () => void remote.resetToken(), enabled: cfg.remote.enabled },
    { type: "separator" },
    { label: "试听语音", click: () => void speak("哼哼，本小姐的声音怎么样？这是一句试听。", true) },
    { label: "重新加载语音设置", click: () => reloadVoice() },
    { type: "separator" },
    { label: "打开配置文件", click: () => shell.openPath(configPath()) },
    { label: "打开工作目录", click: () => shell.openPath(cfg.workDir) },
    { type: "separator" },
    { label: "退出", click: () => app.quit() },
  ]);
}

function newConversation() {
  conversationVersion++;
  stopSpeech();
  agent.cancel();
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

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

let fallbackNoted = false;
function setupTts() {
  fallbackNoted = false;
  stopSpeech();
  tts?.dispose?.();
  tts = createTts(cfg.tts, ROOT, (err) => {
    console.warn("[tts] 自定义语音出错，改用默认音色：", err);
    if (!fallbackNoted) {
      fallbackNoted = true; // 每次加载只提示一次，免得刷屏
      send("bubble:note", `自定义语音出错，先用默认音色顶上：${errMsg(err)}`);
    }
  });
}

// ---------------- 语音输入 ----------------

const voiceHotkey = () => cfg.stt.hotkey || DEFAULT_STT_COMMON.hotkey;

function voiceConfig() {
  return {
    autoSend: cfg.stt.autoSend ?? DEFAULT_STT_COMMON.autoSend,
    silenceMs: cfg.stt.silenceMs ?? DEFAULT_STT_COMMON.silenceMs,
    maxSeconds: cfg.stt.maxSeconds ?? DEFAULT_STT_COMMON.maxSeconds,
    hotkey: voiceHotkey(),
    enabled: cfg.stt.provider !== "none",
  };
}

function setupStt() {
  stt = createStt(cfg.stt, {
    baseDir: ROOT,
    dataDir: app.getPath("userData"),
    onStatus: (m) => send("bubble:note", m),
  });
}

let registeredVoiceKey: string | null = null;
function registerVoiceHotkey() {
  if (registeredVoiceKey) globalShortcut.unregister(registeredVoiceKey);
  registeredVoiceKey = null;
  if (cfg.stt.provider === "none") return;
  const key = voiceHotkey();
  try {
    if (globalShortcut.register(key, () => send("voice:toggle"))) registeredVoiceKey = key;
    else send("bubble:note", `语音输入快捷键 ${key} 被别的程序占用了，可以在配置里改 stt.hotkey`);
  } catch (e) {
    send("bubble:note", `语音输入快捷键 ${key} 无效：${errMsg(e)}`);
  }
}

/** 重新读取配置里的语音输出和语音输入设置（含插件代码），不用重启 */
function reloadVoice() {
  const fresh = loadConfig();
  cfg.tts = fresh.tts;
  cfg.stt = fresh.stt;
  setupTts();
  setupStt();
  registerVoiceHotkey();
  tray?.setContextMenu(buildTrayMenu());
  send("voice:config", voiceConfig());
  send("bubble:note", `语音设置已重新加载（朗读：${cfg.tts.provider}，语音输入：${cfg.stt.provider}）`);
  void speak("语音设置已经更新啦，听听看～", true);
}

/** report 为 true 时把错误显示在气泡里（试听时用） */
async function speak(text: string, report = false) {
  stopSpeech();
  const t = speakable(text);
  if (!t) return;
  if (cfg.tts.provider === "none") {
    if (report) send("bubble:note", "当前语音设置不朗读（provider 为 none）");
    return;
  }
  const current = new AbortController();
  speech = current;
  send("tts:status", "正在生成语音…");
  try {
    const r = await tts.synthesize(t, current.signal);
    if (speech !== current) return;
    send("tts:status", null);
    if (r) send("tts:play", { b64: r.audio.toString("base64"), mime: r.mime });
    else if (report) send("bubble:note", "当前语音设置不朗读（provider 为 none，或插件返回了 null）");
  } catch (e) {
    if (speech !== current || current.signal.aborted) return;
    console.warn("[tts]", e);
    send("tts:status", null);
    if (report) send("bubble:note", `语音出错：${errMsg(e)}`);
    else send("tts:status", `语音暂不可用：${errMsg(e)}`);
  } finally {
    if (speech === current) speech = null;
  }
}

function stopSpeech() {
  speech?.abort();
  speech = null;
  send("tts:stop");
  send("tts:status", null);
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
      voice: voiceConfig(),
    };
  });

  // 语音输入：渲染进程录好 16kHz 单声道 PCM，这里转成文字
  ipcMain.handle("voice:transcribe", async (_e, buf: unknown, sampleRate: unknown) => {
    if (!(buf instanceof ArrayBuffer) || !buf.byteLength || buf.byteLength % 4 !== 0 ||
        typeof sampleRate !== "number" || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000) {
      return { error: "录音数据格式不对" };
    }
    const samples = new Float32Array(buf);
    if (samples.length > sampleRate * 120) return { error: "录音太长了" };
    if (samples.some((sample) => !Number.isFinite(sample))) return { error: "录音包含无效采样值" };
    try {
      const text = await stt.transcribe({ samples, sampleRate, wav: encodeWav(samples, sampleRate) });
      return { text };
    } catch (e) {
      console.warn("[stt]", e);
      return { error: errMsg(e) };
    }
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

  ipcMain.on("agent:cancel", () => {
    stopSpeech();
    agent.cancel();
  });
  ipcMain.on("tts:stop-request", () => stopSpeech());
  ipcMain.on("agent:new", () => newConversation());

  ipcMain.on("agent:send", (_e, text: string) => void runTurn(text));
}

/**
 * 跑一轮对话。桌面上打字/语音时 phone 为空；手机遥控时传入 phone，
 * 回复同时推给手机和桌面上的塔菲（桌面只显示不朗读，权限请求由手机确认）。
 */
function runTurn(text: string, phone?: RemoteSink): Promise<void> {
  stopSpeech();
  const version = conversationVersion;
  const live = () => version === conversationVersion;
  if (phone) send("remote:turn", text);
  return agent.send(text, {
    onState: (s) => { if (!live()) return; send("agent:state", s); phone?.onState(s); },
    onTextDelta: (d) => { if (!live()) return; send("agent:delta", d); phone?.onTextDelta(d); },
    onTool: (name, input) => {
      if (!live()) return;
      const detail = describeTool(name, input);
      send("agent:tool", detail);
      phone?.onTool(detail);
    },
    onSession: (id) => {
      if (!live()) return;
      if (cfg.sessionId !== id) {
        cfg.sessionId = id;
        saveConfig(cfg);
      }
    },
    onDone: (full) => {
      if (!live()) return phone?.onError("已经开始新对话了");
      send("agent:done", full);
      if (phone) phone.onDone(full);
      else void speak(full);
    },
    onError: (m) => {
      if (!live()) return phone?.onError(m);
      send("agent:error", m);
      if (phone) phone.onError(m);
      else void speak(m);
    },
    askPermission: async (toolName, input) => {
      if (!live()) return false;
      if (phone) return phone.askPermission(toolName, describeTool(toolName, input));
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
      return response === 0 && live();
    },
  });
}

function getRemotePet(): RemotePet | null {
  if (remotePet !== undefined) return remotePet;
  const pet: LoadedPet | null = loadPet(cfg.petDir);
  const m = pet?.spritesheetDataUrl.match(/^data:([^;]+);base64,(.*)$/s);
  remotePet = pet && m
    ? { name: pet.manifest.displayName, sheet: Buffer.from(m[2], "base64"), mime: m[1], cell: { w: CELL_W, h: CELL_H }, animations: ANIMATIONS }
    : null;
  return remotePet;
}

function setupRemote() {
  remote = new RemoteControl(cfg, {
    runTurn: (text, sink) => runTurn(text, sink),
    busy: () => agent.busy,
    cancel: () => {
      stopSpeech();
      agent.cancel();
    },
    newConversation: () => newConversation(),
    getPet: getRemotePet,
    synthesize: async (text, signal) => {
      const t = speakable(text);
      return t && cfg.tts.provider !== "none" ? tts.synthesize(t, signal) : null;
    },
    ttsEnabled: () => cfg.tts.provider !== "none",
  }, {
    webDir: path.join(ROOT, "mobile"),
    save: () => saveConfig(cfg),
    note: (m) => send("bubble:note", m),
  });
  void remote.apply();
}

app.whenReady().then(() => {
  cfg = loadConfig();
  const persona = fs.readFileSync(path.join(ROOT, "prompts", "taffy.md"), "utf8");
  agent = new TaffyAgent(cfg, persona);
  setupTts();
  setupStt();

  // 只放行麦克风（语音输入用），其他权限一律拒绝
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
    callback(wc === win?.webContents && permission === "media" && types.length > 0 && types.every((t) => t === "audio"));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) =>
    wc === win?.webContents && permission === "media" && details.mediaType === "audio");

  registerIpc();
  createWindow();
  setupRemote();
  const pet = loadPet(cfg.petDir);
  createTray(pet?.spritesheetDataUrl ?? null);

  globalShortcut.register("Alt+T", () => {
    win?.show();
    send("open-input");
  });
  win?.webContents.once("did-finish-load", () => registerVoiceHotkey());

  // 之前下载过识别模型的话，后台提前加载，第一次说话更快
  setTimeout(() => stt.warmup?.().catch((e) => console.warn("[stt] 预加载失败", e)), 5000);
});

app.on("will-quit", () => {
  void remote?.dispose();
  stopSpeech();
  tts?.dispose?.();
  globalShortcut.unregisterAll();
});
app.on("window-all-closed", () => app.quit());
