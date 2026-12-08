import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, type IpcMainInvokeEvent, nativeImage, screen, session, shell, Tray, type NativeImage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TaffyAgent } from "./agent.js";
import { configPath, loadConfig, saveConfig, type AppConfig } from "./config.js";
import { ActionLog } from "./safety.js";
import { MemoryStore } from "./memory.js";
import { GreetingStore } from "./greeting.js";
import { OpeningGreetingSession } from "./greeting-session.js";
import { MEMORY_SERVER } from "./memory-tools.js";
import { ANIMATIONS, CELL_H, CELL_W, loadPet } from "./pet.js";
import { DEFAULT_STT_COMMON, LISTEN_MODES, type ListenMode } from "./stt/config.js";
import { createStt, encodeWav, type SttProvider } from "./stt/index.js";
import { createWakeDetector } from "./stt/wake.js";
import { transcribeWithWake } from "./stt/wake-input.js";
import { createTts, speakable, type TtsProvider } from "./tts/index.js";
import { LocalTaffyServiceManager } from "./tts/local-service.js";
import { waitFor } from "./tts/ready.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const WIN_W = 380;
const WIN_H = 460;

let win: BrowserWindow | null = null;
let memoryWin: BrowserWindow | null = null;
let memory: MemoryStore;
let tray: Tray | null = null;
let cfg: AppConfig;
let agent: TaffyAgent;
let tts: TtsProvider;
let localTts: LocalTaffyServiceManager;
let preparingLocalTts: Promise<void> | null = null;
let voiceSetupVersion = 0;
let closing = false;
let initialShowPending = false;
let petPageLoaded = false;
let pendingInputOpen = false;
let stt: SttProvider;
let wakeDetector: ReturnType<typeof createWakeDetector>;
let speech: AbortController | null = null;
let openingGreeting: OpeningGreetingSession;
let conversationVersion = 0;
let actionLog: ActionLog;

function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, ...args);
  }
}

function petHomePosition() {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  return {
    x: x + Math.max(0, width - WIN_W - 24),
    y: y + Math.max(0, height - WIN_H),
  };
}

function revealPet(pet: BrowserWindow, focus = false) {
  initialShowPending = false;
  // Only the bottom center contains the pet. Recover it if a display was unplugged
  // or the pet was dragged away, while preserving its position on other displays.
  const bounds = pet.getBounds();
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height - 20;
  if (!screen.getAllDisplays().some(({ workArea: a }) =>
    x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height
  )) {
    const home = petHomePosition();
    pet.setPosition(home.x, home.y);
  }
  if (pet.isMinimized()) pet.restore();
  if (focus) pet.show();
  else if (!pet.isVisible()) pet.showInactive();
}

function showInitialPet(pet: BrowserWindow) {
  if (initialShowPending && !closing && !pet.isDestroyed()) revealPet(pet);
}

function openPetInput(announce = false) {
  if (closing) return;
  const pet = win;
  if (!pet || pet.isDestroyed() || !petPageLoaded) {
    pendingInputOpen = true;
    return;
  }
  const wasHidden = !pet.isVisible();
  revealPet(pet, true);
  send("open-input");
  if (announce || wasHidden) send("greeting:requested");
}

