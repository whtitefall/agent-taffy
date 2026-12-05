import assert from "node:assert/strict";
import test from "node:test";
import { withReadiness } from "../dist/tts/ready.js";

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const audio = { audio: Buffer.from("RIFF"), mime: "audio/wav" };

test("concurrent utterances share startup and cannot synthesize before readiness", async () => {
  const startup = deferred();
  const synthesized = [];
  let starts = 0;
  const tts = withReadiness({ async synthesize(text) { synthesized.push(text); return audio; } },
    () => { starts++; return startup.promise; });
  const first = tts.synthesize("第一句");
  const second = tts.synthesize("第二句");
  assert.equal(starts, 1);
  assert.deepEqual(synthesized, []);
  startup.resolve();
  assert.deepEqual(await Promise.all([first, second]), [audio, audio]);
  assert.deepEqual(synthesized, ["第一句", "第二句"]);
});

test("a canceled waiter does not cancel startup or another utterance", async () => {
  const startup = deferred();
  const synthesized = [];
  let starts = 0;
  const tts = withReadiness({ async synthesize(text) { synthesized.push(text); return audio; } },
    () => { starts++; return startup.promise; });
  const controller = new AbortController();
  const reason = new Error("停止旧回复");
  const canceled = assert.rejects(tts.synthesize("旧回复", controller.signal), (error) => error === reason);
  const survivor = tts.synthesize("新回复");
  controller.abort(reason);
  await canceled;
  assert.equal(starts, 1);
  assert.deepEqual(synthesized, []);
  startup.resolve();
  assert.equal(await survivor, audio);
  assert.deepEqual(synthesized, ["新回复"]);
});

test("already canceled speech never starts readiness or synthesis", async () => {
  let touched = 0;
  const tts = withReadiness({ async synthesize() { touched++; return audio; } },
    async () => { touched++; });
  const controller = new AbortController();
  const reason = new Error("已取消");
  controller.abort(reason);
  await assert.rejects(tts.synthesize("不该启动", controller.signal), (error) => error === reason);
  assert.equal(touched, 0);
});

test("canceled speech discards an eventual result from a provider ignoring its signal", async () => {
  const synthesis = deferred();
  let active;
  const tts = withReadiness({ synthesize(_text, signal) { active = signal; return synthesis.promise; } }, async () => {});
  const controller = new AbortController();
  const reason = new Error("停止生成");
  const pending = tts.synthesize("旧回复", controller.signal);
  const rejected = assert.rejects(pending, (error) => error === reason);
  await settle();
  assert.ok(active);
  controller.abort(reason);
  await rejected;
  assert.equal(active.aborted, true);
  synthesis.resolve(audio);
  await settle();
});

test("disposing is idempotent and rejects queued and future speech", async () => {
  const startup = deferred();
  let disposals = 0, synthesized = 0, starts = 0;
  const tts = withReadiness({
    async synthesize() { synthesized++; return audio; },
    dispose() { disposals++; },
  }, () => { starts++; return startup.promise; });
  const rejected = assert.rejects(tts.synthesize("排队中的旧回复"), { name: "AbortError" });
  tts.dispose();
  tts.dispose();
  await rejected;
  startup.resolve();
  await settle();
  await assert.rejects(tts.synthesize("已卸载"), { name: "AbortError" });
  assert.equal(disposals, 1);
  assert.equal(starts, 1);
  assert.equal(synthesized, 0);
});

test("reload isolates old readiness completion from the replacement provider", async () => {
  const oldStartup = deferred(), newStartup = deferred();
  const synthesized = [];
  const old = withReadiness({ async synthesize(text) { synthesized.push(`old:${text}`); return audio; } }, () => oldStartup.promise);
  const replacement = withReadiness({ async synthesize(text) { synthesized.push(`new:${text}`); return audio; } }, () => newStartup.promise);
  const canceled = assert.rejects(old.synthesize("不再朗读"), { name: "AbortError" });
  old.dispose();
  const current = replacement.synthesize("新配置的回复");
  oldStartup.resolve();
  await canceled;
  await settle();
  assert.deepEqual(synthesized, []);
  newStartup.resolve();
  assert.equal(await current, audio);
  assert.deepEqual(synthesized, ["new:新配置的回复"]);
});

test("startup failure is reported and a later utterance can retry", async () => {
  let starts = 0, synthesized = 0;
  const failure = new Error("模型加载失败");
  const tts = withReadiness({ async synthesize() { synthesized++; return audio; } }, () => {
    if (++starts === 1) return Promise.reject(failure);
    return Promise.resolve();
  });
  await assert.rejects(tts.synthesize("第一次"), (error) => error === failure);
  assert.equal(synthesized, 0);
  assert.equal(await tts.synthesize("重试"), audio);
  assert.equal(starts, 2);
  assert.equal(synthesized, 1);
});

test("a shared startup rejection is consumed after its only waiter aborts", async () => {
  const startup = deferred();
  let starts = 0;
  const tts = withReadiness({ async synthesize() { return audio; } }, () => {
    if (++starts === 1) return startup.promise;
    return Promise.resolve();
  });
  const controller = new AbortController();
  const rejected = assert.rejects(tts.synthesize("已取消", controller.signal), { name: "AbortError" });
  controller.abort();
  await rejected;
  startup.reject(new Error("取消之后后台启动才失败"));
  await settle();
  assert.equal(await tts.synthesize("重新启动"), audio);
  assert.equal(starts, 2);
});
