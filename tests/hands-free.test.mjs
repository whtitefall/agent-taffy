import assert from "node:assert/strict";
import test from "node:test";
import { chunk, createRenderer, microphone, portMessage, settle } from "./helpers/renderer-harness.mjs";

const audio = { b64: "AAAA", mime: "audio/wav" };
const shown = (app, id) => !app.element(id).hidden;

/** 识别结果按顺序从 heardTexts 里取 */
function handsFree(options = {}) {
  const heardTexts = [];
  const app = createRenderer({ transcribe: () => Promise.resolve({ text: heardTexts.shift() ?? "" }), ...options });
  app.heardTexts = heardTexts;
  return app;
}

async function listening(mode = "wake", options = {}) {
  const app = handsFree(options);
  app.api("onVoiceConfig", { listenMode: mode });
  await settle();
  await feed(app, 0, 3); // 先听一会儿安静的背景
  return app;
}

/** 每 100ms 给常开的麦克风送一块音频 */
async function feed(app, amplitude, chunks) {
  for (let i = 0; i < chunks; i++) {
    await app.advance(100);
    app.run("listener && listener.node")?.port.onmessage?.(portMessage(chunk(amplitude)));
  }
  await settle();
}

/** 说一句话（识别成 text），然后停顿到这一段结束 */
async function say(app, text, speechChunks = 8) {
  app.heardTexts.push(text);
  await feed(app, 0.2, speechChunks);
  await feed(app, 0, 13);
}

/** 有人说话，但不该被拿去识别 */
async function mumble(app, speechChunks = 8) {
  await feed(app, 0.2, speechChunks);
  await feed(app, 0, 13);
}

test("the wake word has to open the sentence and tolerates how the recognizer spells her name", () => {
  const app = createRenderer();
  const match = (text, words = ["塔菲"]) => JSON.parse(JSON.stringify(app.run(`matchWakeWord(${JSON.stringify(text)}, ${JSON.stringify(words)})`) ?? null));
  assert.deepEqual(match("塔菲，今天天气怎么样"), { text: "塔菲，今天天气怎么样", rest: "今天天气怎么样" });
  assert.deepEqual(match("嘿，塔菲，帮我打开记事本。"), { text: "塔菲，帮我打开记事本。", rest: "帮我打开记事本。" });
  assert.deepEqual(match("踏飞几点了"), { text: "塔菲，几点了", rest: "几点了" });
  assert.deepEqual(match("塔妃塔妃，在吗？"), { text: "塔菲，在吗？", rest: "在吗？" });
  assert.deepEqual(match("Taffy, what time is it?"), { text: "塔菲，what time is it?", rest: "what time is it?" });
  assert.deepEqual(match("塔菲。"), { text: "塔菲", rest: "" });
  assert.deepEqual(match("小助手，打开浏览器", ["小助手"]), { text: "小助手，打开浏览器", rest: "打开浏览器" });
  assert.equal(match("他非常喜欢吃饭"), null);
  assert.equal(match("她飞去上海了"), null);
  assert.equal(match("我觉得塔菲很可爱"), null);
  assert.equal(match("今天天气不错"), null);
  assert.equal(match(""), null);
});

test("calling her name with a request sends it straight away and brings her back if hidden", async () => {
  const app = await listening();
  await say(app, "嘿，塔菲，今天天气怎么样？");
  assert.deepEqual(app.calls.sent, ["塔菲，今天天气怎么样？"]);
  assert.equal(app.calls.showPet, 1);
  assert.equal(app.run("busy"), true);
  assert.match(app.element("heard").textContent, /今天天气怎么样/);
  assert.equal(app.calls.transcribe[0].rate, 16000);
});

test("speech that doesn't call her is ignored in wake mode, and short noises aren't even recognized", async () => {
  const app = await listening();
  await say(app, "今天天气不错");
  assert.equal(app.calls.transcribe.length, 1);
  assert.deepEqual(app.calls.sent, []);
  assert.equal(shown(app, "bubble"), false);
  await mumble(app, 1); // 比两字短名字更短的杂音
  assert.equal(app.calls.transcribe.length, 1);
});

test("acoustic wake detection hears a short name independently of its ASR spelling", async () => {
  // 主进程用声学唤醒识别名字，并仅返回名字后的文字；原始 ASR 写成“他们”也不用扩展文字别名。
  const app = await listening("wake", { transcribe: () => Promise.resolve({ text: "", wakeWord: "塔菲", rawText: "他们" }) });
  await mumble(app, 2);
  assert.equal(app.calls.transcribe.length, 1);
  assert.equal(app.calls.transcribe[0].request.detectWake, true);
  assert.deepEqual(app.calls.sent, []);
  assert.match(app.element("bubble-text").textContent, /本小姐在/);
  assert.equal(app.calls.showPet, 1);
});

