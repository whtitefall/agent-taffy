// 渲染进程：播放 Codex 宠物图集动画、聊天气泡、拖动和语音播放
const api = window.taffy;

const canvas = document.getElementById("pet");
const ctx = canvas.getContext("2d");
const bubble = document.getElementById("bubble");
const bubbleText = document.getElementById("bubble-text");
const toolLine = document.getElementById("tool-line");
const voiceLine = document.getElementById("voice-line");
const inputRow = document.getElementById("input-row");
const input = document.getElementById("input");
const stopBtn = document.getElementById("stop");
const closeBtn = document.getElementById("bubble-close");

let anims = {};
let cell = { w: 192, h: 208 };
let sheet = null;

// ---------- 动画 ----------
const LOOPING = new Set(["idle", "waiting", "running", "review", "running-left", "running-right"]);
let state = "idle";
let frame = 0;
let frameTimer = null;
let afterOnce = "idle"; // 一次性动作（跳、挥手、失败）播完后回到的状态
let busy = false;
let generatingSpeech = false;
let playingSpeech = false;

function updateStopButton() {
  stopBtn.classList.toggle("hidden", !busy && !generatingSpeech && !playingSpeech && !voiceInputActive());
}

function setState(next, { thenState } = {}) {
  if (!anims[next]) next = "idle";
  if (next === state && LOOPING.has(next)) return;
  state = next;
  frame = 0;
  afterOnce = thenState || (busy ? "waiting" : "idle");
  scheduleFrame(0);
}

function scheduleFrame(delay) {
  clearTimeout(frameTimer);
  frameTimer = setTimeout(tick, delay);
}

function tick() {
  const a = anims[state];
  draw(a.row, frame);
  const dur = a.durations[frame] || 150;
  frame++;
  if (frame >= a.durations.length) {
    frame = 0;
    if (!LOOPING.has(state)) {
      // 一次性动作播完
      state = afterOnce;
    }
  }
  scheduleFrame(dur);
}

function draw(row, col) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (sheet) {
    ctx.drawImage(sheet, col * cell.w, row * cell.h, cell.w, cell.h, 0, 0, canvas.width, canvas.height);
  } else {
    // 没找到宠物包时的占位
    ctx.fillStyle = "#f3a6c8";
    ctx.beginPath();
    ctx.arc(canvas.width / 2, canvas.height / 2, canvas.width / 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = "bold 14px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("塔菲", canvas.width / 2, canvas.height / 2 + 5);
  }
}

// 空闲时偶尔做个小动作
setInterval(() => {
  if (!busy && state === "idle" && !dragging && Math.random() < 0.25) {
    setState(Math.random() < 0.5 ? "waving" : "jumping");
  }
}, 15000);

// ---------- 点击穿透 ----------
let ignoring = true;
document.addEventListener("mousemove", (e) => {
  if (dragging) return;
  const over = !!e.target.closest?.(".interactive") && !isTransparentPixel(e);
  if (over === ignoring) {
    ignoring = !over;
    api.setIgnoreMouse(ignoring);
  }
});

function isTransparentPixel(e) {
  if (e.target !== canvas || !sheet) return false;
  const r = canvas.getBoundingClientRect();
  const x = Math.floor(e.clientX - r.left);
  const y = Math.floor(e.clientY - r.top);
  try {
    return ctx.getImageData(x, y, 1, 1).data[3] < 20;
  } catch {
    return false;
  }
}

