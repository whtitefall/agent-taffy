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

function recordingWithPrefix() {
  const samples = new Float32Array(16000 * 3);
  // A meaningful prefix before an early keyword (inside the 1.2s wake window).
  for (const [start, end] of [[0.1, 0.65], [0.8, 1.15], [1.4, 1.9]]) {
    for (let i = Math.round(start * 16000); i < Math.round(end * 16000); i++) samples[i] = 0.2 * Math.sin(i / 3);
  }
  return { samples, sampleRate: 16000, wav: encodeWav(samples, 16000) };
}
const earlyMention = { keyword: "塔菲", startSeconds: 0.8, endSeconds: 1.23 };

test("meaningful speech before an early keyword keeps a background mention out of the wake route", async () => {
  for (const quiet of [false, true]) {
  const input = recordingWithPrefix();
  if (quiet) {
    input.samples = input.samples.map((sample, i) => sample ? 0.008 * Math.sin(i / 3) : 0);
    input.wav = encodeWav(input.samples, input.sampleRate);
  }
  const calls = [];
  const result = await transcribeWithWake(input, {
    async transcribe(actual) {
      calls.push(actual);
      return actual === input ? "我觉得塔菲很可爱。" : "我觉得";
    },
  }, { detect: async () => earlyMention });
  assert.deepEqual(result, { text: "我觉得塔菲很可爱。" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].samples.length, Math.floor((0.8 - 0.08) * input.sampleRate));
  assert.equal(calls[1], input);
  }
});

test("a greeting and punctuation before an early acoustic name still allow the command", async () => {
  const input = recordingWithPrefix();
  const calls = [];
  const result = await transcribeWithWake(input, {
    async transcribe(actual) {
      calls.push(actual);
      return calls.length === 1 ? "嘿，你好！" : "现在几点了？";
    },
  }, { detect: async () => earlyMention });
  assert.deepEqual(result, { text: "现在几点了？", wakeWord: "塔菲" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].samples.length, input.samples.length - Math.ceil(1.23 * input.sampleRate));
});

test("leading silence and a short first-phone margin do not require prefix ASR", async () => {
  const samples = new Float32Array(16000 * 2);
  for (let i = 9600; i < 15200; i++) samples[i] = 0.2 * Math.sin(i / 3);
  const input = { samples, sampleRate: 16000, wav: encodeWav(samples, 16000) };
  const result = await transcribeWithWake(input, {
    transcribe() { throw new Error("Silence and the short first-phone fragment must not invoke ASR"); },
  }, { detect: async () => ({ keyword: "塔菲", startSeconds: 0.8, endSeconds: 1.03 }) });
  assert.deepEqual(result, { text: "", wakeWord: "塔菲" });
});

test("manual and always-listen input preserve the full recording", async () => {
  const input = recording(true);
  assert.deepEqual(await transcribeWithWake(input, {
    async transcribe(actual) { assert.equal(actual, input); return "普通语音输入"; },
  }), { text: "普通语音输入" });
});