test("a quiet wake call is captured even when speech starts as soon as the microphone opens", async () => {
  const app = handsFree({ transcribe: () => Promise.resolve({ text: "", wakeWord: "塔菲" }) });
  app.api("onVoiceConfig", { listenMode: "wake" });
  await settle();
  // About 0.0057 RMS: quieter than the former 0.015 floor, with no silent calibration period.
  await feed(app, 0.008, 8);
  await feed(app, 0, 13);
  assert.equal(app.calls.transcribe.length, 1);
  assert.equal(app.calls.transcribe[0].request.detectWake, true);
  assert.equal(app.calls.showPet, 1);
  assert.deepEqual(app.calls.sent, []);
});

test("quiet noise still needs an acoustic wake and always mode keeps its higher voice threshold", async () => {
  const wake = await listening("wake", { transcribe: () => Promise.resolve({ text: "他们" }) });
  await feed(wake, 0, 20);
  await feed(wake, 0.002, 20); // Subthreshold steady background noise.
  await feed(wake, 0.008, 1); // A brief click does not establish a speech segment.
  await feed(wake, 0, 13);
  assert.equal(wake.calls.transcribe.length, 0);
  await feed(wake, 0.008, 8); // Quiet speech is checked, but lacks an acoustic/text wake.
  await feed(wake, 0, 13);
  assert.equal(wake.calls.transcribe.length, 1);
  assert.equal(wake.calls.showPet, 0);
  assert.deepEqual(wake.calls.sent, []);

  const always = await listening("always");
  await feed(always, 0.008, 8);
  await feed(always, 0, 13);
  assert.equal(always.calls.transcribe.length, 0);
  await say(always, "正常音量的说话");
  assert.deepEqual(always.calls.sent, ["正常音量的说话"]);
});

test("an acoustic wake routes only the command tail once", async () => {
  const app = await listening("wake", { transcribe: () => Promise.resolve({ text: "现在几点了", wakeWord: "塔菲" }) });
  await mumble(app);
  assert.deepEqual(app.calls.sent, ["塔菲，现在几点了"]);
  assert.equal(app.calls.showPet, 1);
});

test("ordinary words without an acoustic wake stay ignored and always mode retains its noise gate", async () => {
  const wake = await listening();
  await say(wake, "他们");
  assert.deepEqual(wake.calls.sent, []);

  const always = await listening("always");
  await mumble(always, 2);
  assert.equal(always.calls.transcribe.length, 0);
  await say(always, "今天天气很好");
  assert.equal(always.calls.transcribe[0].request, undefined);
  assert.deepEqual(always.calls.sent, ["今天天气很好"]);
});

test("just her name gets an answer, and the next sentence needs no name for a few seconds", async () => {
  const app = await listening();
  await say(app, "塔菲？");
  assert.deepEqual(app.calls.sent, []);
  assert.equal(shown(app, "bubble"), true);
  assert.match(app.element("bubble-text").textContent, /本小姐在/);
  await feed(app, 0, 10);
  await say(app, "现在几点了");
  assert.deepEqual(app.calls.sent, ["现在几点了"]);
});

test("the no-name window counts from when you start talking and then closes", async () => {
  const app = await listening();
  await say(app, "塔菲");
  await feed(app, 0, 55); // 喊完名字后 1.3s 识别完开始计时，这里再等 5.5s
  await say(app, "我想问一个比较长的问题，就是明天要不要带伞", 20); // 开口时还在 8 秒内，说完已经超过
  assert.deepEqual(app.calls.sent, ["我想问一个比较长的问题，就是明天要不要带伞"]);

  const late = await listening();
  await say(late, "塔菲");
  await feed(late, 0, 90);
  await say(late, "随便聊聊");
  assert.deepEqual(late.calls.sent, []);
});

test("she doesn't listen while thinking or speaking, and starts again shortly after her voice ends", async () => {
  const app = await listening();
  app.run("sendText('打字问的问题')");
  await mumble(app);
  app.api("onDone", "哼哼，回答你。");
  app.api("onAudioStatus", "正在生成语音…");
  await mumble(app);
  app.api("onAudioStatus", null);
  app.api("onAudio", audio);
  await mumble(app);
  app.calls.audio[0].end();
  await feed(app, 0.2, 4); // 刚说完的回声
  assert.equal(app.calls.transcribe.length, 0);
  await feed(app, 0, 13);
  await say(app, "塔菲，在吗");
  assert.deepEqual(app.calls.sent, ["打字问的问题", "塔菲，在吗"]);
});

