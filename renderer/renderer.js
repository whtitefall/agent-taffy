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
let openingReady = false;
let unloading = false;
let openingVersion = 0;
let openingRequest = null;
let openingToken = null;
let openingStatusToken = null;
const OPENING_WARMUP = "正在等塔菲语音就绪…";

function openingIdle() {
  return !busy && !voiceInputActive() && !listener?.segment && !listener?.transcribing &&
    !generatingSpeech && !playingSpeech && !input.value.trim() && !quiet;
}

function releaseOpeningGreeting(token) {
  if (openingToken === token) openingToken = null;
  if (openingStatusToken === token) openingStatusToken = null;
}

function cancelOpeningGreeting(notify = true) {
  openingVersion++;
  openingRequest = null;
  const token = openingToken;
  openingToken = null;
  if (token === null) return;
  if (notify) api.cancelOpeningGreeting(token);
  if (currentAudio?.greetingToken === token) stopAudio();
  if (openingStatusToken === token) {
    openingStatusToken = null;
    generatingSpeech = false;
    voiceLine.textContent = "";
    voiceLine.classList.add("hidden");
    updateStopButton();
  }
}

async function requestOpeningGreeting() {
  if (unloading || !openingReady || openingRequest || openingToken !== null || !openingIdle()) return;
  const version = ++openingVersion;
  const voice = voiceVersion;
  const pending = Promise.resolve().then(() => api.getOpeningGreeting());
  openingRequest = pending;
  let token = null;
  try {
    const offer = await pending;
    if (!offer) return;
    if (version !== openingVersion || voice !== voiceVersion || !openingIdle()) {
      api.cancelOpeningGreeting(offer.token);
      return;
    }
    token = offer.token;
    setBubbleText(offer.text);
    setState("waving", { thenState: "idle" });
    readUntil = Date.now() + readingTime(offer.text);
    autoHide(readingTime(offer.text));
    if (offer.voiceEnabled) {
      openingToken = offer.token;
      openingStatusToken = offer.token;
      generatingSpeech = true;
      updateStopButton();
    }
    if (!await api.acceptOpeningGreeting(token) && openingToken === token) cancelOpeningGreeting(false);
  } catch (error) {
    if (token !== null && openingToken === token) cancelOpeningGreeting();
    console.warn("[greeting] 启动问候读取失败", error);
  } finally {
    if (openingRequest === pending) openingRequest = null;
  }
}
api.onOpeningGreetingRequested(() => void requestOpeningGreeting());
api.onOpeningGreetingCancelled(() => cancelOpeningGreeting(false));