// ---------- 拖动 / 点击 ----------
let dragging = false;
let down = null;
canvas.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  down = { x: e.screenX, y: e.screenY, lastX: e.screenX };
  api.dragStart(e.screenX, e.screenY);
});
window.addEventListener("mousemove", (e) => {
  if (!down) return;
  const dx = e.screenX - down.x;
  const dy = e.screenY - down.y;
  if (!dragging && Math.hypot(dx, dy) > 4) {
    dragging = true;
    canvas.classList.add("dragging");
  }
  if (dragging) {
    api.dragMove(e.screenX, e.screenY);
    const step = e.screenX - down.lastX;
    if (Math.abs(step) > 1) setState(step > 0 ? "running-right" : "running-left");
    down.lastX = e.screenX;
  }
});
window.addEventListener("mouseup", () => {
  if (!down) return;
  api.dragEnd();
  if (dragging) {
    dragging = false;
    canvas.classList.remove("dragging");
    setState(busy ? "waiting" : "idle");
  } else {
    toggleInput();
  }
  down = null;
});
canvas.addEventListener("dblclick", () => setState("waving"));
// 右键点塔菲：弹出菜单（隐藏、退出等，和托盘图标的菜单一样）
canvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  api.showMenu();
});

// ---------- 气泡 ----------
// 说完几秒后自动收起；鼠标停在气泡上、正在输入、塔菲还在忙或还在说话时先不收。右上角 × 随时关掉。
let hideTimer = null;
let readUntil = 0; // 按回复长度估计的阅读时间，朗读完也至少留到这时
let inputOpenedAt = 0; // 刚点开输入框时多给一会儿开口的时间
let quiet = false; // 点了 ×：这一轮剩下的回复不再弹出来，也不朗读；下次和她说话时恢复
const AFTER_SPEECH_MS = 4000;
const INPUT_GRACE_MS = 20000;

function showBubble() {
  bubble.classList.remove("hidden");
  clearTimeout(hideTimer);
}
function hideBubble() {
  clearTimeout(hideTimer);
  bubble.classList.add("hidden");
  inputRow.classList.add("hidden");
  input.blur?.();
}
function bubbleInUse() {
  const typing = !inputRow.classList.contains("hidden") &&
    (input.value.trim() !== "" || Date.now() - inputOpenedAt < INPUT_GRACE_MS);
  return busy || voiceInputActive() || generatingSpeech || playingSpeech || typing || bubble.matches(":hover");
}
function autoHide(ms = 8000) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (bubble.classList.contains("hidden")) return;
    if (bubbleInUse()) return autoHide(1500);
    hideBubble();
  }, ms);
}
/** 按字数估计读完要多久：最少 6 秒，最多 15 秒 */
function readingTime(text) {
  return Math.min(15000, Math.max(6000, 3000 + (text || "").length * 80));
}
function setBubbleText(t, { show = true } = {}) {
  bubbleText.textContent = t;
  bubbleText.scrollTop = bubbleText.scrollHeight;
  if (show) showBubble();
}
bubble.addEventListener("mouseleave", () => {
  if (!bubble.classList.contains("hidden") && !bubbleInUse()) autoHide(3000);
});
closeBtn.addEventListener("click", () => {
  quiet = true;
  cancelVoiceInput(false);
  stopAudio();
  api.stopSpeech();
  generatingSpeech = false;
  voiceLine.classList.add("hidden");
  hideBubble();
});

function openInput() {
  quiet = false;
  inputOpenedAt = Date.now();
  showBubble();
  autoHide(INPUT_GRACE_MS);
  inputRow.classList.remove("hidden");
  api.setIgnoreMouse(false);
  ignoring = false;
  setTimeout(() => input.focus(), 0);
}
function closeInput() {
  inputRow.classList.add("hidden");
  if (!bubbleText.textContent && toolLine.classList.contains("hidden") && voiceLine.classList.contains("hidden")) hideBubble();
  else autoHide(4000);
}
function toggleInput() {
  inputRow.classList.contains("hidden") ? openInput() : closeInput();
}

/** 打字和语音都走这里发给塔菲 */
function sendText(text, { voice = false } = {}) {
  if (!text || busy) return false;
  cancelVoiceInput(false);
  stopAudio();
  if (text === "/new" || text === "/新对话") {
    api.newConversation();
    return true;
  }
  busy = true;
  quiet = false;
  inputOpenedAt = 0;
  updateStopButton();
  setBubbleText("");
  toolLine.classList.add("hidden");
  setHeard(voice ? "🎤 " + text : "");
  api.send(text);
  return true;
}

