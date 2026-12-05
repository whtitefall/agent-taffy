import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "../dist/stt/index.js";
import { transcribeWithWake } from "../dist/stt/wake-input.js";

function recording(command = false) {
  const samples = new Float32Array(16000 * 2);
  // Wake word at 0.1–0.5s, optional command at 0.8–1.4s, then silence.
  for (let i = 1600; i < 8000; i++) samples[i] = 0.2 * Math.sin(i / 3);
  if (command) for (let i = 12800; i < 22400; i++) samples[i] = 0.1 * Math.sin(i / 4);
  return { samples, sampleRate: 16000, wav: encodeWav(samples, 16000) };
}
const detection = { keyword: "塔菲", startSeconds: 0.1, endSeconds: 0.58 };

test("an acoustic name-only call wakes without asking ASR to spell the name", async () => {
  const result = await transcribeWithWake(recording(), {
    transcribe() { throw new Error("The isolated name must not depend on ASR"); },
  }, { detect: async () => detection });
  assert.deepEqual(result, { text: "", wakeWord: "塔菲" });
});

test("acoustic wake transcribes only the command after the name", async () => {
  const input = recording(true);
  let captured;
  const result = await transcribeWithWake(input, {
    async transcribe(tail) { captured = tail; return "他们在哪里？"; },
  }, { detect: async () => detection });
  assert.deepEqual(result, { text: "他们在哪里？", wakeWord: "塔菲" });
  assert.equal(captured.samples.length, input.samples.length - Math.ceil(0.58 * 16000));
  assert.equal(captured.wav.readUInt32LE(40), captured.samples.length * 2);
  assert.equal(captured.sampleRate, 16000);
});

test("background mentions and no acoustic hit use ordinary transcription without wake metadata", async () => {
  for (const detected of [null, { ...detection, startSeconds: 1.3, endSeconds: 1.7 }]) {
    const input = recording();
    const result = await transcribeWithWake(input, {
      async transcribe(actual) { assert.equal(actual, input); return "他们喜欢塔菲"; },
    }, { detect: async () => detected });
    assert.deepEqual(result, { text: "他们喜欢塔菲" });
  }
});

test("manual and always-listen input preserve the full recording", async () => {
  const input = recording(true);
  assert.deepEqual(await transcribeWithWake(input, {
    async transcribe(actual) { assert.equal(actual, input); return "普通语音输入"; },
  }), { text: "普通语音输入" });
});