function updateStopButton() {
  stopBtn.classList.toggle("hidden", !busy && !generatingSpeech && !playingSpeech && openingToken === null && !voiceInputActive());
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
  if (earState !== "off") drawEar();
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
  return busy || voiceInputActive() || generatingSpeech || playingSpeech || openingToken !== null || typing || bubble.matches(":hover");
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
  endFollowUp();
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
  endFollowUp(); // 免按键说话的“接着说”只跟着喊她开始的那一轮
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
input.addEventListener("input", () => cancelOpeningGreeting());
stopBtn.addEventListener("click", () => {
  endFollowUp();
  cancelVoiceInput();
  stopAudio();
  api.cancel();
});

function finishTurn() {
  busy = false;
  hearAfter = performance.now() + HANDS_FREE.echoGuardMs; // 她接着要开口了，免按键说话先别听
  updateStopButton();
  toolLine.classList.add("hidden");
  const wait = readingTime(bubbleText.textContent);
  readUntil = Date.now() + wait;
  autoHide(wait);
}

api.onState((s) => setState(s));
api.onDelta((d) => {
  cancelOpeningGreeting();
  bubbleText.textContent += d;
  bubbleText.scrollTop = bubbleText.scrollHeight;
  if (!quiet) showBubble();
});
api.onTool((desc) => {
  cancelOpeningGreeting();
  toolLine.textContent = "🔧 " + desc;
  toolLine.classList.remove("note");
  toolLine.classList.remove("hidden");
  if (!quiet) showBubble();
});
api.onDone((full) => {
  cancelOpeningGreeting();
  if (!bubbleText.textContent && full) setBubbleText(full, { show: !quiet });
  finishTurn();
  setState("jumping", { thenState: "idle" });
});
api.onError((msg) => {
  cancelOpeningGreeting();
  setBubbleText((bubbleText.textContent ? bubbleText.textContent + "\n" : "") + msg, { show: !quiet });
  finishTurn();
  setState("failed", { thenState: "idle" });
});
api.onBubble((t) => {
  quiet = false;
  endFollowUp();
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
    const token = currentAudio.greetingToken;
    currentAudio.pause();
    URL.revokeObjectURL(currentAudio.src);
    currentAudio = null;
    if (token !== undefined) releaseOpeningGreeting(token);
    // 自然结束、点停和切换回复都要留一点时间让扬声器回声消失。
    hearAfter = performance.now() + HANDS_FREE.echoGuardMs;
  }
  playingSpeech = false;
  updateStopButton();
}
api.onAudioStop((greetingToken) => {
  if (greetingToken) {
    if (greetingToken === openingToken) cancelOpeningGreeting(false);
    return;
  }
  stopAudio();
});
api.onAudioStatus((message, greetingToken) => {
  const greeting = greetingToken !== undefined && greetingToken !== null;
  if (greeting) {
    if (greetingToken !== openingToken) return;
    if (voiceInputActive() || quiet) return cancelOpeningGreeting();
    // A real utterance may have started while the local model was warming up.
    if (message === "正在生成语音…" && (listener?.segment || listener?.transcribing)) return cancelOpeningGreeting();
    openingStatusToken = greetingToken;
  } else if (message) {
    cancelOpeningGreeting();
  } else if (openingToken !== null) {
    // speak() starts with an unowned stop/null before this greeting's status.
    return;
  }
  if (voiceInputActive()) message = null;
  if (quiet && message) {
    // 主人关掉了气泡：这一轮不朗读，顺便取消还在生成的语音
    if (message === "正在生成语音…") api.stopSpeech();
    message = null;
  }
  generatingSpeech = message === "正在生成语音…";
  if (greeting && message && message !== OPENING_WARMUP && !generatingSpeech) releaseOpeningGreeting(greetingToken);
  updateStopButton();
  voiceLine.textContent = message || "";
  voiceLine.classList.toggle("hidden", !message);
  if (message) {
    showBubble();
    autoHide();
  }
});
api.onAudio(({ b64, mime, greetingToken }) => {
  const greeting = greetingToken !== undefined && greetingToken !== null;
  if (greeting && greetingToken !== openingToken) return;
  if (!greeting) cancelOpeningGreeting();
  // 正在录音或识别时不播放（会被录进去），主人关掉了气泡也不读
  if (voiceInputActive() || quiet) return;
  stopAudio();
  if (greeting) openingToken = greetingToken;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  currentAudio = new Audio(url);
  if (greeting) currentAudio.greetingToken = greetingToken;
  playingSpeech = true;
  updateStopButton();
  const audio = currentAudio;
  audio.addEventListener("ended", () => {
    if (currentAudio !== audio) return;
    stopAudio();
    // 读完再留几秒（长回复按阅读时间）就收起气泡
    if (!bubble.classList.contains("hidden")) autoHide(Math.max(AFTER_SPEECH_MS, readUntil - Date.now()));
  }, { once: true });
  const playbackFailed = (error) => {
    if (currentAudio !== audio) return;
    stopAudio();
    voiceLine.textContent = `语音播放失败：${error?.message || "音频无法播放"}`;
    voiceLine.classList.remove("hidden");
    showBubble();
    autoHide();
  };
  audio.addEventListener("error", playbackFailed, { once: true });
  audio.play().catch(playbackFailed);
});


// ---------- 语音输入 ----------
// 录 16kHz 单声道 PCM，说完停顿一会儿自动结束，交给主进程识别成文字
const heard = document.getElementById("heard");
const meter = document.getElementById("meter");
const meterFill = document.getElementById("meter-fill");
const micBtn = document.getElementById("mic");

let voiceCfg = {
  autoSend: true, silenceMs: 1200, maxSeconds: 30, hotkey: "Alt+V", enabled: true,
  listenMode: "push", wakeWords: ["塔菲"], followUpSeconds: 8,
};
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
  cancelOpeningGreeting();
  voiceVersion++;
  if (listener) dropHeard(listener);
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

function applyVoiceConfig(c, { deferHandsFree = false } = {}) {
  // 常开麦克风的识别和已截下的半句话也属于旧设置，不能带到新模式里。
  cancelVoiceInput();
  endFollowUp();
  voiceCfg = { ...voiceCfg, ...(c || {}) };
  micBtn.title = `语音输入 (${voiceCfg.hotkey})`;
  micBtn.classList.toggle("hidden", !voiceCfg.enabled);
  if (handsFreeWanted()) {
    if (!deferHandsFree) void startHandsFree();
  }
  else stopHandsFree();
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
  cancelOpeningGreeting();
  quiet = false;
  endFollowUp();
  if (listener) dropHeard(listener);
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
  unloading = true;
  cancelVoiceInput(false);
  stopHandsFree();
  stopAudio();
});