inputRow.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (text && sendText(text)) input.value = "";
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeInput();
});
stopBtn.addEventListener("click", () => {
  cancelVoiceInput();
  stopAudio();
  api.cancel();
});

function finishTurn() {
  busy = false;
  updateStopButton();
  toolLine.classList.add("hidden");
  const wait = readingTime(bubbleText.textContent);
  readUntil = Date.now() + wait;
  autoHide(wait);
}

api.onState((s) => setState(s));
api.onDelta((d) => {
  bubbleText.textContent += d;
  bubbleText.scrollTop = bubbleText.scrollHeight;
  if (!quiet) showBubble();
});
api.onTool((desc) => {
  toolLine.textContent = "🔧 " + desc;
  toolLine.classList.remove("note");
  toolLine.classList.remove("hidden");
  if (!quiet) showBubble();
});
api.onDone((full) => {
  if (!bubbleText.textContent && full) setBubbleText(full, { show: !quiet });
  finishTurn();
  setState("jumping", { thenState: "idle" });
});
api.onError((msg) => {
  setBubbleText((bubbleText.textContent ? bubbleText.textContent + "\n" : "") + msg, { show: !quiet });
  finishTurn();
  setState("failed", { thenState: "idle" });
});
api.onBubble((t) => {
  quiet = false;
  cancelVoiceInput(false);
  stopAudio();
  generatingSpeech = false;
  voiceLine.textContent = "";
  voiceLine.classList.add("hidden");
  finishTurn();
  setHeard("");
  setBubbleText(t);
  readUntil = Date.now() + readingTime(t);
  autoHide(readingTime(t));
});
api.onOpenInput(() => openInput());

// 小字提示（语音出错、设置重新加载等），不覆盖气泡里的回复
let noteTimer = null;
api.onNote((t) => showNote(t));
function showNote(t) {
  toolLine.textContent = "⚠ " + t;
  toolLine.classList.add("note");
  toolLine.classList.remove("hidden");
  showBubble();
  autoHide();
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    if (!busy) toolLine.classList.add("hidden");
  }, 10000);
}

// ---------- 语音 ----------
let currentAudio = null;
function stopAudio() {
  if (currentAudio) {
    currentAudio.pause();
    URL.revokeObjectURL(currentAudio.src);
    currentAudio = null;
  }
  playingSpeech = false;
  updateStopButton();
}
api.onAudioStop(stopAudio);
api.onAudioStatus((message) => {
  if (voiceInputActive()) message = null;
  if (quiet && message) {
    // 主人关掉了气泡：这一轮不朗读，顺便取消还在生成的语音
    if (message === "正在生成语音…") api.stopSpeech();
    message = null;
  }
  generatingSpeech = message === "正在生成语音…";
  updateStopButton();
  voiceLine.textContent = message || "";
  voiceLine.classList.toggle("hidden", !message);
  if (message) {
    showBubble();
    autoHide();
  }
});
api.onAudio(({ b64, mime }) => {
  // 正在录音或识别时不播放（会被录进去），主人关掉了气泡也不读
  if (voiceInputActive() || quiet) return;
  stopAudio();
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  currentAudio = new Audio(url);
  playingSpeech = true;
  updateStopButton();
  const audio = currentAudio;
  audio.addEventListener("ended", () => {
    if (currentAudio !== audio) return;
    stopAudio();
    // 读完再留几秒（长回复按阅读时间）就收起气泡
    if (!bubble.classList.contains("hidden")) autoHide(Math.max(AFTER_SPEECH_MS, readUntil - Date.now()));
  }, { once: true });
  audio.play().catch((error) => {
    if (currentAudio !== audio) return;
    stopAudio();
    voiceLine.textContent = `语音播放失败：${error.message}`;
    voiceLine.classList.remove("hidden");
    showBubble();
    autoHide();
  });
});