function createWindow() {
  const pet = win = new BrowserWindow({
    width: WIN_W,
    height: WIN_H,
    ...petHomePosition(),
    show: false,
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
  initialShowPending = true;
  pet.setAlwaysOnTop(true, "floating");
  pet.setVisibleOnAllWorkspaces(true);
  // 透明区域默认点击穿透，渲染进程在鼠标移到塔菲/气泡上时再关掉
  pet.setIgnoreMouseEvents(true, { forward: true });
  pet.on("show", refreshTrayMenu);
  pet.on("hide", () => {
    initialShowPending = false;
    refreshTrayMenu();
    openingGreeting?.cancel();
    send("greeting:cancelled");
  });
  pet.webContents.on("did-start-loading", () => {
    petPageLoaded = false;
    openingGreeting?.cancel();
  });
  pet.webContents.on("did-finish-load", () => {
    petPageLoaded = true;
    showInitialPet(pet);
    if (pendingInputOpen) {
      pendingInputOpen = false;
      openPetInput(true);
    }
  });
  pet.webContents.once("did-finish-load", () => {
    registerVoiceHotkey();
    prepareWake();
    prepareTtsService();
  });
  void pet.loadFile(path.join(ROOT, "renderer", "index.html")).catch((error) => {
    if (!closing && !pet.isDestroyed()) console.error("[pet] 桌宠界面加载失败：", error);
  });
}

/** 托盘图标先用粉色圆点占位；nativeImage 读不了 webp 图集，等渲染进程把塔菲的头像画成 PNG 发过来再换上 */
function createTray() {
  tray = new Tray(placeholderTrayIcon());
  tray.setToolTip("塔菲");
  tray.on("click", () => toggleWindow());
  refreshTrayMenu();
}

function refreshTrayMenu() {
  tray?.setContextMenu(buildTrayMenu());
}

function toggleWindow() {
  setPetVisible(!win?.isVisible());
}

function setPetVisible(visible: boolean) {
  if (!win || win.isDestroyed() || closing) return;
  if (!visible) {
    initialShowPending = false;
    pendingInputOpen = false;
    win.hide();
    return;
  }
  revealPet(win, true);
  send("greeting:requested");
}

function placeholderTrayIcon(): NativeImage {
  const icon = nativeImage.createFromBitmap(pinkDot(16), { width: 16, height: 16, scaleFactor: 1 });
  icon.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: pinkDot(32) });
  return icon;
}

/** 抗锯齿的粉色圆点，nativeImage 原始位图格式（BGRA，透明度预乘） */
function pinkDot(size: number): Buffer {
  const buf = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  const radius = size / 2 - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = Math.max(0, Math.min(1, radius - Math.hypot(x - center, y - center) + 0.5));
      const i = (y * size + x) * 4;
      buf[i] = Math.round(0xa6 * alpha);
      buf[i + 1] = Math.round(0x6a * alpha);
      buf[i + 2] = Math.round(0xe8 * alpha);
      buf[i + 3] = Math.round(0xff * alpha);
    }
  }
  return buf;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TRAY_ICON_SIZES = [16, 20, 24, 32, 48];

/** 渲染进程发来的 [{ size, png }]：size 是像素边长（16 对应 100% 缩放），png 是 PNG 文件内容 */
function trayIconFromPngs(images: unknown): NativeImage | null {
  if (!Array.isArray(images)) return null;
  let icon: NativeImage | null = null;
  for (const item of images.slice(0, TRAY_ICON_SIZES.length)) {
    const { size, png } = (item ?? {}) as { size?: unknown; png?: unknown };
    if (typeof size !== "number" || !TRAY_ICON_SIZES.includes(size)) continue;
    if (!(png instanceof ArrayBuffer) || png.byteLength > 64 * 1024) continue;
    const buffer = Buffer.from(png);
    if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) continue;
    const scaleFactor = size / 16;
    if (!icon) {
      const first = nativeImage.createFromBuffer(buffer, { scaleFactor });
      if (!first.isEmpty()) icon = first;
    } else {
      icon.addRepresentation({ scaleFactor, buffer });
    }
  }
  return icon;
}