test("after a reply to a spoken request you can keep talking without her name, even after a long answer", async () => {
  const app = await listening();
  await say(app, "塔菲，讲个笑话");
  app.api("onDone", "从前有座山……");
  app.api("onAudioStatus", "正在生成语音…");
  await feed(app, 0, 20);
  app.api("onAudioStatus", null);
  await feed(app, 0, 1); // 生成完到开始播放之间空出的一小会儿
  app.api("onAudio", audio);
  await feed(app, 0, 120); // 她讲了 12 秒，比“接着说”的 8 秒还长
  app.calls.audio[0].end();
  await feed(app, 0, 8);
  await say(app, "再讲一个");
  assert.deepEqual(app.calls.sent, ["塔菲，讲个笑话", "再讲一个"]);

  app.api("onDone", "好吧好吧。");
  await feed(app, 0, 100); // 这次没有朗读，等过了 8 秒
  await say(app, "我在跟别人说话");
  assert.deepEqual(app.calls.sent, ["塔菲，讲个笑话", "再讲一个"]);
});

test("a typed reply, the close button or the stop button end the no-name window", async () => {
  const typed = await listening();
  await say(typed, "塔菲");
  typed.run("sendText('还是打字吧')");
  typed.api("onDone", "好的。");
  await feed(typed, 0, 10);
  await say(typed, "不是对你说的");
  assert.deepEqual(typed.calls.sent, ["还是打字吧"]);

  const closed = await listening();
  await say(closed, "塔菲，讲个故事");
  closed.click("bubble-close");
  closed.api("onDone", "从前……");
  await feed(closed, 0, 10);
  await say(closed, "不是对你说的");
  assert.deepEqual(closed.calls.sent, ["塔菲，讲个故事"]);

  const stopped = await listening();
  await say(stopped, "塔菲，讲个故事");
  stopped.click("stop");
  stopped.api("onError", "已停止");
  await feed(stopped, 0, 10);
  await say(stopped, "不是对你说的");
  assert.deepEqual(stopped.calls.sent, ["塔菲，讲个故事"]);
});

test("always mode answers everything except fillers, and her name alone still gets a greeting", async () => {
  const app = await listening("always");
  await say(app, "嗯……啊");
  assert.deepEqual(app.calls.sent, []);
  await say(app, "塔菲");
  assert.deepEqual(app.calls.sent, []);
  assert.match(app.element("bubble-text").textContent, /本小姐在/);
  await feed(app, 0, 100);
  await say(app, "今天天气不错");
  assert.deepEqual(app.calls.sent, ["今天天气不错"]);
});

test("typing while a sentence is being recognized wins over the late result", async () => {
  let finish;
  const app = await listening("wake", { transcribe: () => new Promise((resolve) => { finish = resolve; }) });
  await mumble(app);
  assert.equal(app.calls.transcribe.length, 1);
  app.run("sendText('键盘消息')");
  finish({ text: "帮我查天气", wakeWord: "塔菲" });
  await settle();
  assert.deepEqual(app.calls.sent, ["键盘消息"]);
});

test("voice setting updates discard pending hands-free recognition without reopening the microphone", async () => {
  for (const mode of ["wake", "always"]) {
    let finish;
    const app = await listening("wake", { transcribe: () => new Promise((resolve) => { finish = resolve; }) });
    await mumble(app);
    assert.equal(app.calls.transcribe.length, 1);
    app.api("onVoiceConfig", { listenMode: mode });
    finish({ text: "旧设置下录下的话", wakeWord: "塔菲" });
    await settle();
    assert.deepEqual(app.calls.sent, []);
    assert.equal(app.calls.media, 1);
  }
});

test("changing voice settings drops a sentence that has not reached recognition yet", async () => {
  const app = await listening();
  await feed(app, 0.2, 8);
  assert.ok(app.run("listener.segment"));
  app.api("onVoiceConfig", { listenMode: "always" });
  assert.equal(app.run("listener.segment"), null);
  await feed(app, 0, 13);
  assert.equal(app.calls.transcribe.length, 0);
});

test("a new conversation ends the previous wake-word follow-up window", async () => {
  const app = await listening();
  await say(app, "塔菲");
  app.api("onBubble", "新的一天，新的冒险！");
  await feed(app, 0, 10);
  await say(app, "这是在和别人说话");
  assert.deepEqual(app.calls.sent, []);
  await say(app, "塔菲，新对话的问题");
  assert.deepEqual(app.calls.sent, ["塔菲，新对话的问题"]);
});