// ---------- 语音输入 ----------
// 录 16kHz 单声道 PCM，说完停顿一会儿自动结束，交给主进程识别成文字
const heard = document.getElementById("heard");
const meter = document.getElementById("meter");
const meterFill = document.getElementById("meter-fill");
const micBtn = document.getElementById("mic");

let voiceCfg = { autoSend: true, silenceMs: 1200, maxSeconds: 30, hotkey: "Alt+V", enabled: true };
let rec = null; // 正在进行的录音
let transcribing = false;
let startingListening = false;
let voiceVersion = 0; // 取消、新对话或改用打字后，丢弃旧的异步结果

function voiceInputActive() {
  return startingListening || !!rec || transcribing;
}

function releaseRecording(r) {
  if (!r || r.released) return;
  r.released = true;
  clearTimeout(r.deadline);
  r.flushed?.();
  r.stream?.getTracks().forEach((track) => track.stop());
  for (const node of [r.src, r.node, r.mute]) {
    try { node?.disconnect(); } catch {}
  }
  if (r.node?.port) r.node.port.onmessage = null;
  if (r.node) r.node.onaudioprocess = null;
  r.ctx?.close().catch(() => {});
}

function cancelVoiceInput(resetState = true) {
  voiceVersion++;
  startingListening = false;
  transcribing = false;
  const previous = rec;
  rec = null;
  releaseRecording(previous);
  micBtn.classList.remove("recording");
  meter.classList.add("hidden");
  setHeard("");
  updateStopButton();
  if (resetState && !busy) setState("idle");
}

function setHeard(text) {
  heard.textContent = text || "";
  heard.classList.toggle("hidden", !text);
}

function applyVoiceConfig(c) {
  if (voiceInputActive()) cancelVoiceInput();
  voiceCfg = { ...voiceCfg, ...(c || {}) };
  micBtn.title = `语音输入 (${voiceCfg.hotkey})`;
  micBtn.classList.toggle("hidden", !voiceCfg.enabled);
}

function toggleListening() {
  if (startingListening || transcribing) cancelVoiceInput();
  else if (rec) void stopListening(true);
  else void startListening();
}

async function startListening() {
  if (voiceInputActive()) return;
  if (!voiceCfg.enabled) return showNote("语音输入已关闭（配置里 stt.provider 为 none）");
  if (busy) return showNote("塔菲还在忙上一件事，等她说完再叫她吧");
  quiet = false;
  const version = ++voiceVersion;
  startingListening = true;
  stopAudio(); // 别把塔菲自己的声音录进去
  api.stopSpeech(); // 同时取消主进程里还在等待模型生成的旧语音
  generatingSpeech = false;
  voiceLine.textContent = "";
  voiceLine.classList.add("hidden");
  setHeard("🎤 正在打开麦克风…");
  micBtn.classList.add("recording");
  showBubble();
  updateStopButton();

  let r = null;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (version !== voiceVersion) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    r = {
      version, stream, ctx: null, src: null, mute: null, node: null,
      chunks: [], sampleRate: 16000, startedAt: performance.now(),
      floor: [], voiced: 0, speech: false, lastVoice: 0,
      stopping: false, released: false, flushed: null, deadline: null,
    };
    rec = r;
    const ctx = r.ctx = new AudioContext({ sampleRate: 16000 });
    if (ctx.state === "suspended") await ctx.resume();
    if (version !== voiceVersion) return;
    r.sampleRate = ctx.sampleRate;
    r.src = ctx.createMediaStreamSource(stream);
    r.mute = ctx.createGain();
    r.mute.gain.value = 0;
    r.mute.connect(ctx.destination);
    const onChunk = (chunk) => {
      if (r.released || version !== voiceVersion) return;
      r.chunks.push(chunk);
      if (!r.stopping) vad(r, chunk);
    };
    try {
      await ctx.audioWorklet.addModule("pcm-worklet.js");
      if (version !== voiceVersion) return;
      r.node = new AudioWorkletNode(ctx, "pcm-capture");
      r.node.port.onmessage = (event) => {
        if (event.data === "flushed") r.flushed?.();
        else onChunk(event.data);
      };
    } catch {
      if (version !== voiceVersion) return;
      // 个别环境不支持 AudioWorklet，退回老接口
      r.node = ctx.createScriptProcessor(2048, 1, 1);
      r.node.onaudioprocess = (event) => onChunk(new Float32Array(event.inputBuffer.getChannelData(0)));
    }
    r.src.connect(r.node);
    r.node.connect(r.mute);
    startingListening = false;
    r.startedAt = performance.now();
    // 设备停止送样本时也能按最长录音时间释放麦克风。
    r.deadline = setTimeout(() => {
      if (rec === r) void stopListening(true);
    }, voiceCfg.maxSeconds * 1000);
    meterFill.style.width = "0%";
    meter.classList.remove("hidden");
    setHeard(`🎤 在听…说完停一下就好（再按 ${voiceCfg.hotkey} 结束）`);
    setState("waiting");
    updateStopButton();
  } catch (error) {
    releaseRecording(r);
    if (version !== voiceVersion) return;
    cancelVoiceInput();
    const name = error && error.name;
    if (name === "NotFoundError") return showNote("没找到麦克风，插上再试试");
    if (name === "NotAllowedError" || name === "SecurityError") {
      return showNote("麦克风被拒绝了：在 Windows 设置 → 隐私和安全性 → 麦克风里，打开“让桌面应用访问你的麦克风”");
    }
    showNote("打不开麦克风：" + ((error && error.message) || error));
  }
}

