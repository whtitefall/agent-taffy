import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createStt } from "../dist/stt/index.js";

const baseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Strip punctuation and spacing only; preserve the original expected text. */
export function normalizeTranscript(text) {
  return text.replace(/[\p{P}\p{Z}\s]/gu, "");
}

export function compareTranscripts(expected, recognized) {
  const normalizedExpected = normalizeTranscript(expected);
  const normalizedRecognized = normalizeTranscript(recognized);
  const reference = Array.from(normalizedExpected);
  const hypothesis = Array.from(normalizedRecognized);
  if (!reference.length) throw new Error("预期文本去除标点和空白后不能为空");
  let previous = Array.from({ length: hypothesis.length + 1 }, (_, index) => index);
  for (let i = 1; i <= reference.length; i++) {
    const current = [i];
    for (let j = 1; j <= hypothesis.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (reference[i - 1] === hypothesis[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  const distance = previous[hypothesis.length];
  return {
    normalized_expected: normalizedExpected,
    normalized_recognized: normalizedRecognized,
    reference_characters: reference.length,
    recognized_characters: hypothesis.length,
    edit_distance: distance,
    cer: distance / reference.length,
    exact_match: expected === recognized,
    normalized_exact_match: distance === 0,
  };
}

/** Decode RIFF chunks, retaining the source rate for sherpa's native resampler. */
export function decodePcm16Wav(wav) {
  if (wav.length < 12 || wav.length > 64 * 1024 * 1024
    || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("输入必须是小于 64 MiB 的 RIFF PCM16 WAV");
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
  if (!format || !data?.length || format.encoding !== 1 || format.bits !== 16 || format.channels !== 1 || !format.sampleRate) {
    throw new Error("音频必须包含非空的单声道 16 位 PCM 数据");
  }
  if (data.length % 2) throw new Error("WAV 采样帧不完整");
  const samples = new Float32Array(data.length / 2);
  for (let index = 0; index < samples.length; index++) samples[index] = data.readInt16LE(index * 2) / 32768;
  return { samples, sampleRate: format.sampleRate, wav };
}

function summarize(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.service, row.text_id]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map((group) => {
    const completed = group.filter((row) => !row.error);
    const characters = completed.reduce((total, row) => total + row.reference_characters, 0);
    const edits = completed.reduce((total, row) => total + row.edit_distance, 0);
    return {
      service: group[0].service, text_id: group[0].text_id,
      recordings: group.length, completed: completed.length, failed: group.length - completed.length,
      exact_matches: completed.filter((row) => row.exact_match).length,
      normalized_exact_matches: completed.filter((row) => row.normalized_exact_match).length,
      reference_characters: characters, edit_distance: edits,
      micro_cer: characters ? edits / characters : null,
      mean_cer: completed.length ? completed.reduce((total, row) => total + row.cer, 0) / completed.length : null,
    };
  });
}

/** A single provider instance reuses the loaded SenseVoice model for every WAV. */
export async function transcribeComparison(manifestPath, { all = false, modelDir } = {}, createProvider = createStt) {
  const sourcePath = path.resolve(manifestPath);
  const directory = path.dirname(sourcePath);
  const manifest = JSON.parse(await readFile(sourcePath, "utf8"));
  if (!Array.isArray(manifest.texts) || !Array.isArray(manifest.measurements)) {
    throw new Error("基准结果必须包含 texts 和 measurements 数组");
  }
  const texts = new Map();
  for (const entry of manifest.texts) {
    if (typeof entry.id !== "string" || typeof entry.text !== "string" || texts.has(entry.id)) {
      throw new Error("基准结果的文本 id 必须唯一，且必须包含原始 text");
    }
    texts.set(entry.id, entry.text);
  }
  const measurements = manifest.measurements.filter((entry) => all || entry.text_id === "short");
  if (!measurements.length) throw new Error("没有找到待识别的测量音频；默认只处理 short，--all 处理全部文本");
  for (const entry of measurements) {
    if (typeof entry.service !== "string" || !texts.has(entry.text_id)
      || typeof entry.wav_path !== "string" || path.extname(entry.wav_path).toLowerCase() !== ".wav") {
      throw new Error("每条 measurements 必须包含 service、有效 text_id 和 wav_path");
    }
    compareTranscripts(texts.get(entry.text_id), "");
  }
  const dataDir = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "agent-taffy");
  const stt = createProvider({ provider: "sensevoice", language: "zh", ...(modelDir ? { modelDir: path.resolve(modelDir) } : {}) }, {
    baseDir, dataDir, onStatus: (message) => console.error(message),
  });
  const output = {
    status: "running", benchmark_results: sourcePath,
    generated_at_utc: new Date().toISOString(), scope: all ? "all_measurements" : "short_measurements",
    recognizer: "SenseVoice Small / sherpa-onnx CPU / zh",
    normalization: "Remove Unicode punctuation, separators and whitespace; retain case and all other characters. CER = Levenshtein character edits / expected character count.",
    interpretation: "ASR is only a pronunciation/intelligibility reference, not a subjective audio-quality score. Recognition errors may come from SenseVoice itself. Expected text is copied unchanged from the benchmark manifest.",
    wav_location: "Read WAV file names in the same directory as the benchmark results, allowing the complete comparison directory to be relocated.",
    records: [], summary: [],
  };
  for (const [index, entry] of measurements.entries()) {
    const wavPath = path.join(directory, path.basename(entry.wav_path));
    const record = { service: entry.service, text_id: entry.text_id, run: entry.run,
      wav_path: wavPath, expected: texts.get(entry.text_id) };
    console.error(`Recognize ${index + 1}/${measurements.length}: ${entry.service}/${entry.text_id}/${entry.run}`);
    try {
      const input = decodePcm16Wav(await readFile(wavPath));
      const started = performance.now();
      const recognized = await stt.transcribe(input);
      if (typeof recognized !== "string") throw new Error("SenseVoice 没有返回文字字符串");
      Object.assign(record, {
        sample_rate: input.sampleRate, audio_seconds: input.samples.length / input.sampleRate,
        recognition_seconds: (performance.now() - started) / 1000,
        recognized, ...compareTranscripts(record.expected, recognized),
      });
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error);
    }
    output.records.push(record);
  }
  output.summary = summarize(output.records);
  output.status = output.records.some((record) => record.error) ? "partial" : "ok";
  output.output_path = path.join(directory, "asr-results.json");
  await writeFile(output.output_path, JSON.stringify(output, null, 2), "utf8");
  return output;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { all: { type: "boolean", default: false }, "model-dir": { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) {
    console.log("Usage: node scripts/transcribe-comparison.mjs <benchmark-results.json> [--all] [--model-dir <SenseVoice directory>]");
    return;
  }
  if (positionals.length !== 1) throw new Error("请提供一个 benchmark results.json 路径；可用 --all 识别长句");
  const result = await transcribeComparison(positionals[0], { all: values.all, modelDir: values["model-dir"] });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "ok") process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(`ASR comparison failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
