// 在 Node 的 vm 里跑 renderer/renderer.js：假的 DOM、麦克风、音频和可快进的时钟。
// 给桌宠界面和免按键语音的测试用（不是测试文件本身，node --test 不会单独运行它）。
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../../renderer/renderer.js", import.meta.url), "utf8");

export const settle = () => new Promise((resolve) => setImmediate(resolve));

/** AudioWorklet 的 port 收到的消息事件，内容放在 data 字段 */
export function portMessage(value) {
  const event = {};
  event.data = value;
  return event;
}

export function microphone() {
  const track = { stops: 0, stop() { this.stops++; }, addEventListener() {} };
  return { track, getTracks: () => [track] };
}

// 和 renderer/index.html 一致：一开始就隐藏的元素
const STARTS_HIDDEN = new Set(["bubble", "heard", "meter", "tool-line", "voice-line", "stop", "input-row"]);

export function createRenderer(options = {}) {
  const callbacks = new Map();
  const windowEvents = new Map();
  const elements = new Map();
  const contexts = [];
  const worklets = [];
  const calls = { media: 0, speechStops: 0, cancel: 0, sent: [], transcribe: [], audio: [], menu: 0, showPet: 0, tray: [],
    greetingRequests: 0, greetingAccepted: [], greetingCancelled: [] };
  const clock = { now: 1_000_000, timers: new Map(), nextId: 0 };

  class Element {
    constructor(id) {
      const classes = new Set(STARTS_HIDDEN.has(id) ? ["hidden"] : []);
      this.id = id;
      this.classList = {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        contains: (name) => classes.has(name),
        toggle(name, enabled = !classes.has(name)) { enabled ? classes.add(name) : classes.delete(name); },
      };
      this.listeners = new Map();
      this.style = {};
      this.textContent = "";
      this.value = "";
      this.hovered = false;
      this.width = 0;
      this.height = 0;
    }
    addEventListener(name, callback) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(callback);
    }
    dispatch(name, event = {}) {
      const e = { preventDefault() { this.defaultPrevented = true; }, defaultPrevented: false, button: 0, ...event };
      for (const callback of this.listeners.get(name) ?? []) callback(e);
      return e;
    }
    getContext() { return { clearRect() {}, drawImage() {}, save() {}, restore() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, fillText() {},
      getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }) }; }
    matches(selector) { return selector === ":hover" ? this.hovered : false; }
    focus() {}
    blur() {}
    get hidden() { return this.classList.contains("hidden"); }
  }
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element(id));
    return elements.get(id);
  };
  const node = () => ({ connect() { return this; }, disconnect() {}, gain: { value: 1 } });
  class Context {
    constructor() {
      contexts.push(this);
      this.sampleRate = 16000;
      this.state = "running";
      this.closes = 0;
      this.audioWorklet = { addModule: () => options.addModule?.() ?? Promise.resolve() };
    }
    createMediaStreamSource() { return node(); }
    createGain() { return node(); }
    createScriptProcessor() { return node(); }
    async close() { this.closes++; this.state = "closed"; }
  }
  class Worklet {
    constructor() {
      Object.assign(this, node());
      worklets.push(this);
      this.port = {
        onmessage: null,
        postMessage: () => queueMicrotask(() => this.port.onmessage?.(portMessage("flushed"))),
      };
    }
  }
  const api = new Proxy({
    getPet: () => options.getPet?.() ?? new Promise(() => {}),
    getOpeningGreeting: () => {
      calls.greetingRequests++;
      return options.getOpeningGreeting?.(calls.greetingRequests) ?? Promise.resolve(null);
    },
    acceptOpeningGreeting: (token) => {
      calls.greetingAccepted.push(token);
      return options.acceptOpeningGreeting?.(token) ?? Promise.resolve(true);
    },
    cancelOpeningGreeting: (token) => calls.greetingCancelled.push(token),
    setIgnoreMouse() {},
    stopSpeech: () => { calls.speechStops++; },
    cancel: () => { calls.cancel++; },
    send: (text) => calls.sent.push(text),
    newConversation() {},
    showMenu: () => { calls.menu++; },
    showPet: () => { calls.showPet++; },
    acknowledgeWake: () => {
      calls.wakeAcknowledgements = (calls.wakeAcknowledgements ?? 0) + 1;
      return Promise.resolve(true);
    },
    setTrayIcon: (images) => calls.tray.push(images),
    transcribe: (buffer, rate, request) => {
      calls.transcribe.push({ samples: new Float32Array(buffer), rate, request });
      return options.transcribe?.(calls.transcribe.length, request) ?? Promise.resolve({ text: "你好" });
    },
  }, {
    get(target, name) {
      if (String(name).startsWith("on")) return (callback) => callbacks.set(name, callback);
      return target[name] ?? (() => {});
    },
  });
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.listeners = new Map();
      this.paused = false;
      calls.audio.push(this);
    }
    pause() { this.paused = true; }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    play() { return options.playAudio?.() ?? Promise.resolve(); }
    end() { this.listeners.get("ended")?.(); }
    error() { this.listeners.get("error")?.(); }
  }
  const context = vm.createContext({
    window: { taffy: api, addEventListener: (name, fn) => windowEvents.set(name, fn) },
    document: { getElementById: element, addEventListener() {}, createElement: () => new Element("created") },
    navigator: { mediaDevices: { getUserMedia: () => {
      calls.media++;
      return options.getUserMedia?.() ?? Promise.resolve(microphone());
    } } },
    AudioContext: Context,
    AudioWorkletNode: Worklet,
    Audio: FakeAudio,
    Image: class { decode() { return options.decodeImage?.() ?? Promise.resolve(); } },
    URL: { createObjectURL: () => "fake-audio-url", revokeObjectURL() {} },
    Blob, atob, Uint8Array, Float32Array,
    Date: { now: () => clock.now },
    performance: { now: () => clock.now },
    setTimeout: (fn, delay = 0) => {
      const id = ++clock.nextId;
      clock.timers.set(id, { fn, at: clock.now + delay });
      return id;
    },
    clearTimeout: (id) => clock.timers.delete(id),
    setInterval() {},
    console: options.console ?? console,
  });
  vm.runInContext(source, context);

  /** 快进时钟，按时间顺序执行到期的定时器 */
  async function advance(ms) {
    const end = clock.now + ms;
    for (;;) {
      let next = null;
      for (const [id, timer] of clock.timers) if (timer.at <= end && (!next || timer.at < next[1].at)) next = [id, timer];
      if (!next) break;
      clock.timers.delete(next[0]);
      clock.now = Math.max(clock.now, next[1].at);
      next[1].fn();
      await settle();
    }
    clock.now = end;
    await settle();
  }

  return {
    calls, contexts, worklets, element, clock, advance,
    run: (code) => vm.runInContext(code, context),
    api: (name, ...args) => callbacks.get(name)(...args),
    event: (name, event) => windowEvents.get(name)(event),
    click: (id) => element(id).dispatch("click"),
  };
}

/** 一块约 100ms 的音频：amplitude 为 0 是安静，0.2 左右是说话 */
export function chunk(amplitude, samples = 1600) {
  const c = new Float32Array(samples);
  for (let i = 0; i < samples; i++) c[i] = amplitude * Math.sin(i / 3);
  return c;
}