test("late recognition cannot interrupt a voice preview while it is generating or playing", async () => {
  for (const phase of ["generating", "playing"]) {
    let finish;
    const app = await listening("wake", { transcribe: () => new Promise((resolve) => { finish = resolve; }) });
    await mumble(app);
    if (phase === "generating") app.api("onAudioStatus", "正在生成语音…");
    else app.api("onAudio", audio);
    finish({ text: "识别稍晚返回的话", wakeWord: "塔菲" });
    await settle();
    assert.deepEqual(app.calls.sent, []);
    if (phase === "playing") assert.equal(app.calls.audio[0].paused, false);
  }
});

test("forced playback stops retain the echo guard before listening again", async () => {
  for (const stop of ["onAudioStop", "stop", "bubble-close"]) {
    const app = await listening();
    app.api("onAudio", audio);
    await feed(app, 0, 15);
    if (stop === "onAudioStop") app.api(stop);
    else app.click(stop);
    await feed(app, 0.2, 4);
    await feed(app, 0, 13);
    assert.equal(app.calls.transcribe.length, 0, stop);
    await say(app, "塔菲，在吗");
    assert.deepEqual(app.calls.sent, ["塔菲，在吗"]);
  }
});

test("taking over with push-to-talk ends the previous hands-free follow-up window", async () => {
  const app = await listening();
  await say(app, "塔菲");
  await app.run("startListening()");
  app.run("cancelVoiceInput()");
  await feed(app, 0, 10);
  await say(app, "这不是在对你说话");
  assert.deepEqual(app.calls.sent, []);
});

test("push-to-talk pauses hands-free listening and its result is not sent twice", async () => {
  const app = await listening();
  await app.run("startListening()");
  assert.equal(app.calls.media, 2);
  await mumble(app);
  assert.equal(app.calls.transcribe.length, 0);
  app.run("rec.chunks.push(new Float32Array(8000))");
  app.heardTexts.push("塔菲，按键说的话");
  await app.run("stopListening(true)");
  assert.deepEqual(app.calls.sent, ["塔菲，按键说的话"]);
});

test("turning hands-free off, disabling voice input or closing the window releases the microphone", async () => {
  const stream = microphone();
  const app = await listening("wake", { getUserMedia: async () => stream });
  assert.equal(app.run("earState"), "on");
  await feed(app, 0.2, 3);
  assert.equal(app.run("earState"), "hearing");
  app.api("onVoiceConfig", { listenMode: "push" });
  assert.equal(stream.track.stops, 1);
  assert.equal(app.contexts[0].closes, 1);
  assert.equal(app.run("listener"), null);
  assert.equal(app.run("earState"), "off");

  app.api("onVoiceConfig", { listenMode: "always" });
  await settle();
  assert.equal(app.calls.media, 2);
  app.api("onVoiceConfig", { enabled: false });
  assert.equal(app.contexts[1].closes, 1);
  assert.equal(app.run("listener"), null);

  app.api("onVoiceConfig", { enabled: true });
  await settle();
  app.event("beforeunload");
  assert.equal(app.contexts[2].closes, 1);
});

test("switching off while the microphone is still opening never leaves it on", async () => {
  let grant;
  const stream = microphone();
  const app = handsFree({ getUserMedia: () => new Promise((resolve) => { grant = resolve; }) });
  app.api("onVoiceConfig", { listenMode: "wake" });
  app.api("onVoiceConfig", { listenMode: "push" });
  grant(stream);
  await settle();
  assert.equal(stream.track.stops, 1);
  assert.equal(app.contexts.length, 0);
  assert.equal(app.run("listener"), null);
});

test("a refused microphone explains where to allow it", async () => {
  const app = handsFree({
    getUserMedia: () => Promise.reject(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" })),
  });
  app.api("onVoiceConfig", { listenMode: "wake" });
  await settle();
  assert.match(app.element("tool-line").textContent, /麦克风被拒绝/);
  assert.equal(app.run("listener"), null);
  assert.equal(app.run("earState"), "off");
});

test("recognition errors are shown at most once a minute", async () => {
  const app = await listening("wake", { transcribe: () => Promise.resolve({ error: "模型没下载" }) });
  await mumble(app);
  assert.match(app.element("tool-line").textContent, /识别出错：模型没下载/);
  app.element("tool-line").textContent = "";
  await mumble(app);
  assert.equal(app.element("tool-line").textContent, "");
  await feed(app, 0, 600);
  await mumble(app);
  assert.match(app.element("tool-line").textContent, /模型没下载/);
});
