// 塔菲手机遥控（网页版）。和电脑端 src/remote/server.ts 的接口对接。
"use strict";

const $ = (id) => document.getElementById(id);
const log = $("log"), input = $("input"), sendBtn = $("sendBtn"), stopBtn = $("stopBtn");
const statusEl = $("status"), toolEl = $("tool"), voiceBtn = $("voiceBtn");

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* 无痕模式 */ } },
};

// 扫码打开的链接是 http://电脑IP:端口/#token=xxx，记下配对码后把它从地址栏去掉
(function takeToken() {
  const m = location.hash.match(/token=([^&]+)/);
  if (m) {
    store.set("taffy.token", decodeURIComponent(m[1]));
    history.replaceState(null, "", location.pathname);
  }
})();

let token = store.get("taffy.token") || "";
let busy = false;
let speakReplies = store.get("taffy.speak") !== "0";
let ttsAvailable = false;

function auth(extra = {}) {
  return { ...extra, Authorization: "Bearer " + token };
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: auth(body === undefined ? {} : { "content-type": "application/json" }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    askPairing();
    throw new Error("配对码不对");
  }
  return res;
}

async function errorText(res) {
  try { return (await res.json()).error || `HTTP ${res.status}`; } catch { return `HTTP ${res.status}`; }
}

function setStatus(text, ok) {
  statusEl.textContent = text;
  statusEl.className = "status " + (ok === true ? "ok" : ok === false ? "bad" : "");
}

// ---------------- 聊天记录 ----------------

function addMsg(cls, text = "") {
  const el = document.createElement("div");
  el.className = "msg " + cls;
  el.textContent = text;
  log.appendChild(el);
  scrollDown();
  return el;
}
function scrollDown() {
  log.scrollTop = log.scrollHeight;
}

function setBusy(b) {
  busy = b;
  sendBtn.hidden = b;
  stopBtn.hidden = !b;
  if (!b) toolEl.hidden = true;
}

// ---------------- 宠物动画 ----------------

const pet = { img: null, info: null, state: "idle", frame: 0, timer: null, then: null };
const canvas = $("pet"), ctx = canvas.getContext("2d");

async function loadPet(info) {
  if (!info.pet) return;
  try {
    const res = await api("/api/pet/sheet");
    if (!res.ok) return;
    const url = URL.createObjectURL(await res.blob());
    const img = new Image();
    img.src = url;
    await img.decode();
    pet.img = img;
    pet.info = info.pet;
    canvas.width = info.pet.cell.w;
    canvas.height = info.pet.cell.h;
    canvas.hidden = false;
    setPetState("waving", "idle");
  } catch {
    /* 没有素材就不显示 */
  }
}

function setPetState(state, then = null) {
  if (!pet.img || !pet.info.animations[state]) return;
  pet.state = state;
  pet.frame = 0;
  pet.then = then;
  clearTimeout(pet.timer);
  tick();
}

function tick() {
  const anim = pet.info.animations[pet.state];
  const { w, h } = pet.info.cell;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(pet.img, pet.frame * w, anim.row * h, w, h, 0, 0, w, h);
  pet.timer = setTimeout(() => {
    pet.frame++;
    if (pet.frame >= anim.durations.length) {
      pet.frame = 0;
      if (pet.then) return setPetState(pet.then);
    }
    tick();
  }, anim.durations[pet.frame]);
}

// ---------------- 朗读 ----------------

const audio = new Audio();
audio.playsInline = true;
// iOS 要求第一次播放发生在点击里：发送时先播一小段静音“解锁”
const SILENT = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
function unlockAudio() {
  if (audio.dataset.unlocked) return;
  audio.src = SILENT;
  audio.play().then(() => (audio.dataset.unlocked = "1")).catch(() => {});
}

function updateVoiceBtn() {
  voiceBtn.hidden = !ttsAvailable;
  voiceBtn.textContent = speakReplies ? "🔊" : "🔈";
  voiceBtn.title = speakReplies ? "朗读回复：开" : "朗读回复：关";
}
voiceBtn.addEventListener("click", () => {
  speakReplies = !speakReplies;
  store.set("taffy.speak", speakReplies ? "1" : "0");
  if (!speakReplies) audio.pause();
  else unlockAudio();
  updateVoiceBtn();
});

async function speak(text) {
  if (!speakReplies || !ttsAvailable || !text) return;
  try {
    const res = await api("/api/tts", { text });
    if (res.status !== 200) return;
    const url = URL.createObjectURL(await res.blob());
    audio.src = url;
    audio.onended = () => URL.revokeObjectURL(url);
    await audio.play();
  } catch (e) {
    console.warn("朗读失败", e);
  }
}

