import assert from "node:assert/strict";
import test from "node:test";
import { createRenderer, settle } from "./helpers/renderer-harness.mjs";

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const animations = Object.fromEntries(["idle", "waving", "waiting", "review", "jumping", "failed", "running"]
  .map((name, row) => [name, { row, durations: [150, 150] }]));
const info = (voice = {}, pet = { sheet: "fake-sheet" }) => ({
  pet, animations, cell: { w: 192, h: 208 }, scale: 1, configPath: "test-config", voice,
});
const offer = (id = 1, voiceEnabled = true) => ({ token: `greeting-${id}`, text: `主人，欢迎回来。这是第 ${id} 句问候。`, voiceEnabled });
const audio = (token) => ({ b64: "AAAA", mime: "audio/wav", greetingToken: token });
async function opened(options = {}) {
  const app = createRenderer({ getPet: async () => info(), getOpeningGreeting: async (n) => offer(n), ...options });
  await settle();
  return app;
}
function play(app, token = "greeting-1") {
  app.api("onAudioStop");
  app.api("onAudioStatus", null);
  app.api("onAudioStatus", "正在生成语音…", token);
  app.api("onAudioStatus", null, token);
  app.api("onAudio", audio(token));
}

test("opening displays exactly the accepted text and plays after the normal stop/status handshake", async () => {
  const app = await opened();
  assert.equal(app.calls.greetingRequests, 1);
  assert.deepEqual(app.calls.greetingAccepted, ["greeting-1"]);
  assert.equal(app.element("bubble-text").textContent, offer().text);
  assert.equal(app.run("busy"), false);
  assert.deepEqual(app.calls.sent, []);
  play(app);
  assert.equal(app.calls.audio.length, 1);
  assert.equal(app.run("playingSpeech"), true);
  app.calls.audio[0].end();
  assert.equal(app.run("openingToken"), null);
  assert.equal(app.run("playingSpeech"), false);
});

test("duplicate opens coalesce during synthesis and playback, then allow another greeting", async () => {
  const app = await opened();
  app.api("onOpeningGreetingRequested");
  play(app);
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 1);
  app.calls.audio[0].end();
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 2);
  assert.equal(app.element("bubble-text").textContent, offer(2).text);
});

test("typing cancels queued greeting speech and late status/audio are ignored", async () => {
  const app = await opened();
  app.element("input").value = "我想问";
  app.element("input").dispatch("input");
  assert.deepEqual(app.calls.greetingCancelled, ["greeting-1"]);
  play(app);
  assert.equal(app.calls.audio.length, 0);
  assert.equal(app.run("generatingSpeech"), false);
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 1, "a draft must not be overwritten");
});

test("a stale offer cannot replace input, reset busy or acknowledge after submission", async () => {
  const pending = deferred();
  const app = await opened({ getOpeningGreeting: () => pending.promise });
  app.run("sendText('请帮我看看')");
  app.api("onDelta", "正在处理");
  pending.resolve(offer());
  await settle();
  assert.deepEqual(app.calls.greetingAccepted, []);
  assert.deepEqual(app.calls.greetingCancelled, ["greeting-1"]);
  assert.equal(app.run("busy"), true);
  assert.equal(app.element("bubble-text").textContent, "正在处理");
});

test("late image loading cannot overwrite a newer reply, and reopening later still works", async () => {
  const decoded = deferred();
  const app = createRenderer({ getPet: async () => info(), decodeImage: () => decoded.promise,
    getOpeningGreeting: async () => offer() });
  await settle();
  app.run("sendText('你好')");
  app.api("onDelta", "本小姐在。");
  decoded.resolve();
  await settle();
  assert.equal(app.calls.greetingRequests, 0);
  assert.equal(app.element("bubble-text").textContent, "本小姐在。");
  assert.equal(app.run("busy"), true);
  assert.equal(app.run("frameTimer !== null"), true, "the pet still draws without resetting the newer state");
  app.api("onDone", "本小姐在。");
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 1);
});

test("a hidden window, new conversation or changed voice discards pending greeting results", async () => {
  for (const cancel of [
    (app) => app.api("onOpeningGreetingCancelled"),
    (app) => app.api("onBubble", "新对话"),
    (app) => app.api("onVoiceConfig", { listenMode: "push" }),
    (app) => app.event("beforeunload"),
  ]) {
    const pending = deferred();
    const app = await opened({ getOpeningGreeting: () => pending.promise });
    cancel(app);
    pending.resolve(offer());
    await settle();
    assert.equal(app.calls.greetingAccepted.length, 0);
    assert.ok(app.calls.greetingCancelled.includes("greeting-1"));
  }
});

test("recording and stop cancel an accepted greeting before model loading finishes", async () => {
  for (const cancel of [(app) => app.run("startListening()"), (app) => app.click("stop"), (app) => app.click("bubble-close")]) {
    const app = await opened();
    await cancel(app);
    play(app);
    assert.equal(app.calls.audio.length, 0);
    assert.ok(app.calls.greetingCancelled.includes("greeting-1"));
  }
});

