import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";

const source = fs.readFileSync(new URL("../renderer/renderer.js", import.meta.url), "utf8");
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const microphone = () => {
  const track = { stops: 0, stop() { this.stops++; } };
  return { track, getTracks: () => [track] };
};

function renderer(options = {}) {
  const callbacks = new Map();
  const windowEvents = new Map();
  const elements = new Map();
  const contexts = [];
  const timers = new Map();
  const calls = { media: 0, speechStops: 0, cancel: 0, sent: [], transcribe: [], audio: 0 };
  let timerId = 0;
  class Element {
    constructor() {
      const classes = new Set(["hidden"]);
      this.classList = {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        contains: (name) => classes.has(name),
        toggle(name, enabled = !classes.has(name)) { enabled ? classes.add(name) : classes.delete(name); },
      };
      this.events = new Map();
      this.style = {};
      this.textContent = "";
      this.value = "";
    }
    addEventListener(name, callback) { this.events.set(name, callback); }
    getContext() { return {}; }
    matches() { return false; }
    focus() {}
  }
  const element = (name) => {
    if (!elements.has(name)) elements.set(name, new Element());
    return elements.get(name);
  };
  const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } });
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
    createScriptProcessor() {
      if (options.failProcessor) throw new Error("capture processor unavailable");
      return node();
    }
    async close() { this.closes++; this.state = "closed"; }
  }
  class Worklet {
    constructor() {
      Object.assign(this, node());
      this.port = {
        onmessage: null,
        postMessage: () => {
          if (!options.ignoreFlush) queueMicrotask(() => this.port.onmessage?.({ data: "flushed" }));
        },
      };
    }
  }
  const api = new Proxy({
    getPet: () => new Promise(() => {}),
    setIgnoreMouse() {},
    stopSpeech: () => { calls.speechStops++; },
    cancel: () => { calls.cancel++; },
    send: (text) => calls.sent.push(text),
    newConversation() {},
    transcribe: (buffer, rate) => {
      calls.transcribe.push({ buffer, rate });
      return options.transcribe?.() ?? Promise.resolve({ text: "你好" });
    },
  }, {
    get(target, name) {
      if (String(name).startsWith("on")) return (callback) => callbacks.set(name, callback);
      return target[name] ?? (() => {});
    },
  });
  const context = vm.createContext({
    window: { taffy: api, addEventListener: (name, fn) => windowEvents.set(name, fn) },
    document: { getElementById: element, addEventListener() {} },
    navigator: { mediaDevices: { getUserMedia: () => {
      calls.media++;
      return options.getUserMedia?.() ?? Promise.resolve(microphone());
    } } },
    AudioContext: Context,
    AudioWorkletNode: Worklet,
    Audio: class {
      constructor() { calls.audio++; }
      pause() {}
      addEventListener() {}
      play() { return Promise.resolve(); }
    },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    Blob, atob, Uint8Array, Float32Array,
    performance: { now: () => 0 },
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval() {},
    console,
  });
  vm.runInContext(source, context);
  return {
    calls, contexts, timers, element,
    run: (code) => vm.runInContext(code, context),
    api: (name, ...args) => callbacks.get(name)(...args),
    event: (name, event) => windowEvents.get(name)(event),
    click: (name) => element(name).events.get("click")(),
  };
}

test("pending microphone access cannot double-open and late permission is released after stopping", async () => {
  const permission = deferred();
  const stream = microphone();
  const app = renderer({ getUserMedia: () => permission.promise });
  const opening = app.run("startListening()");
  await app.run("startListening()");
  assert.equal(app.calls.media, 1);
  assert.equal(app.calls.speechStops, 1);
  assert.equal(app.element("stop").classList.contains("hidden"), false);
  app.api("onAudio", { b64: "AAAA", mime: "audio/wav" });
  app.api("onAudioStatus", "正在生成语音…");
  assert.equal(app.calls.audio, 0);
  assert.equal(app.element("voice-line").classList.contains("hidden"), true);
  app.click("stop");
  permission.resolve(stream);
  await opening;
  assert.equal(stream.track.stops, 1);
  assert.equal(app.run("voiceInputActive()"), false);
  assert.equal(app.contexts.length, 0);
});

test("new conversation closes a microphone while the AudioWorklet module is still loading", async () => {
  const module = deferred();
  const stream = microphone();
  const app = renderer({ getUserMedia: async () => stream, addModule: () => module.promise });
  const opening = app.run("startListening()");
  await settle();
  app.api("onBubble", "新的对话");
  module.resolve();
  await opening;
  assert.equal(stream.track.stops, 1);
  assert.equal(app.contexts[0].closes, 1);
  assert.equal(app.run("voiceInputActive()"), false);
  assert.equal(app.element("bubble-text").textContent, "新的对话");
});