// ---------- 免按键说话 ----------
// 麦克风一直开着，在本地判断有人说话就截一段交给识别（默认的本地模型不联网，录音不出电脑）。
// wake 模式只有开头喊了唤醒词、或者喊她开始的对话刚结束几秒内，才把话发给她；always 模式说什么都发。
// 塔菲在想、在说话、主人在按键录音时暂停，免得把她自己的声音当成主人在说话。
const HANDS_FREE = { prerollChunks: 3, startChunks: 2, minSpeechMs: 300, maxSegmentMs: 15000, echoGuardMs: 600 };
let listener = null; // 常开的麦克风
let followUpUntil = 0; // 这之前接着说不用再喊名字
let hearAfter = 0; // 刚出过声（提示音、她刚说完），稍等一下再听
let handsFreeTurn = false; // 这一轮是喊她开始的：结束后开放“接着说”
let handsFreeErrorAt = 0;
let earState = "off"; // 画在塔菲身上的小耳朵：off / on（在听）/ hearing（正在听你说）

function handsFreeWanted() {
  return !!voiceCfg.enabled && (voiceCfg.listenMode === "wake" || voiceCfg.listenMode === "always");
}
function handsFreePaused() {
  return busy || voiceInputActive() || generatingSpeech || playingSpeech || performance.now() < hearAfter;
}

async function startHandsFree() {
  if (listener || !handsFreeWanted()) return;
  const l = {
    stream: null, ctx: null, src: null, node: null, mute: null, released: false, flushed: null, deadline: null,
    sampleRate: 16000, floor: 0, calibrated: false, voiced: 0, preroll: [], segment: null,
    transcribing: false, wasPaused: true,
  };
  listener = l;
  updateEar();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (listener !== l || l.released) {
      // 等授权的时候已经关掉了免按键说话：这个麦克风直接关上
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    l.stream = stream;
    const ctx = l.ctx = new AudioContext({ sampleRate: 16000 });
    if (ctx.state === "suspended") await ctx.resume();
    if (listener !== l) return releaseRecording(l);
    l.sampleRate = ctx.sampleRate;
    l.src = ctx.createMediaStreamSource(l.stream);
    l.mute = ctx.createGain();
    l.mute.gain.value = 0;
    l.mute.connect(ctx.destination);
    const onChunk = (samples) => {
      if (listener === l && !l.released) hearChunk(l, samples);
    };
    try {
      await ctx.audioWorklet.addModule("pcm-worklet.js");
      if (listener !== l) return releaseRecording(l);
      l.node = new AudioWorkletNode(ctx, "pcm-capture");
      l.node.port.onmessage = (event) => {
        if (event.data !== "flushed") onChunk(event.data);
      };
    } catch {
      if (listener !== l) return releaseRecording(l);
      l.node = ctx.createScriptProcessor(2048, 1, 1);
      l.node.onaudioprocess = (event) => onChunk(new Float32Array(event.inputBuffer.getChannelData(0)));
    }
    l.src.connect(l.node);
    l.node.connect(l.mute);
    // 麦克风被拔掉或被系统停掉：过一会儿重新打开
    l.stream.getTracks().forEach((track) => track.addEventListener?.("ended", () => restartHandsFree(l)));
  } catch (error) {
    releaseRecording(l);
    if (listener !== l) return;
    listener = null;
    updateEar();
    const name = error && error.name;
    if (name === "NotAllowedError" || name === "SecurityError") {
      showNote("免按键说话用不了：麦克风被拒绝了，在 Windows 设置 → 隐私和安全性 → 麦克风里打开“让桌面应用访问你的麦克风”");
    } else if (name === "NotFoundError") {
      showNote("免按键说话用不了：没找到麦克风");
    } else {
      showNote("免按键说话打不开麦克风：" + ((error && error.message) || error));
    }
  }
}

