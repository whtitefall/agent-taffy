// Replay a local microphone WAV through the real acoustic detector and renderer.
// No microphone capture, Claude request or configuration changes occur here.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createStt, encodeWav } from "../dist/stt/index.js";
import { createWakeDetector } from "../dist/stt/wake.js";
import { transcribeWithWake } from "../dist/stt/wake-input.js";
import { createRenderer, portMessage, settle } from "../tests/helpers/renderer-harness.mjs";

const { values } = parseArgs({ options: {
  file: { type: "string" }, expect: { type: "string", default: "wake" },
} });
assert.ok(values.file, "请传入 --file <本地 PCM16 单声道 WAV 路径>");
assert.ok(["wake", "ignore"].includes(values.expect), "--expect 为 wake 或 ignore");
const baseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "agent-taffy");
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
const file = path.resolve(values.file);
const wav = await readFile(file);
assert.equal(wav.readUInt16LE(20), 1, "输入应为 PCM WAV");
assert.equal(wav.readUInt16LE(22), 1, "输入应为单声道 WAV");
assert.equal(wav.readUInt16LE(34), 16, "输入应为 PCM16 WAV");
const input = sherpa.readWave(file);
const stt = createStt({ provider: "sensevoice", language: "zh" }, { baseDir, dataDir });
const detector = createWakeDetector({ dataDir, onStatus: console.log });
const started = performance.now();
const results = [];
const pending = [];
const app = createRenderer({ transcribe: () => {
  const { samples, rate } = app.calls.transcribe.at(-1);
  const task = transcribeWithWake({ samples, sampleRate: rate, wav: encodeWav(samples, rate) }, stt, detector)
    .then((result) => { results.push(result); return result; });
  pending.push(task);
  return task;
} });
try {
  app.api("onVoiceConfig", { listenMode: "wake", wakeWords: ["塔菲"] });
  await settle();
  app.run(`listener.sampleRate = ${input.sampleRate}`);
  async function feed(samples) {
    const size = Math.round(input.sampleRate / 10);
    for (let at = 0; at < samples.length; at += size) {
      const chunk = samples.slice(at, at + size);
      await app.advance(chunk.length / input.sampleRate * 1000);
      app.run("listener.node").port.onmessage(portMessage(chunk));
    }
  }
  await feed(new Float32Array(Math.round(input.sampleRate * 0.3)));
  await feed(input.samples);
  await feed(new Float32Array(Math.round(input.sampleRate * 1.4)));
  await Promise.all(pending);
  await settle();
  const woke = app.calls.showPet > 0;
  console.log(JSON.stringify({ file, results, segments: app.calls.transcribe.length, woke, sent: app.calls.sent,
    elapsedMs: Math.round(performance.now() - started) }, null, 2));
  if (values.expect === "wake") {
    assert.ok(results.some((result) => result.wakeWord === "塔菲"), "声音关键词没有检测到‘塔菲’");
    assert.equal(woke, true, "检测结果没有唤起桌宠");
  } else assert.equal(woke, false, "普通话语不应唤醒桌宠");
  console.log("本地声音唤醒回放检查通过。");
} finally { app.event("beforeunload"); }
