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

// ---------- 气泡 ----------
let hideTimer = null;
function showBubble() {
  bubble.classList.remove("hidden");
  clearTimeout(hideTimer);
}
function autoHide(ms = 25000) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (busy || voiceInputActive() || generatingSpeech || playingSpeech || !inputRow.classList.contains("hidden") || bubble.matches(":hover")) return autoHide(5000);
    bubble.classList.add("hidden");
  }, ms);
}
function setBubbleText(t) {
  bubbleText.textContent = t;
  bubbleText.scrollTop = bubbleText.scrollHeight;
  showBubble();
}

function openInput() {
  showBubble();
  inputRow.classList.remove("hidden");
  api.setIgnoreMouse(false);
  ignoring = false;
  setTimeout(() => input.focus(), 0);
}
function closeInput() {
  inputRow.classList.add("hidden");
  if (!bubbleText.textContent && toolLine.classList.contains("hidden") && voiceLine.classList.contains("hidden")) bubble.classList.add("hidden");
  else autoHide();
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
  autoHide();
}

api.onState((s) => setState(s));
api.onDelta((d) => {
  bubbleText.textContent += d;
  bubbleText.scrollTop = bubbleText.scrollHeight;
  showBubble();
});
api.onTool((desc) => {
  toolLine.textContent = "🔧 " + desc;
  toolLine.classList.remove("note");
  toolLine.classList.remove("hidden");
  showBubble();
});
api.onDone((full) => {
  if (!bubbleText.textContent && full) setBubbleText(full);
  finishTurn();
  setState("jumping", { thenState: "idle" });
});
api.onError((msg) => {
  setBubbleText((bubbleText.textContent ? bubbleText.textContent + "\n" : "") + msg);
  finishTurn();
  setState("failed", { thenState: "idle" });
});
api.onBubble((t) => {
  cancelVoiceInput(false);
  stopAudio();
  generatingSpeech = false;
  voiceLine.textContent = "";
  voiceLine.classList.add("hidden");
  finishTurn();
  setHeard("");
  setBubbleText(t);
  autoHide();
});
api.onOpenInput(() => openInput());
// 手机遥控发来的话：桌面上的塔菲也跟着显示回复（不朗读）
api.onRemoteTurn((text) => {
  cancelVoiceInput(false);
  stopAudio();
  busy = true;
  updateStopButton();
  setBubbleText("");
  toolLine.classList.add("hidden");
  setHeard("📱 " + text);
});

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
  // 正在录音或识别时不播放（会被录进去），这句旧回复就不读了
  if (voiceInputActive()) return;
  stopAudio();
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  currentAudio = new Audio(url);
  playingSpeech = true;
  updateStopButton();
  const audio = currentAudio;
  audio.addEventListener("ended", () => {
    if (currentAudio === audio) stopAudio();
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
    setState("waving", { thenState: "idle" });
    setBubbleText("哼哼，王牌塔菲驾到！点我就可以和本小姐说话哦～");
    autoHide(8000);
  } else {
    setState("idle");
    setBubbleText("没找到宠物包呢……把 Codex 宠物包（pet.json + spritesheet.webp）放到 pets/ace-taffy 目录，或者在配置文件里设置 petDir：\n" + info.configPath);
  }
})();