function stopHandsFree() {
  const l = listener;
  listener = null;
  endFollowUp();
  if (l) releaseRecording(l);
  updateEar();
}

function restartHandsFree(l) {
  if (listener !== l) return;
  stopHandsFree();
  setTimeout(() => void startHandsFree(), 2000);
}

/** 喊她开始的那一轮不再开放“接着说” */
function endFollowUp() {
  followUpUntil = 0;
  handsFreeTurn = false;
}

function dropHeard(l) {
  if (l.segment) {
    l.segment = null;
    updateEar();
  }
  l.voiced = 0;
  l.preroll = [];
}

function hearChunk(l, samples) {
  if (handsFreePaused()) {
    // 塔菲在想、在说话，或者主人在按键录音：这会儿的声音不听
    dropHeard(l);
    l.wasPaused = true;
    return;
  }
  if (l.wasPaused) {
    l.wasPaused = false;
    // 喊她开始的这一轮刚结束（想完、说完了）：接下来几秒接着说不用再喊名字。
    // 生成语音和开始播放之间可能空出一小会儿，所以每次恢复都重新计时，直到这几秒真的过去
    if (handsFreeTurn) followUpUntil = Date.now() + voiceCfg.followUpSeconds * 1000;
  } else if (handsFreeTurn && Date.now() >= followUpUntil) {
    handsFreeTurn = false;
  }
  if (l.transcribing) {
    // 上一句还在识别（通常不到半秒），先不截新的一段
    dropHeard(l);
    return;
  }
  const ms = (samples.length / l.sampleRate) * 1000;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  if (!l.calibrated) {
    // 刚打开时主人可能正在说话，背景噪声先往低里估，之后再慢慢跟上
    l.floor = Math.min(rms, voiceCfg.listenMode === "wake" ? 0.001 : 0.01);
    l.calibrated = true;
  }
  // Quiet close-mic calls can sit below 0.01 RMS. The acoustic model filters
  // wake candidates; always-listen mode keeps its higher noise threshold.
  const minimum = voiceCfg.listenMode === "wake" ? 0.004 : 0.015;
  const loud = rms > Math.min(0.08, Math.max(minimum, l.floor * 3.5));

  if (!l.segment) {
    if (!loud) l.floor = l.floor * 0.95 + rms * 0.05; // 背景噪声慢慢跟着环境变
    l.preroll.push(samples);
    if (l.preroll.length > HANDS_FREE.prerollChunks + HANDS_FREE.startChunks) l.preroll.shift();
    l.voiced = loud ? l.voiced + 1 : 0;
    if (l.voiced >= HANDS_FREE.startChunks) {
      // 有人开口了：连同前面一点点一起截下来，免得吞掉第一个字
      l.segment = {
        chunks: l.preroll, speechMs: l.voiced * ms, quietMs: 0, totalMs: l.preroll.length * ms,
        startedAt: Date.now() - l.voiced * ms,
      };
      l.preroll = [];
      updateEar();
    }
    return;
  }

  const seg = l.segment;
  seg.chunks.push(samples);
  seg.totalMs += ms;
  if (loud) {
    seg.speechMs += ms;
    seg.quietMs = 0;
  } else {
    seg.quietMs += ms;
  }
  if (seg.quietMs >= voiceCfg.silenceMs || seg.totalMs >= Math.min(voiceCfg.maxSeconds * 1000, HANDS_FREE.maxSegmentMs)) {
    l.segment = null;
    l.voiced = 0;
    updateEar();
    // 单独喊两个字可能只有 200ms；wake 模式交给声学唤醒模型进一步判断。
    const minSpeechMs = voiceCfg.listenMode === "wake" ? 200 : HANDS_FREE.minSpeechMs;
    if (seg.speechMs >= minSpeechMs) void transcribeHeard(l, seg);
  }
}