function vad(r, c) {
  let sum = 0;
  for (let i = 0; i < c.length; i++) sum += c[i] * c[i];
  const rms = Math.sqrt(sum / c.length);
  const t = performance.now() - r.startedAt;
  if (t < 400) r.floor.push(rms);
  const floor = r.floor.length ? Math.min(...r.floor) : 0;
  const threshold = Math.min(0.05, Math.max(0.012, floor * 3));
  meterFill.style.width = Math.min(100, Math.round((rms / 0.12) * 100)) + "%";

  if (rms > threshold) {
    r.voiced++;
    if (r.voiced >= 2) r.speech = true;
    r.lastVoice = t;
  } else {
    r.voiced = 0;
  }

  if (r.speech && t - r.lastVoice > voiceCfg.silenceMs) stopListening(true);
  else if (!r.speech && t > 8000) stopListening(false, "没听到声音，再试一次吧");
  else if (t > voiceCfg.maxSeconds * 1000) stopListening(true);
}

async function stopListening(transcribe = true, message) {
  const r = rec;
  if (!r || r.stopping) return;
  r.stopping = true;
  clearTimeout(r.deadline);
  if (transcribe && r.node?.port) {
    await new Promise((ok) => {
      const timeout = setTimeout(finish, 300);
      function finish() {
        clearTimeout(timeout);
        r.flushed = null;
        ok();
      }
      r.flushed = finish;
      try { r.node.port.postMessage("flush"); } catch { finish(); }
    });
  }
  releaseRecording(r);
  if (r.version !== voiceVersion) return;
  if (rec === r) rec = null;
  micBtn.classList.remove("recording");
  meter.classList.add("hidden");

  const done = (note, state = "idle") => {
    setHeard("");
    if (note) showNote(note);
    setState(state, { thenState: "idle" });
    updateStopButton();
  };
  if (!transcribe) return done(message);

  const total = r.chunks.reduce((n, c) => n + c.length, 0);
  if (total < r.sampleRate * 0.3) return done("太短了，没听清");
  const samples = new Float32Array(total);
  let off = 0;
  for (const c of r.chunks) {
    samples.set(c, off);
    off += c.length;
  }

  transcribing = true;
  updateStopButton();
  setHeard("🎤 识别中…");
  let res;
  try {
    res = await api.transcribe(samples.buffer, r.sampleRate);
  } catch (e) {
    res = { error: (e && e.message) || String(e) };
  }
  if (r.version !== voiceVersion) return;
  transcribing = false;
  updateStopButton();

  if (res.error) return done("语音识别出错：" + res.error, "failed");
  const text = (res.text || "").trim();
  if (!text) return done("没听清，再说一次吧");
  if (voiceCfg.autoSend && sendText(text, { voice: true })) return;
  // 不自动发送：填进输入框，改完按回车
  setHeard("");
  setState("idle");
  openInput();
  input.value = text;
}