function buildTrayMenu() {
  const visible = !!win?.isVisible();
  return Menu.buildFromTemplate([
    { label: visible ? "隐藏塔菲" : "显示塔菲", click: () => setPetVisible(!visible) },
    {
      label: "和塔菲说话 (Alt+T)",
      click: () => openPetInput(),
    },
    { label: `语音输入 (${voiceHotkey()})`, click: () => send("voice:toggle"), enabled: cfg.stt.provider !== "none" },
    {
      label: "免按键说话",
      enabled: cfg.stt.provider !== "none",
      submenu: [
        { label: `关闭（按 ${voiceHotkey()} 说话）`, type: "radio", checked: listenMode() === "push", click: () => setListenMode("push") },
        { label: `喊“${wakeWords()[0]}”再说`, type: "radio", checked: listenMode() === "wake", click: () => setListenMode("wake") },
        { label: "一直听，说什么都回", type: "radio", checked: listenMode() === "always", click: () => setListenMode("always") },
      ],
    },
    { label: "开始新对话", click: () => newConversation() },
    { label: "信任塔菲（操作不再弹窗确认）", type: "checkbox", checked: cfg.trustMode, click: (item) => setTrustMode(item.checked) },
    {
      label: "塔菲的记忆",
      submenu: [
        { label: `查看和管理记忆（${memory.size} 条）…`, click: () => openMemoryWindow() },
        { label: "长期记忆", type: "checkbox", checked: cfg.memory !== false, click: (item) => setMemoryEnabled(item.checked) },
        { type: "separator" },
        { label: "清空所有记忆…", enabled: memory.size > 0, click: () => void confirmClearMemory() },
      ],
    },
    ...(process.platform === "win32"
      ? [{ label: "让塔菲看屏幕、动鼠标键盘", type: "checkbox" as const, checked: cfg.desktopControl, click: (item: Electron.MenuItem) => setDesktopControl(item.checked) }]
      : []),
    { type: "separator" },
    { label: "试听语音", click: () => void speak("哼哼，本小姐的声音怎么样？这是一句试听。", true) },
    { label: "重新加载语音设置", click: () => reloadVoice() },
    { type: "separator" },
    { label: "打开配置文件", click: () => shell.openPath(configPath()) },
    { label: "打开工作目录", click: () => shell.openPath(cfg.workDir) },
    { label: "查看操作日志", click: () => openActionLog() },
    { type: "separator" },
    { label: "退出塔菲", click: () => app.quit() },
  ]);
}

/** 托盘/右键菜单或确认框里切换信任模式，记进配置文件 */
function setTrustMode(on: boolean) {
  if (cfg.trustMode === on) return;
  cfg.trustMode = on;
  saveConfig(cfg);
  refreshTrayMenu();
  send(
    "bubble:note",
    on ? "信任模式已打开：本小姐做事不再弹窗问你啦，删文件、改系统设置前还是会问一句" : "信任模式已关闭：运行命令、改文件前会先问你",
  );
}

/** 用记事本等默认程序打开操作日志；还没有记录时先建一个空文件 */
function openActionLog() {
  if (!fs.existsSync(actionLog.file)) {
    fs.mkdirSync(path.dirname(actionLog.file), { recursive: true });
    fs.writeFileSync(actionLog.file, "\ufeff", "utf8");
  }
  void shell.openPath(actionLog.file);
}

// ---------------- 长期记忆 ----------------

function setMemoryEnabled(on: boolean) {
  if ((cfg.memory !== false) === on) return;
  cfg.memory = on;
  saveConfig(cfg);
  refreshTrayMenu();
  memoryWin?.webContents.send("memory:changed");
  send(
    "bubble:note",
    on ? "长期记忆已打开：本小姐会记住主人的习惯和待办" : "长期记忆已关闭：已有的记忆先收起来，不会再记新的",
  );
}

async function confirmClearMemory() {
  if (!memory.size) return;
  const parent = memoryWin && !memoryWin.isDestroyed() ? memoryWin : undefined;
  const opts = {
    type: "warning" as const,
    buttons: ["清空", "取消"],
    defaultId: 1,
    cancelId: 1,
    title: "清空塔菲的记忆",
    message: `要让塔菲忘掉全部 ${memory.size} 条记忆吗？`,
    detail: "清空后无法恢复。",
  };
  const { response } = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
  if (response !== 0) return;
  memory.clear();
  send("bubble:note", "记忆清空了……本小姐是谁？这是哪？");
}