async function transcribeHeard(l, seg) {
  const total = seg.chunks.reduce((n, c) => n + c.length, 0);
  const samples = new Float32Array(total);
  let off = 0;
  for (const c of seg.chunks) {
    samples.set(c, off);
    off += c.length;
  }
  // 识别期间主人打了字、开了新对话、按键录音或点了 ×：这句作废
  const version = voiceVersion;
  l.transcribing = true;
  let res;
  try {
    res = await api.transcribe(samples.buffer, l.sampleRate,
      voiceCfg.listenMode === "wake" ? { detectWake: true } : undefined);
  } catch (e) {
    res = { error: (e && e.message) || String(e) };
  }
  l.transcribing = false;
  if (listener !== l || !handsFreeWanted() || version !== voiceVersion) return;
  if (res.error) {
    // 识别一直出错时别刷屏：一分钟提示一次
    if (Date.now() - handsFreeErrorAt > 60000) {
      handsFreeErrorAt = Date.now();
      showNote("免按键说话识别出错：" + res.error);
    }
    return;
  }
  handleHeard((res.text || "").trim(), seg.startedAt, res.wakeWord);
}

/** 识别出一句话后决定要不要发给塔菲；startedAt 是这句话开口的时间 */
function handleHeard(text, startedAt = Date.now(), wakeWord) {
  // 识别期间也可能开始试听语音，等结果回来时仍要遵守暂停和回声保护。
  if (handsFreePaused()) return;
  if (wakeWord) {
    // 主进程已从声音里确认唤醒词，text 只含名字后面的请求，不依赖 ASR 如何拼名字。
    if (meaningful(text)) handsFreeSend(`${wakeWord}，${text}`);
    else wakeOnly();
    return;
  }
  if (!text) return;
  const wake = matchWakeWord(text, voiceCfg.wakeWords);
  if (wake) {
    if (meaningful(wake.rest)) handsFreeSend(wake.text);
    else wakeOnly();
    return;
  }
  // 没喊名字：一直听的模式，或者在“接着说”的那几秒里开的口，照样发给她
  if ((voiceCfg.listenMode === "always" || startedAt < followUpUntil) && meaningful(text)) handsFreeSend(text);
}

function handsFreeSend(text) {
  api.showPet();
  chime();
  if (sendText(text, { voice: true })) handsFreeTurn = true;
}

/** 只喊了名字：应一声，接下来几秒直接说就行 */
function wakeOnly() {
  cancelOpeningGreeting();
  api.showPet();
  chime();
  quiet = false;
  followUpUntil = Date.now() + Math.max(5, voiceCfg.followUpSeconds) * 1000;
  handsFreeTurn = true; // Keep the follow-up window open after the acknowledgement finishes.
  setHeard("");
  setBubbleText("本小姐在！主人请说～");
  setState("waving", { thenState: "idle" });
  autoHide(Math.max(5, voiceCfg.followUpSeconds) * 1000);
  void api.acknowledgeWake().catch((error) => console.warn("[wake] 无法播放唤醒回应", error));
}

