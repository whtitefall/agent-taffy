import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createTts } from "../dist/tts/index.js";

const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), Buffer.from([1, 0, 2, 0])]);

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}/tts`;
}

test("HTTP speech sends the JSON template and returns WAV bytes", async (t) => {
  let received;
  const url = await serve(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received = { method: request.method, contentType: request.headers["content-type"], body: JSON.parse(Buffer.concat(chunks).toString()) };
    response.writeHead(200, { "content-type": "audio/wav" });
    response.end(wav);
  });
  const tts = createTts({
    provider: "http", url, fallback: false,
    body: { text: "{text}", voice: "voice-a", speed: 1 },
  });
  const text = '你好，“世界”！\n开始语音测试。';
  const result = await tts.synthesize(text);
  assert.equal(received.method, "POST");
  assert.match(received.contentType, /application\/json/);
  assert.deepEqual(received.body, { text, voice: "voice-a", speed: 1 });
  assert.equal(result.mime, "audio/wav");
  assert.deepEqual(result.audio, wav);
});

test("HTTP speech errors include the local service's detail", async (t) => {
  const url = await serve(t, (_request, response) => {
    response.writeHead(422, { "content-type": "application/json" });
    response.end(JSON.stringify({ detail: "未知的 voice，可用值：voice-a" }));
  });
  const tts = createTts({ provider: "http", url, fallback: false, body: { text: "{text}" } });
  await assert.rejects(tts.synthesize("你好。"), /422.*未知的 voice/);
});

test("HTTP speech can be cancelled while waiting for synthesis", { timeout: 2000 }, async (t) => {
  let received;
  const requestArrived = new Promise((resolve) => { received = resolve; });
  const url = await serve(t, () => { received(); });
  const controller = new AbortController();
  const tts = createTts({ provider: "http", url, fallback: false, timeoutMs: 1000, body: { text: "{text}" } });
  const pending = tts.synthesize("旧回复。", controller.signal);
  const reason = new Error("停止朗读旧回复");
  const rejected = assert.rejects(pending, (error) => error === reason);
  await requestArrived;
  controller.abort(reason);
  await rejected;
});

test("HTTP speech times out when the service stops responding", { timeout: 2000 }, async (t) => {
  const url = await serve(t, () => {});
  const tts = createTts({ provider: "http", url, fallback: false, timeoutMs: 40, body: { text: "{text}" } });
  await assert.rejects(tts.synthesize("你好。"), /超时/);
});

test("HTTP synthesis waits for startup before sending text to the service", async (t) => {
  let release;
  let requests = 0;
  const ready = new Promise((resolve) => { release = resolve; });
  const url = await serve(t, (_request, response) => {
    requests++;
    response.writeHead(200, { "content-type": "audio/wav" });
    response.end(wav);
  });
  const tts = createTts({ provider: "http", url, fallback: false, body: { text: "{text}" } },
    process.cwd(), undefined, () => ready);
  t.after(() => tts.dispose?.());
  const pending = tts.synthesize("等模型就绪再说。");
  await settle();
  assert.equal(requests, 0);
  release();
  assert.deepEqual((await pending).audio, wav);
  assert.equal(requests, 1);
});

test("disposing a queued HTTP provider never starts its configured fallback", async () => {
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const tts = createTts({ provider: "http", url: "http://127.0.0.1:9880/tts", fallback: true },
    process.cwd(), () => { throw new Error("A disposed provider must not invoke fallback"); }, () => ready);
  const pending = tts.synthesize("已经取消的旧回复。");
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await settle();
  tts.dispose();
  await rejected;
  release();
  await assert.rejects(tts.synthesize("卸载后的回复。"), { name: "AbortError" });
});