// ---------------- 权限确认 ----------------

const permDlg = $("permDlg");
let permTimer = null;
function askPermission(ev) {
  $("permDetail").textContent = ev.detail || ev.tool;
  let left = 120;
  $("permCountdown").textContent = `${left} 秒内不回答就当作拒绝`;
  clearInterval(permTimer);
  permTimer = setInterval(() => {
    left--;
    $("permCountdown").textContent = `${left} 秒内不回答就当作拒绝`;
    if (left <= 0) permDlg.close("deny");
  }, 1000);
  permDlg.returnValue = "";
  permDlg.onclose = () => {
    clearInterval(permTimer);
    api("/api/permission", { id: ev.id, allow: permDlg.returnValue === "allow" }).catch(() => {});
  };
  permDlg.showModal();
}

// ---------------- 发送 ----------------

async function sendText(text) {
  if (!text || busy) return;
  if (speakReplies) unlockAudio();
  audio.pause();
  addMsg("me", text);
  const reply = addMsg("her typing");
  setBusy(true);
  let got = false;
  try {
    const res = await api("/api/chat", { text });
    if (!res.ok) throw new Error(await errorText(res));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        got = handleEvent(ev, reply) || got;
      }
    }
    if (!got) throw new Error("连接断开了");
  } catch (e) {
    if (!reply.textContent) reply.remove();
    addMsg("err", e.message || String(e));
    setPetState("failed", "idle");
  } finally {
    reply.classList.remove("typing");
    setBusy(false);
  }
}

/** 返回 true 表示这一轮已经结束 */
function handleEvent(ev, reply) {
  switch (ev.type) {
    case "state":
      setPetState(ev.state);
      return false;
    case "delta":
      reply.textContent += ev.text;
      scrollDown();
      return false;
    case "tool":
      toolEl.textContent = "🔧 " + ev.detail;
      toolEl.hidden = false;
      return false;
    case "permission":
      askPermission(ev);
      return false;
    case "done":
      if (!reply.textContent && ev.text) reply.textContent = ev.text;
      setPetState("jumping", "idle");
      void speak(ev.text || reply.textContent);
      return true;
    case "error":
      if (!reply.textContent) reply.remove();
      addMsg("err", ev.message);
      setPetState("failed", "idle");
      return true;
  }
  return false;
}

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  autosize();
  void sendText(text);
});
input.addEventListener("keydown", (e) => {
  // 实体键盘：回车发送，Shift+回车换行
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("composer").requestSubmit();
  }
});
function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 120) + "px";
}
input.addEventListener("input", autosize);

stopBtn.addEventListener("click", () => {
  audio.pause();
  api("/api/cancel", {}).catch(() => {});
});

$("newBtn").addEventListener("click", async () => {
  if (!confirm("开始新对话？塔菲会忘掉这次聊的内容。")) return;
  audio.pause();
  try {
    await api("/api/new", {});
    log.textContent = "";
    addMsg("her", "新的一天，新的冒险！主人想让本小姐做什么？");
    setPetState("waving", "idle");
  } catch (e) {
    addMsg("err", e.message);
  }
});

// ---------------- 配对和连接 ----------------

const pairDlg = $("pairDlg");
function askPairing() {
  setStatus("未配对", false);
  if (!pairDlg.open) pairDlg.showModal();
}
$("pairForm").addEventListener("submit", () => {
  const v = $("pairInput").value.trim().replace(/^.*token=/, "");
  if (!v) return;
  token = decodeURIComponent(v);
  store.set("taffy.token", token);
  void connect();
});

async function connect() {
  if (!token) return askPairing();
  setStatus("连接中…");
  try {
    const res = await api("/api/info");
    if (!res.ok) throw new Error(await errorText(res));
    const info = await res.json();
    $("name").textContent = info.name;
    document.title = info.name;
    ttsAvailable = !!info.tts;
    updateVoiceBtn();
    setStatus(info.busy ? "电脑上正在忙" : "已连接", true);
    if (!pet.img) void loadPet(info);
    if (!log.children.length) addMsg("her", "哼哼，本小姐在电脑上等着呢，有什么吩咐？");
  } catch (e) {
    if (statusEl.textContent !== "未配对") setStatus("连不上电脑：" + (e.message || e), false);
  }
}

// 从后台切回来时重新检查连接
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !busy) void connect();
});

updateVoiceBtn();
void connect();
