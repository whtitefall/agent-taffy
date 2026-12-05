// Real local Taffy -> SenseVoice -> renderer always-listen route -> Taffy reply.
// The renderer's microphone, clock and Audio element are simulated; no microphone,
// Claude request or configuration write occurs. --url overrides the configured TTS URL.
// Wake-word matching has separate unit coverage: this check avoids judging a proper
// name using TTS-generated speech, which SenseVoice may spell as ordinary words.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createStt, encodeWav } from "../dist/stt/index.js";
import { createTts } from "../dist/tts/index.js";
import { DEFAULT_LOCAL_TTS } from "../dist/tts/config.js";
import { createRenderer, portMessage, settle } from "../tests/helpers/renderer-harness.mjs";

const { values } = parseArgs({ options: { url: { type: "string" }, "model-dir": { type: "string" } } });
const baseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "agent-taffy");
const requestText = "今天天气很好，我们一起出去散步吧。";
const replyText = "好呀，我们一起出去散步吧。";
const normalize = (text) => text.replace(/[\p{P}\p{Z}\s]/gu, "").toLowerCase();
let tts;
let app;

function decodeWav(wav) {
  assert.equal(wav.toString("ascii", 0, 4), "RIFF", "Taffy must return RIFF WAV");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE", "Taffy must return RIFF WAV");
  let rate, data;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const name = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4), start = offset + 8;
    assert.ok(start + size <= wav.length, "Truncated WAV");
    if (name === "fmt ") {
      assert.ok(size >= 16, "Missing PCM format");
      assert.equal(wav.readUInt16LE(start), 1, "Expected PCM");
      assert.equal(wav.readUInt16LE(start + 2), 1, "Expected mono audio");
      assert.equal(wav.readUInt16LE(start + 14), 16, "Expected PCM16");
      rate = wav.readUInt32LE(start + 4);
    } else if (name === "data") data = wav.subarray(start, start + size);
    offset = start + size + (size & 1);
  }
  assert.ok(rate >= 8000 && rate <= 48000 && data?.length && data.length % 2 === 0, "Invalid PCM16 audio");
  const samples = Float32Array.from({ length: data.length / 2 }, (_, i) => data.readInt16LE(i * 2) / 32768);
  assert.ok(samples.some((sample) => Math.abs(sample) > 0.015), "Taffy returned silent audio");
  return { samples, sampleRate: rate };
}

// Microphone AudioContexts request 16 kHz. Resample the generated WAV to that rate
// before feeding the real renderer VAD; SenseVoice receives its actual captured PCM.
function resample({ samples, sampleRate }) {
  if (sampleRate === 16000) return samples;
  const output = new Float32Array(Math.round(samples.length * 16000 / sampleRate));
  for (let i = 0; i < output.length; i++) {
    const at = i * sampleRate / 16000, left = Math.floor(at), fraction = at - left;
    output[i] = samples[left] * (1 - fraction) + samples[Math.min(left + 1, samples.length - 1)] * fraction;
  }
  return output;
}

async function feed(samples) {
  for (let start = 0; start < samples.length; start += 1600) {
    const chunk = samples.slice(start, start + 1600);
    await app.advance(chunk.length / 16);
    app.run("listener && listener.node")?.port.onmessage?.(portMessage(chunk));
  }
  await settle();
}
const quiet = (milliseconds) => feed(new Float32Array(milliseconds * 16));

