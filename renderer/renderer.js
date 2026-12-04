// 渲染进程：播放 Codex 宠物图集动画、聊天气泡、拖动和语音播放
const api = window.taffy;

const canvas = document.getElementById("pet");
const ctx = canvas.getContext("2d");
const bubble = document.getElementById("bubble");
const bubbleText = document.getElementById("bubble-text");
const toolLine = document.getElementById("tool-line");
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
    if (busy || !inputRow.classList.contains("hidden") || bubble.matches(":hover")) return autoHide(5000);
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
  if (!bubbleText.textContent && toolLine.classList.contains("hidden")) bubble.classList.add("hidden");
  else autoHide();
}
function toggleInput() {
  inputRow.classList.contains("hidden") ? openInput() : closeInput();
}

inputRow.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  if (text === "/new" || text === "/新对话") {
    api.newConversation();
    return;
  }
  busy = true;
  stopBtn.classList.remove("hidden");
  setBubbleText("");
  toolLine.classList.add("hidden");
  api.send(text);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeInput();
});
stopBtn.addEventListener("click", () => api.cancel());

function finishTurn() {
  busy = false;
  stopBtn.classList.add("hidden");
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
  setBubbleText(t);
  autoHide();
});
api.onOpenInput(() => openInput());

// 小字提示（语音出错、设置重新加载等），不覆盖气泡里的回复
let noteTimer = null;
api.onNote((t) => {
  toolLine.textContent = "⚠ " + t;
  toolLine.classList.add("note");
  toolLine.classList.remove("hidden");
  showBubble();
  autoHide();
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    if (!busy) toolLine.classList.add("hidden");
  }, 10000);
});

// ---------- 语音 ----------
let currentAudio = null;
api.onAudio(({ b64, mime }) => {
  if (currentAudio) {
    currentAudio.pause();
    URL.revokeObjectURL(currentAudio.src);
  }
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  currentAudio = new Audio(url);
  currentAudio.play().catch(() => {});
});

// ---------- 启动 ----------
(async () => {
  const info = await api.getPet();
  anims = info.animations;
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
