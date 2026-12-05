import assert from "node:assert/strict";
import test from "node:test";
import { createRenderer as renderer } from "./helpers/renderer-harness.mjs";

const audio = { b64: "AAAA", mime: "audio/wav" };
const shown = (app, id) => !app.element(id).hidden;

test("right click on Taffy opens the menu instead of the browser one", () => {
  const app = renderer();
  const e = app.element("pet").dispatch("contextmenu", { button: 2 });
  assert.equal(app.calls.menu, 1);
  assert.equal(e.defaultPrevented, true);
});

test("the close button hides the bubble and input, stops speech and an active recording", async () => {
  const app = renderer();
  app.api("onOpenInput");
  await app.run("startListening()");
  assert.equal(app.run("voiceInputActive()"), true);
  app.click("bubble-close");
  assert.equal(shown(app, "bubble"), false);
  assert.equal(shown(app, "input-row"), false);
  assert.equal(app.run("voiceInputActive()"), false);
  assert.ok(app.calls.speechStops >= 2);
});

test("a reply hides itself after its reading time when nothing holds it", async () => {
  const app = renderer();
  app.run("sendText('今天天气怎么样')");
  app.api("onDelta", "哼哼，今天晴天，适合出门喵！");
  await app.advance(60_000);
  assert.equal(shown(app, "bubble"), true, "still thinking");
  app.api("onDone", "哼哼，今天晴天，适合出门喵！");
  await app.advance(5_000);
  assert.equal(shown(app, "bubble"), true);
  await app.advance(2_000);
  assert.equal(shown(app, "bubble"), false);
});

test("speaking keeps the bubble, then it closes a few seconds after the voice ends", async () => {
  const app = renderer();
  app.run("sendText('你好')");
  app.api("onDone", "本小姐在！");
  app.api("onAudioStatus", "正在生成语音…");
  await app.advance(20_000);
  assert.equal(shown(app, "bubble"), true);
  app.api("onAudioStatus", null);
  app.api("onAudio", audio);
  await app.advance(20_000);
  assert.equal(shown(app, "bubble"), true, "still playing");
  app.calls.audio[0].end();
  await app.advance(3_500);
  assert.equal(shown(app, "bubble"), true);
  await app.advance(1_000);
  assert.equal(shown(app, "bubble"), false);
});

test("closing while she works keeps the rest of that turn quiet until she is called again", async () => {
  const app = renderer();
  app.run("sendText('帮我查一下')");
  app.api("onDelta", "好的，");
  app.click("bubble-close");
  app.api("onTool", "WebSearch: 天气");
  app.api("onDelta", "查到了。");
  app.api("onDone", "好的，查到了。");
  assert.equal(shown(app, "bubble"), false);
  const stops = app.calls.speechStops;
  app.api("onAudioStatus", "正在生成语音…");
  app.api("onAudio", audio);
  assert.equal(app.calls.speechStops, stops + 1, "pending speech is cancelled");
  assert.equal(app.calls.audio.length, 0, "nothing plays");
  assert.equal(shown(app, "voice-line"), false);
  app.api("onOpenInput");
  assert.equal(shown(app, "bubble"), true);
  assert.equal(app.element("bubble-text").textContent, "好的，查到了。");
  app.api("onAudio", audio);
  assert.equal(app.calls.audio.length, 1, "voice works again after she is called");
});

test("an opened empty input waits a while, typed text keeps it, clearing lets it close", async () => {
  const app = renderer();
  app.api("onOpenInput");
  await app.advance(15_000);
  assert.equal(shown(app, "bubble"), true);
  app.element("input").value = "我想想";
  await app.advance(30_000);
  assert.equal(shown(app, "bubble"), true);
  app.element("input").value = "";
  await app.advance(2_000);
  assert.equal(shown(app, "bubble"), false);
  assert.equal(shown(app, "input-row"), false);
});

test("hovering keeps the bubble and leaving closes it shortly after", async () => {
  const app = renderer();
  app.api("onBubble", "新的一天，新的冒险！");
  app.element("bubble").hovered = true;
  await app.advance(30_000);
  assert.equal(shown(app, "bubble"), true);
  app.element("bubble").hovered = false;
  app.element("bubble").dispatch("mouseleave");
  await app.advance(3_100);
  assert.equal(shown(app, "bubble"), false);
});