micBtn.addEventListener("click", () => toggleListening());
api.onVoiceToggle(() => {
  showBubble();
  toggleListening();
});
api.onVoiceConfig((c) => applyVoiceConfig(c));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && voiceInputActive()) cancelVoiceInput();
});
window.addEventListener("beforeunload", () => {
  cancelVoiceInput(false);
  stopAudio();
});

// ---------- 托盘图标 ----------
// 主进程的 nativeImage 读不了 webp，这里用画布截出待机第一帧的上半身（头最好认），
// 缩成托盘需要的几种尺寸（16 像素对应 100% 缩放）的 PNG 交给主进程。
async function sendTrayIcon(img) {
  try {
    const frame = document.createElement("canvas");
    frame.width = cell.w;
    frame.height = cell.h;
    const fctx = frame.getContext("2d", { willReadFrequently: true });
    fctx.drawImage(img, 0, 0, cell.w, cell.h, 0, 0, cell.w, cell.h);
    const box = opaqueBox(fctx.getImageData(0, 0, cell.w, cell.h));
    if (!box) return;
    const side = Math.min(box.w, box.h);
    const crop = { x: box.x + (box.w - side) / 2, y: box.y, side };
    const images = [];
    for (const size of [16, 20, 24, 32, 48]) {
      const icon = scaledSquare(frame, crop, size);
      const blob = await new Promise((done) => icon.toBlob(done, "image/png"));
      if (blob) images.push({ size, png: await blob.arrayBuffer() });
    }
    if (images.length) api.setTrayIcon(images);
  } catch (error) {
    console.warn("[tray] 生成托盘图标失败", error);
  }
}

/** 不透明像素的外框 */
function opaqueBox({ data, width, height }) {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** 把正方形区域缩到 size 像素：每次缩一半，小图也不糊 */
function scaledSquare(source, crop, size) {
  let src = source;
  let { x, y, side } = crop;
  while (side / 2 >= size * 2) {
    const half = Math.round(side / 2);
    const step = document.createElement("canvas");
    step.width = half;
    step.height = half;
    const g = step.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(src, x, y, side, side, 0, 0, half, half);
    src = step;
    x = 0;
    y = 0;
    side = half;
  }
  const out = document.createElement("canvas");
  out.width = size;
  out.height = size;
  const g = out.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(src, x, y, side, side, 0, 0, size, size);
  return out;
}

// ---------- 启动 ----------
(async () => {
  const info = await api.getPet();
  anims = info.animations;
  applyVoiceConfig(info.voice);
  cell = info.cell;
  canvas.width = Math.round(cell.w * info.scale);
  canvas.height = Math.round(cell.h * info.scale);
  if (info.pet) {
    const img = new Image();
    img.src = info.pet.sheet;
    await img.decode();
    sheet = img;
    void sendTrayIcon(img);
    setState("waving", { thenState: "idle" });
    setBubbleText("哼哼，王牌塔菲驾到！点我就可以和本小姐说话哦～");
    autoHide(8000);
  } else {
    setState("idle");
    setBubbleText("没找到宠物包呢……把 Codex 宠物包（pet.json + spritesheet.webp）放到 pets/ace-taffy 目录，或者在配置文件里设置 petDir：\n" + info.configPath);
  }
})();
