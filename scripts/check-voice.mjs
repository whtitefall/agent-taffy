import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createStt } from "../dist/stt/index.js";
import { createTts } from "../dist/tts/index.js";

const { values } = parseArgs({
  options: { file: { type: "string" }, text: { type: "string" }, expect: { type: "string" }, url: { type: "string" }, "model-dir": { type: "string" } },
});
const baseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "agent-taffy");
const text = values.text || "今天天气很好，我们一起出去散步吧。";
let tts;

/** Accept PCM16 RIFF WAV, preserving the input rate for sherpa's native resampler. */
function decodeWav(wav) {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("输入必须是 PCM16 WAV 音频");
  }
  let format;
  let data;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const name = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > wav.length) throw new Error(`WAV 的 ${name} 数据不完整`);
    if (name === "fmt " && size >= 16) {
      format = {
        encoding: wav.readUInt16LE(start), channels: wav.readUInt16LE(start + 2),
        sampleRate: wav.readUInt32LE(start + 4), bits: wav.readUInt16LE(start + 14),
      };
    } else if (name === "data") data = wav.subarray(start, start + size);
    offset = start + size + (size & 1);
  }
  if (!format || !data?.length || format.encoding !== 1 || format.bits !== 16 || !format.channels || !format.sampleRate) {
    throw new Error("WAV 必须包含非空的 16 位 PCM 数据");
  }
  const blockSize = format.channels * 2;
  if (data.length % blockSize) throw new Error("WAV 采样帧不完整");
  const samples = new Float32Array(data.length / blockSize);
  for (let index = 0; index < samples.length; index++) {
    let total = 0;
    for (let channel = 0; channel < format.channels; channel++) total += data.readInt16LE(index * blockSize + channel * 2) / 32768;
    samples[index] = total / format.channels;
  }
  return { samples, sampleRate: format.sampleRate, wav };
}

function normalize(text) {
  return text.replace(/[\p{P}\p{Z}\s]/gu, "").toLowerCase();
}

try {
  let audioPath = values.file && path.resolve(values.file);
  let wav;
  if (audioPath) {
    wav = await readFile(audioPath);
  } else {
    const url = values.url || process.env.TAFFY_TTS_URL || "http://127.0.0.1:9880/tts";
    tts = createTts({ provider: "http", url, body: { text: "{text}" }, timeoutMs: 120000, fallback: false }, baseDir);
    console.log(`本地语音合成：${url}`);
    console.log(`原文：${text}`);
    const result = await tts.synthesize(text);
    if (!result?.audio.length) throw new Error("本地模型未返回音频");
    wav = result.audio;
    audioPath = path.join(await mkdtemp(path.join(os.tmpdir(), "agent-taffy-voice-")), "speech.wav");
    await writeFile(audioPath, wav);
  }
  const input = decodeWav(wav);
  console.log(`音频：${audioPath}（${input.sampleRate} Hz，${(input.samples.length / input.sampleRate).toFixed(2)} 秒）`);
  const stt = createStt({ provider: "sensevoice", language: "zh", ...(values["model-dir"] ? { modelDir: values["model-dir"] } : {}) }, {
    baseDir, dataDir, onStatus: (message) => console.log(message),
  });
  const started = performance.now();
  const recognized = await stt.transcribe(input);
  if (!recognized) throw new Error("SenseVoice 返回了空文字");
  console.log(`识别文字：${recognized}`);
  console.log(`识别耗时：${((performance.now() - started) / 1000).toFixed(2)} 秒（首次包含模型下载与加载）`);
  const expected = values.expect || (!values.file ? text : undefined);
  if (expected && normalize(recognized) !== normalize(expected)) {
    throw new Error(`识别结果与预期不一致。预期：${expected}`);
  }
  console.log(values.file ? "SenseVoice 离线识别检查成功。" : "Taffy 本地合成 → SenseVoice 离线识别检查成功。");
} catch (error) {
  console.error(`语音检查失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  tts?.dispose?.();
}