// “嗯”“啊”这类语气词不算一句话
const FILLER = /[嗯啊哦噢呃额唉哎诶欸嘿喂呀]/g;
const PUNCT = /[\s,.!?;:'"，。！？；：、…~～“”‘’（）()【】\[\]—-]/g;
function meaningful(text) {
  return (text || "").replace(PUNCT, "").replace(FILLER, "").length > 0;
}

// 唤醒词要在开头（前面可以带“嘿”“喂”“你好”之类的招呼）。
// 识别模型不一定写对她的名字，“塔菲”另外认几个同音写法；“他非常”“她飞”这类正常说话不算。
const TAFFY_TA = "塔踏塌獭榻沓挞遢蹋";
const TAFFY_TA_PRONOUN = "他她它";
const TAFFY_FEI = "菲非飞妃啡霏斐绯扉蜚";
const TAFFY_FEI_AFTER_PRONOUN = "菲妃啡霏斐绯扉蜚";
const GREETING = /^(嘿|喂|哎|诶|欸|嗨|哈喽|你好|hey|hi|hello|哦|噢|啊|呀|那个)*$/;

function wakeLength(core, at, word) {
  if (word === "塔菲") {
    const a = core[at], b = core[at + 1];
    if (a && b && (TAFFY_TA.includes(a) ? TAFFY_FEI.includes(b) : TAFFY_TA_PRONOUN.includes(a) && TAFFY_FEI_AFTER_PRONOUN.includes(b))) return 2;
    const latin = /^taff?(y|ie|i)/.exec(core.slice(at));
    return latin ? latin[0].length : 0;
  }
  return core.startsWith(word, at) ? word.length : 0;
}

/** 返回 { text: 换成标准写法的整句, rest: 名字后面的话 }，没喊名字返回 null */
function matchWakeWord(text, words) {
  const kept = [];
  for (let i = 0; i < text.length; i++) {
    if (!text[i].match(PUNCT)) kept.push(i);
  }
  const core = kept.map((i) => text[i]).join("").toLowerCase();
  const list = (words && words.length ? words : ["塔菲"]).map((w) => String(w).replace(PUNCT, "").toLowerCase()).filter(Boolean);
  for (let at = 0; at <= 6 && at < core.length; at++) {
    if (!GREETING.test(core.slice(0, at))) continue;
    for (const word of list) {
      let len = wakeLength(core, at, word);
      if (!len) continue;
      // 连喊两遍也行：“塔菲塔菲，……”
      const again = wakeLength(core, at + len, word);
      if (again) len += again;
      const end = kept[at + len - 1] + 1;
      const rest = text.slice(end).replace(/^[\s,.!?;:'"，。！？；：、…~～“”‘’]+/, "");
      const name = (words || []).find((w) => String(w).replace(PUNCT, "").toLowerCase() === word) || "塔菲";
      return { text: rest ? `${name}，${rest}` : name, rest };
    }
  }
  return null;
}

/** 听到了：叮咚一声，眼睛不看屏幕也知道她在听 */
function chime() {
  hearAfter = performance.now() + HANDS_FREE.echoGuardMs;
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.setValueAtTime(1320, t + 0.09);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => ctx.close();
    osc.start(t);
    osc.stop(t + 0.26);
  } catch {
    // 没有声卡也不影响
  }
}

function updateEar() {
  earState = !listener ? "off" : listener.segment ? "hearing" : "on";
}

function drawEar() {
  const r = Math.max(8, Math.round(canvas.width * 0.055));
  const x = canvas.width - r - 2;
  const y = r + 2;
  ctx.save();
  ctx.globalAlpha = earState === "hearing" ? 1 : 0.8;
  ctx.fillStyle = earState === "hearing" ? "#e86aa6" : "#fff8fb";
  ctx.strokeStyle = "#e86aa6";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.font = `${Math.round(r * 1.15)}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("👂", x, y + 1);
  ctx.restore();
}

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
  const initialOpening = openingVersion;
  const initialVoice = voiceVersion;
  const info = await api.getPet();
  const untouched = initialOpening === openingVersion && initialVoice === voiceVersion;
  anims = info.animations;
  // Decide the opening before the always-on mic can begin a background segment.
  // The greeting pauses capture during synthesis and playback, not model startup.
  applyVoiceConfig(info.voice, { deferHandsFree: true });
  const initializedOpening = openingVersion;
  const initializedVoice = voiceVersion;
  cell = info.cell;
  canvas.width = Math.round(cell.w * info.scale);
  canvas.height = Math.round(cell.h * info.scale);
  try {
    if (info.pet) {
      const img = new Image();
      img.src = info.pet.sheet;
      try { await img.decode(); }
      catch (error) {
        if (untouched && initializedOpening === openingVersion && initializedVoice === voiceVersion && openingIdle()) {
          showNote("宠物图片加载失败：" + ((error && error.message) || error));
        }
        return;
      }
      sheet = img;
      if (!unloading) scheduleFrame(0); // Draw the current state even when an opening was cancelled.
      void sendTrayIcon(img);
      openingReady = true;
      if (untouched && initializedOpening === openingVersion && initializedVoice === voiceVersion) {
        await requestOpeningGreeting();
      }
    } else {
      if (untouched && initializedOpening === openingVersion && initializedVoice === voiceVersion && openingIdle()) {
        setState("idle");
        setBubbleText("没找到宠物包呢……把 Codex 宠物包（pet.json + spritesheet.webp）放到 pets/ace-taffy 目录，或者在配置文件里设置 petDir：\n" + info.configPath);
      }
    }
  } finally {
    if (!unloading && handsFreeWanted()) void startHandsFree();
  }
})();