test("stale greeting statuses do not interrupt a normal reply or clear its busy state", async () => {
  const app = await opened();
  app.run("sendText('你好')");
  app.api("onAudioStatus", "正在生成语音…");
  app.api("onAudio", audio(undefined));
  const normal = app.calls.audio[0];
  app.api("onAudioStatus", "语音暂不可用：旧错误", "greeting-1");
  app.api("onAudio", audio("greeting-1"));
  assert.equal(app.calls.audio.length, 1);
  assert.equal(normal.paused, false);
  assert.equal(app.run("busy"), true);
});

test("greeting playback pauses idle hands-free listening without disabling it", async () => {
  for (const mode of ["wake", "always"]) {
    const app = await opened({ getPet: async () => info({ enabled: true, listenMode: mode }) });
    assert.equal(app.calls.greetingAccepted.length, 1);
    assert.equal(app.run("handsFreePaused()"), true, "paused while queued");
    play(app);
    assert.equal(app.run("handsFreePaused()"), true);
    app.calls.audio[0].end();
    await app.advance(700);
    assert.equal(app.run("handsFreeWanted()"), true);
    assert.equal(app.run("handsFreePaused()"), false);
  }
});

test("a rejected start frees the microphone and permits a later greeting", async () => {
  const app = await opened({ acceptOpeningGreeting: async () => false,
    getPet: async () => info({ enabled: true, listenMode: "wake" }) });
  assert.equal(app.run("openingToken"), null);
  assert.equal(app.run("handsFreePaused()"), false);
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 2);
});

test("main-process cancellation clears the matching loading status without dropping a newer greeting", async () => {
  const app = await opened();
  app.api("onAudioStatus", "正在等塔菲语音就绪…", "greeting-1");
  app.api("onAudioStop", "greeting-1");
  assert.equal(app.run("openingToken"), null);
  assert.equal(app.element("voice-line").hidden, true);
  app.api("onOpeningGreetingRequested");
  await settle();
  app.api("onAudioStop", "greeting-1");
  assert.equal(app.run("openingToken"), "greeting-2");
  play(app, "greeting-2");
  assert.equal(app.calls.audio.length, 1);
});

test("name-only wake works while the TTS model warms up and cancels its opening", async () => {
  const app = await opened({ getPet: async () => info({ enabled: true, listenMode: "wake" }) });
  app.api("onAudioStatus", "正在等塔菲语音就绪…", "greeting-1");
  assert.equal(app.run("handsFreePaused()"), false);
  assert.equal(app.element("stop").hidden, false);
  app.run('handleHeard("", Date.now(), "塔菲")');
  assert.deepEqual(app.calls.greetingCancelled, ["greeting-1"]);
  assert.equal(app.calls.showPet, 1);
  assert.equal(app.calls.wakeAcknowledgements, 1);
  assert.match(app.element("bubble-text").textContent, /本小姐在/);
  app.api("onAudio", audio("greeting-1"));
  assert.equal(app.calls.audio.length, 0);
});

test("startup decides its greeting before opening the background microphone", async () => {
  const decoded = deferred(), pending = deferred();
  const app = createRenderer({ getPet: async () => info({ enabled: true, listenMode: "wake" }),
    decodeImage: () => decoded.promise, getOpeningGreeting: () => pending.promise });
  await settle();
  assert.equal(app.calls.media, 0);
  decoded.resolve();
  await settle();
  assert.equal(app.calls.greetingRequests, 1);
  assert.equal(app.calls.media, 0);
  pending.resolve(offer());
  await settle();
  assert.equal(app.calls.media, 1);
  assert.equal(app.run("handsFreePaused()"), true);
});

test("unloading during startup cannot reopen the background microphone afterward", async () => {
  const decoded = deferred();
  const app = createRenderer({ getPet: async () => info({ enabled: true, listenMode: "wake" }),
    decodeImage: () => decoded.promise, getOpeningGreeting: async () => offer() });
  await settle();
  app.event("beforeunload");
  decoded.resolve();
  await settle();
  assert.equal(app.calls.media, 0);
  assert.equal(app.calls.greetingRequests, 0);
});

test("disabled voice still displays changing greetings and does not block later opens", async () => {
  const app = await opened({ getOpeningGreeting: async (n) => offer(n, false) });
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 2);
  assert.equal(app.element("bubble-text").textContent, offer(2).text);
  assert.equal(app.run("generatingSpeech"), false);
  assert.equal(app.calls.audio.length, 0);
});

test("missing assets keep the setup message and never request a greeting", async () => {
  const app = await opened({ getPet: async () => info({}, null) });
  assert.equal(app.calls.greetingRequests, 0);
  assert.match(app.element("bubble-text").textContent, /没找到宠物包/);
});

test("TTS and playback errors release greeting ownership for another open", async () => {
  const app = await opened();
  app.api("onAudioStatus", "语音暂不可用：测试", "greeting-1");
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 2);
  play(app, "greeting-2");
  app.calls.audio[0].error();
  assert.equal(app.run("openingToken"), null);
  assert.equal(app.run("playingSpeech"), false);
  app.api("onOpeningGreetingRequested");
  await settle();
  assert.equal(app.calls.greetingRequests, 3);
});