try {
  let settings = {};
  try { settings = JSON.parse(await readFile(path.join(dataDir, "config.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const configured = settings.tts;
  if (!values.url && configured?.provider && configured.provider !== "http") {
    throw new Error("当前语音不是 HTTP 塔菲服务；请用 --url 指定已启动的本地塔菲 /tts 地址");
  }
  const ttsConfig = configured?.provider === "http" ? configured : DEFAULT_LOCAL_TTS;
  const url = new URL(values.url || ttsConfig.url);
  assert.ok(["http:", "https:"].includes(url.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
    "This check only calls a local Taffy service");
  tts = createTts({ ...ttsConfig, url: url.href, fallback: false }, baseDir);
  const stt = createStt({ provider: "sensevoice", language: "zh",
    ...(settings.stt?.modelDir ? { modelDir: settings.stt.modelDir } : {}),
    ...(settings.stt?.numThreads ? { numThreads: settings.stt.numThreads } : {}),
    ...(values["model-dir"] ? { modelDir: values["model-dir"] } : {}),
  }, { baseDir, dataDir, onStatus: (message) => console.log(message) });
  const outputDir = await mkdtemp(path.join(os.tmpdir(), "agent-taffy-hands-free-"));
  async function synthesize(text, filename) {
    const result = await tts.synthesize(text);
    assert.ok(result?.audio.length, "Taffy returned no audio");
    const decoded = decodeWav(result.audio);
    await writeFile(path.join(outputDir, filename), result.audio);
    return { ...result, ...decoded };
  }
  console.log(`本地塔菲服务：${url.origin}${url.pathname}`);
  console.log(`测试音频：${outputDir}`);
  console.log(`原文：${requestText}`);
  const request = await synthesize(requestText, "request.wav");
  const requestPcm = resample(request);
  const recognitions = [];
  let recognized;
  app = createRenderer({ transcribe: () => {
    const { samples, rate } = app.calls.transcribe.at(-1);
    const pending = stt.transcribe({ samples, sampleRate: rate, wav: encodeWav(samples, rate) })
      .then((text) => { recognized = text; return { text }; });
    recognitions.push(pending);
    return pending;
  } });
  app.api("onVoiceConfig", { listenMode: "always", followUpSeconds: 8 });
  await settle();
  await quiet(300);
  await feed(requestPcm);
  await quiet(1400);
  assert.equal(recognitions.length, 1, "Renderer VAD should submit exactly one utterance");
  await recognitions[0];
  await settle();
  console.log(`SenseVoice 识别：${recognized}`);
  assert.equal(normalize(recognized), normalize(requestText), "Recognition differs beyond punctuation");
  assert.deepEqual(app.calls.sent, [recognized], "Always-listen utterance did not reach the agent send route exactly once");
  assert.equal(app.calls.showPet, 1, "Hands-free route did not show the pet");

  // A known local reply replaces Claude. Use the actual synthesis bytes in the
  // normal renderer playback event; the harness records playback without sound.
  app.api("onDone", replyText);
  app.api("onAudioStatus", "正在生成语音…");
  const reply = await synthesize(replyText, "reply.wav");
  await feed(requestPcm);
  await quiet(1400);
  assert.equal(recognitions.length, 1, "Listening must pause while Taffy generates speech");
  app.api("onAudioStatus", null);
  app.api("onAudio", { b64: reply.audio.toString("base64"), mime: reply.mime });
  assert.equal(app.calls.audio.length, 1, "Taffy WAV was not handed to Audio playback");
  assert.equal(app.run("playingSpeech"), true);
  await feed(requestPcm);
  await quiet(1400);
  assert.equal(recognitions.length, 1, "Listening must pause during Taffy playback");
  app.calls.audio[0].end();
  await quiet(800);
  await feed(requestPcm);
  await quiet(1400);
  assert.equal(recognitions.length, 2, "Listening did not resume after playback and echo guard");
  await recognitions[1];
  await settle();
  assert.equal(app.calls.sent.length, 2, "Resumed listening did not send the second request");
  assert.equal(normalize(app.calls.sent[1]), normalize(requestText), "Resumed recognition changed the request");
  console.log("塔菲合成 → SenseVoice → 免按键一直听 → 塔菲回复播放与恢复监听检查成功（无真实麦克风/Claude 请求）。");
} catch (error) {
  console.error(`免按键语音检查失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  app?.event("beforeunload");
  tts?.dispose?.();
}