test("audio setup failures release both the microphone and audio context", async () => {
  const stream = microphone();
  const app = renderer({
    getUserMedia: async () => stream,
    addModule: () => Promise.reject(new Error("worklet unavailable")),
    failProcessor: true,
  });
  await app.run("startListening()");
  assert.equal(stream.track.stops, 1);
  assert.equal(app.contexts[0].closes, 1);
  assert.equal(app.run("voiceInputActive()"), false);
  assert.match(app.element("tool-line").textContent, /capture processor unavailable/);
});

test("late transcription cannot send into a new conversation or overwrite a typed message", async () => {
  const recognition = deferred();
  const stream = microphone();
  const app = renderer({ getUserMedia: async () => stream, transcribe: () => recognition.promise });
  await app.run("startListening()");
  app.run("rec.chunks.push(new Float32Array(8000))");
  const pending = app.run("stopListening(true)");
  await settle();
  assert.equal(app.calls.transcribe.length, 1);
  assert.equal(stream.track.stops, 1);
  assert.equal(app.element("stop").classList.contains("hidden"), false);
  app.api("onBubble", "新的对话");
  app.run("input.value = '正在编辑'; sendText('新的问题')");
  recognition.resolve({ text: "旧对话识别的文字" });
  await pending;
  assert.deepEqual(app.calls.sent, ["新的问题"]);
  assert.equal(app.element("input").value, "正在编辑");
  assert.equal(app.run("busy"), true);
});

test("cancelling transcription allows fresh recording without the old result disturbing it", async () => {
  const recognition = deferred();
  const app = renderer({ transcribe: () => recognition.promise });
  await app.run("startListening()");
  app.run("rec.chunks.push(new Float32Array(8000))");
  const old = app.run("stopListening(true)");
  await settle();
  app.event("keydown", { key: "Escape" });
  await app.run("startListening()");
  recognition.resolve({ text: "已取消的文字" });
  await old;
  assert.equal(app.calls.media, 2);
  assert.equal(app.calls.sent.length, 0);
  assert.match(app.element("heard").textContent, /在听/);
  assert.equal(app.run("voiceInputActive()"), true);
  app.event("beforeunload");
  assert.equal(app.contexts[1].closes, 1);
});

test("typing replaces active capture and cancelling a pending flush never starts transcription", async () => {
  const stream = microphone();
  const app = renderer({ getUserMedia: async () => stream, ignoreFlush: true });
  await app.run("startListening()");
  app.run("rec.chunks.push(new Float32Array(8000))");
  const flushing = app.run("stopListening(true)");
  app.run("sendText('键盘消息')");
  await flushing;
  assert.deepEqual(app.calls.sent, ["键盘消息"]);
  assert.equal(app.calls.transcribe.length, 0);
  assert.equal(stream.track.stops, 1);
  assert.equal(app.contexts[0].closes, 1);
});

test("voice configuration reload and window unload close active capture", async () => {
  const app = renderer();
  await app.run("startListening()");
  app.api("onVoiceConfig", { enabled: false });
  assert.equal(app.contexts[0].closes, 1);
  assert.equal(app.run("voiceInputActive()"), false);
  assert.equal(app.element("mic").classList.contains("hidden"), true);
  app.api("onVoiceConfig", { enabled: true });
  await app.run("startListening()");
  app.event("beforeunload");
  assert.equal(app.contexts[1].closes, 1);
  assert.equal(app.run("voiceInputActive()"), false);
});

test("normal voice input still submits the recognized text and releases capture before decoding", async () => {
  const stream = microphone();
  const app = renderer({
    getUserMedia: async () => stream,
    transcribe: () => {
      assert.equal(stream.track.stops, 1);
      return Promise.resolve({ text: "  你好塔菲  " });
    },
  });
  await app.run("startListening()");
  app.run("rec.chunks.push(new Float32Array(8000))");
  await app.run("stopListening(true)");
  assert.deepEqual(app.calls.sent, ["你好塔菲"]);
  assert.equal(app.run("busy"), true);
  assert.equal(app.run("voiceInputActive()"), false);
  assert.match(app.element("heard").textContent, /你好塔菲/);
  assert.equal(app.calls.transcribe[0].rate, 16000);
});

test("manual voice mode fills the input for editing instead of sending automatically", async () => {
  const app = renderer();
  app.api("onVoiceConfig", { autoSend: false });
  await app.run("startListening()");
  app.run("rec.chunks.push(new Float32Array(8000))");
  await app.run("stopListening(true)");
  assert.equal(app.element("input").value, "你好");
  assert.equal(app.element("input-row").classList.contains("hidden"), false);
  assert.equal(app.calls.sent.length, 0);
  assert.equal(app.run("busy"), false);
});

test("an active assistant turn cannot open the microphone or interrupt its speech", async () => {
  const app = renderer();
  app.run("sendText('问题')");
  await app.run("startListening()");
  assert.equal(app.calls.media, 0);
  assert.equal(app.calls.speechStops, 0);
  assert.match(app.element("tool-line").textContent, /还在忙/);
});