function openMemoryWindow() {
  if (memoryWin && !memoryWin.isDestroyed()) {
    memoryWin.show();
    memoryWin.focus();
    return;
  }
  memoryWin = new BrowserWindow({
    width: 460,
    height: 600,
    minWidth: 360,
    minHeight: 360,
    title: "塔菲的记忆",
    autoHideMenuBar: true,
    backgroundColor: "#fff8fb",
    webPreferences: {
      preload: path.join(ROOT, "src", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  memoryWin.setMenu(null);
  memoryWin.on("closed", () => (memoryWin = null));
  memoryWin.loadFile(path.join(ROOT, "renderer", "memory.html"));
}

function memorySnapshot() {
  return { entries: memory.list(), enabled: cfg.memory !== false, file: memory.file };
}

/** 托盘/右键菜单里切换桌面控制，下一句话起生效 */
function setDesktopControl(on: boolean) {
  if (cfg.desktopControl === on) return;
  cfg.desktopControl = on;
  if (!on) agent.cancel();
  saveConfig(cfg);
  refreshTrayMenu();
  send(
    "bubble:note",
    on ? "本小姐现在能看屏幕、帮你点鼠标敲键盘啦。想让我停就把鼠标甩到屏幕左上角" : "好，不看你的屏幕、也不碰鼠标键盘了",
  );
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
  const memoryTool = name.startsWith(`mcp__${MEMORY_SERVER}__`) ? name.slice(MEMORY_SERVER.length + 7) : "";
  if (memoryTool) {
    const text = typeof input.text === "string" ? input.text.slice(0, 120) : "";
    const ref = typeof input.id === "string" ? input.id : "";
    const labels: Record<string, string> = { remember: "记下来", update_memory: "改记忆", forget: "忘掉", complete_todo: "完成待办" };
    return `${labels[memoryTool] ?? memoryTool}：${text || ref}`;
  }
  const pick = (k: string) => (typeof input[k] === "string" ? String(input[k]) : "");
  const pos = typeof input.x === "number" && typeof input.y === "number" ? `(${input.x}, ${input.y})` : "";
  const detail =
    pick("command") || pick("file_path") || pick("url") || pick("query") || pick("pattern") || pick("keys") || pick("text") || pos;
  const label = name.replace(/^mcp__desktop__/, "桌面·");
  return detail ? `${label}: ${detail.slice(0, 300)}` : label;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

let fallbackNoted = false;
function setupTts() {
  voiceSetupVersion++;
  preparingLocalTts = null;
  fallbackNoted = false;
  stopSpeech();
  tts?.dispose?.();
  const selected = cfg.tts;
  tts = createTts(selected, ROOT, (err) => {
    console.warn("[tts] 自定义语音出错，改用默认音色：", err);
    if (!fallbackNoted) {
      fallbackNoted = true; // 每次加载只提示一次，免得刷屏
      send("bubble:note", `自定义语音出错，先用默认音色顶上：${errMsg(err)}`);
    }
  }, () => localTts.ensure(selected));
}

/** 窗口先出现，后台加载模型；马上说话时由 provider 等待同一份启动任务。 */
function prepareTtsService() {
  if (preparingLocalTts) return;
  const version = voiceSetupVersion;
  const selected = cfg.tts;
  try {
    if (!localTts.plan(selected)) return;
  } catch (error) {
    send("bubble:note", `本地语音设置有误：${errMsg(error)}`);
    return;
  }
  send("bubble:note", "正在准备塔菲语音，模型加载需要一点时间…");
  const pending = preparingLocalTts = localTts.ensure(selected);
  void pending.then(() => {
    if (!closing && voiceSetupVersion === version) {
      if (!speech) send("tts:status", null);
      send("bubble:note", "塔菲语音已就绪。");
    }
  }).catch((error) => {
    if (!closing && voiceSetupVersion === version) send("bubble:note", `塔菲语音启动失败：${errMsg(error)}`);
  }).finally(() => {
    if (preparingLocalTts === pending) preparingLocalTts = null;
  });
}

// ---------------- 语音输入 ----------------

const voiceHotkey = () => cfg.stt.hotkey || DEFAULT_STT_COMMON.hotkey;

function listenMode(): ListenMode {
  const mode = cfg.stt.listenMode;
  return mode && LISTEN_MODES.includes(mode) ? mode : "push";
}

function wakeWords(): string[] {
  const words = (Array.isArray(cfg.stt.wakeWords) ? cfg.stt.wakeWords : [])
    .filter((w): w is string => typeof w === "string" && w.trim() !== "")
    .map((w) => w.trim().slice(0, 20))
    .slice(0, 10);
  return words.length ? words : [...DEFAULT_STT_COMMON.wakeWords];
}

function voiceConfig() {
  const followUp = Number(cfg.stt.followUpSeconds ?? DEFAULT_STT_COMMON.followUpSeconds);
  return {
    autoSend: cfg.stt.autoSend ?? DEFAULT_STT_COMMON.autoSend,
    silenceMs: cfg.stt.silenceMs ?? DEFAULT_STT_COMMON.silenceMs,
    maxSeconds: cfg.stt.maxSeconds ?? DEFAULT_STT_COMMON.maxSeconds,
    hotkey: voiceHotkey(),
    enabled: cfg.stt.provider !== "none",
    listenMode: listenMode(),
    wakeWords: wakeWords(),
    followUpSeconds: Number.isFinite(followUp) ? Math.min(60, Math.max(0, followUp)) : DEFAULT_STT_COMMON.followUpSeconds,
  };
}

/** 托盘/右键菜单里切换免按键说话，记进配置文件 */
function setListenMode(mode: ListenMode) {
  if (listenMode() === mode) return;
  cfg.stt.listenMode = mode;
  saveConfig(cfg);
  send("voice:config", voiceConfig());
  refreshTrayMenu();
  const notes = {
    push: `免按键说话已关闭，按 ${voiceHotkey()} 说话`,
    wake: `免按键说话已打开：喊一声“${wakeWords()[0]}”再说就行`,
    always: "免按键说话已打开：本小姐会回应听到的每一句话",
  };
  send("bubble:note", notes[mode]);
  prepareWake();
}

function setupStt() {
  stt = createStt(cfg.stt, {
    baseDir: ROOT,
    dataDir: app.getPath("userData"),
    onStatus: (m) => send("bubble:note", m),
  });
  wakeDetector ??= createWakeDetector({
    dataDir: app.getPath("userData"),
    onStatus: (m) => send("bubble:note", m),
  });
}

function prepareWake() {
  if (listenMode() !== "wake" || !wakeWords().includes("塔菲")) return;
  void wakeDetector.warmup().catch((e) => send("bubble:note", `声音唤醒模型加载失败：${errMsg(e)}`));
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
  prepareWake();
  send("bubble:note", `语音设置已重新加载（朗读：${cfg.tts.provider}，语音输入：${cfg.stt.provider}）`);
  prepareTtsService();
  void speak("语音设置已经更新啦，听听看～", true);
}

/** report 为 true 时把错误显示在气泡里（试听时用） */
async function speak(text: string, report = false, greetingToken?: string): Promise<boolean> {
  stopSpeech();
  const t = speakable(text);
  if (!t) return false;
  if (cfg.tts.provider === "none") {
    if (report) send("bubble:note", "当前语音设置不朗读（provider 为 none）");
    return false;
  }
  const current = new AbortController();
  speech = current;
  try {
    const selected = cfg.tts;
    if (greetingToken && selected.provider === "http" && selected.fallback === false && localTts.plan(selected)) {
      send("tts:status", "正在等塔菲语音就绪…", greetingToken);
      await waitFor(localTts.ensure(selected), current.signal);
      if (speech !== current) return false;
    }
    send("tts:status", "正在生成语音…", greetingToken);
    const r = await tts.synthesize(t, current.signal);
    if (speech !== current) return false;
    send("tts:status", null, greetingToken);
    if (r) send("tts:play", { b64: r.audio.toString("base64"), mime: r.mime, greetingToken });
    else {
      if (greetingToken) {
        openingGreeting.cancel(greetingToken);
        send("greeting:cancelled");
      }
      if (report) send("bubble:note", "当前语音设置不朗读（provider 为 none，或插件返回了 null）");
    }
    return !!r;
  } catch (e) {
    if (speech !== current || current.signal.aborted) return false;
    console.warn("[tts]", e);
    send("tts:status", null, greetingToken);
    if (report) send("bubble:note", `语音出错：${errMsg(e)}`);
    else send("tts:status", `语音暂不可用：${errMsg(e)}`, greetingToken);
    return false;
  } finally {
    if (speech === current) speech = null;
  }
}

function stopSpeech() {
  const openingToken = openingGreeting?.invalidate();
  speech?.abort();
  speech = null;
  send("tts:stop", openingToken ?? undefined);
  send("tts:status", null);
}

function registerIpc() {
  // Only the pet window can offer/accept a greeting; acknowledgement follows its idle check.
  ipcMain.handle("greeting:get", (e) => {
    if (e.sender !== win?.webContents || closing) return null;
    const offer = openingGreeting.offer();
    return offer ? { ...offer, voiceEnabled: cfg.tts.provider !== "none" } : null;
  });
  ipcMain.handle("greeting:accept", (e, token: unknown) =>
    !closing && e.sender === win?.webContents && openingGreeting.accept(token));
  ipcMain.on("greeting:cancel", (e, token: unknown) => {
    if (e.sender === win?.webContents && typeof token === "string") openingGreeting.cancel(token);
  });
  ipcMain.handle("pet:get", (e) => {
    if (win && e.sender === win.webContents) showInitialPet(win);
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
  ipcMain.handle("voice:transcribe", async (e, buf: unknown, sampleRate: unknown, options: unknown) => {
    if (e.sender !== win?.webContents) return { error: "无效的语音窗口" };
    if (!(buf instanceof ArrayBuffer) || !buf.byteLength || buf.byteLength % 4 !== 0 ||
        typeof sampleRate !== "number" || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000) {
      return { error: "录音数据格式不对" };
    }
    const samples = new Float32Array(buf);
    if (samples.length > sampleRate * 120) return { error: "录音太长了" };
    if (samples.some((sample) => !Number.isFinite(sample))) return { error: "录音包含无效采样值" };
    try {
      const detectWake = !!options && typeof options === "object" &&
        (options as { detectWake?: unknown }).detectWake === true &&
        listenMode() === "wake" && wakeWords().includes("塔菲");
      return await transcribeWithWake(
        { samples, sampleRate, wav: encodeWav(samples, sampleRate) }, stt, detectWake ? wakeDetector : undefined,
      );
    } catch (e) {
      console.warn("[stt]", e);
      return { error: errMsg(e) };
    }
  });

  // 记忆窗口（和桌宠窗口）读写塔菲的记忆
  const fromOurWindows = (e: IpcMainInvokeEvent) =>
    e.sender === win?.webContents || (memoryWin !== null && !memoryWin.isDestroyed() && e.sender === memoryWin.webContents);
  const memoryCall = (fn: (...args: unknown[]) => unknown) => (e: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!fromOurWindows(e)) return { ok: false, error: "不允许" };
    return fn(...args);
  };
  ipcMain.handle("memory:list", memoryCall(() => memorySnapshot()));
  ipcMain.handle("memory:add", memoryCall((kind, text) => memory.add(kind, text)));
  ipcMain.handle("memory:update", memoryCall((id, text) => memory.update(id, { text })));
  ipcMain.handle("memory:complete", memoryCall((id, done) => memory.complete(id, done !== false)));
  ipcMain.handle("memory:remove", memoryCall((id) => memory.remove(id)));
  ipcMain.handle("memory:clear", memoryCall(() => confirmClearMemory()));
  ipcMain.handle("memory:set-enabled", memoryCall((on) => setMemoryEnabled(on === true)));
  ipcMain.handle("memory:open-folder", memoryCall(() => shell.showItemInFolder(memory.file)));

  // 免按键说话时喊了她：藏起来的话先出来（不抢键盘焦点）
  ipcMain.on("pet:show", (e) => {
    if (!win || e.sender !== win.webContents || closing) return;
    revealPet(win);
  });

  ipcMain.handle("voice:wake-ack", (e) => {
    if (closing || !win || e.sender !== win.webContents || !win.isVisible() ||
        agent.busy || speech || preparingLocalTts || cfg.stt.provider === "none" ||
        listenMode() === "push" || cfg.tts.provider === "none") return false;
    return speak("本小姐在！");
  });

  // 右键点塔菲：弹出和托盘一样的菜单
  ipcMain.on("pet:menu", (e) => {
    if (!win || e.sender !== win.webContents) return;
    buildTrayMenu().popup({ window: win });
  });

  // 渲染进程把塔菲的头像画成几种尺寸的 PNG 发过来，换掉占位的托盘图标
  ipcMain.on("tray:icon", (e, images: unknown) => {
    if (!tray || !win || e.sender !== win.webContents) return;
    const icon = trayIconFromPngs(images);
    if (icon) tray.setImage(icon);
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

  ipcMain.on("agent:send", (_e, text: string) => {
    stopSpeech();
    const version = conversationVersion;
    void agent.send(text, {
      onState: (s) => { if (version === conversationVersion) send("agent:state", s); },
      onTextDelta: (d) => { if (version === conversationVersion) send("agent:delta", d); },
      onTool: (name, input) => { if (version === conversationVersion) send("agent:tool", describeTool(name, input)); },
      onSession: (id) => {
        if (version !== conversationVersion) return;
        if (cfg.sessionId !== id) {
          cfg.sessionId = id;
          saveConfig(cfg);
        }
      },
      onDone: (full) => {
        if (version !== conversationVersion) return;
        send("agent:done", full);
        void speak(full);
      },
      onError: (m) => {
        if (version !== conversationVersion) return;
        send("agent:error", m);
        void speak(m);
      },
      onAction: (name, input, decision, risk) => {
        actionLog.add({ tool: name, detail: describeTool(name, input), decision, reason: risk.high ? risk.reason : undefined });
      },
      askPermission: async (toolName, input, risk, signal) => {
        if (!win || version !== conversationVersion || signal.aborted) return false;
        win.show();
        if (risk.high) {
          // 高危操作：只能允许这一次，默认按钮是拒绝，也不提供“总是允许”
          const { response } = await dialog.showMessageBox(win, {
            type: "warning",
            buttons: ["拒绝", "允许这一次"],
            defaultId: 0,
            cancelId: 0,
            title: "塔菲想要执行高危操作",
            message: `塔菲想要${risk.reason ?? "执行高危操作"}，确定要让她做吗？`,
            detail: `${describeTool(toolName, input)}\n\n这类操作做错了很难挽回，所以即使开着信任模式也会先问你。做过的每一步都可以在右键菜单“查看操作日志”里回看。`,
          });
          return response === 1 && version === conversationVersion && !signal.aborted;
        }
        const { response } = await dialog.showMessageBox(win, {
          type: "question",
          buttons: ["允许", "拒绝", "总是允许（不再询问）"],
          defaultId: 1,
          cancelId: 1,
          title: "塔菲想要执行操作",
          message: "塔菲想要执行下面的操作，可以吗？",
          detail: `${describeTool(toolName, input)}\n\n选“总是允许”会打开信任模式（删文件、改系统设置这类高危操作仍会先问你），可以在右键菜单里关掉。`,
        });
        if (version !== conversationVersion || signal.aborted) return false;
        if (response === 2) setTrustMode(true);
        return response === 0 || response === 2;
      },
    });
  });
}

// 固定数据目录：打包成应用后名字是“塔菲”，不固定的话 Electron 会换到一个新的空目录，
// 原来的配置、语音设置和识别模型就都找不到了
app.setPath("userData", path.join(app.getPath("appData"), "agent-taffy"));

// 装好的应用只开一个：再双击图标时，把已经在桌面上的塔菲叫出来（开发时 npm start 不受影响）
const gotSingleInstanceLock = !app.isPackaged || app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.exit(0);
app.on("second-instance", () => {
  openPetInput(true);
  if (localTts && !closing) prepareTtsService();
});

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  cfg = loadConfig();
  localTts = new LocalTaffyServiceManager({
    baseDir: ROOT,
    localAppData: process.env.LOCALAPPDATA || path.resolve(app.getPath("appData"), "..", "Local"),
  });
  actionLog = new ActionLog(path.join(app.getPath("userData"), "actions.log"));
  const persona = fs.readFileSync(path.join(ROOT, "prompts", "taffy.md"), "utf8");
  memory = new MemoryStore(path.join(app.getPath("userData"), "memory.json"));
  memory.onChange(() => {
    refreshTrayMenu();
    if (memoryWin && !memoryWin.isDestroyed()) memoryWin.webContents.send("memory:changed");
  });
  agent = new TaffyAgent(cfg, persona, memory);
  const greetings = new GreetingStore(path.join(app.getPath("userData"), "greeting.json"));
  openingGreeting = new OpeningGreetingSession({
    next: () => greetings.next(),
    canOffer: () => !closing && !!win && !win.isDestroyed() && win.isVisible() && !agent.busy && !speech,
    speak: (text, token) => { void speak(text, false, token); },
    stopSpeech: () => stopSpeech(),
  });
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
  createTray();

  globalShortcut.register("Alt+T", () => openPetInput());

  // 之前下载过识别模型的话，后台提前加载，第一次说话更快
  setTimeout(() => stt.warmup?.().catch((e) => console.warn("[stt] 预加载失败", e)), 5000);
});

app.on("will-quit", () => {
  closing = true;
  voiceSetupVersion++;
  stopSpeech();
  tts?.dispose?.();
  localTts?.dispose();
  agent?.dispose();
  globalShortcut.unregisterAll();
});
app.on("window-all-closed", () => app.quit());
