import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { ensureModelFiles, type ModelFile } from "./model.js";

// Byte-identical official sherpa-onnx zh-en 3M 2025-12-20 chunk-16 graphs.
// Mirror metadata and original checksums are pinned; models stay in app data.
export const WAKE_MODEL_DIRNAME = "kws-zipformer-zh-en-3m-2025-12-20";
export const WAKE_MODEL_BASE_URL = "https://huggingface.co/openEuler/sherpa-kws/resolve/b73da3087e40072f6251351acd5f54a8c563bd11/assets";
const GRAPH_FILES: ModelFile[] = [
  { name: "encoder.onnx", size: 11976272, sha256: "540ff509ed89bd22afe04bf7049a54bb1c95c6d8a18742ea9691910cdb5f859e" },
  { name: "decoder.onnx", size: 759829, sha256: "63a22dd60f40fff082ac3e09afa507f6787da36df76ded2fbe145fa233e22c21" },
  { name: "joiner.onnx", size: 338154, sha256: "76f7a24ed0c08633af14b2ee377f747af880d3b65eeba2cd3f31f3380fb73e8d" },
];
const TOKEN_FILES: ModelFile[] = [
  { name: "tokens.txt", size: 1928, sha256: "2d3f32311f9b692b964da3c90e830258d3e78e013cb0c992dbfb15cd5a1a71b0" },
];

export interface WakeInput { samples: Float32Array; sampleRate: number }
export interface WakeResult { keyword: string; startSeconds: number; endSeconds: number }
export interface WakeDetector {
  detect(input: WakeInput): Promise<WakeResult | null>;
  warmup(): Promise<void>;
}
interface Stream {
  acceptWaveform(input: WakeInput): void;
  inputFinished(): void;
}
interface NativeSpotter {
  createStream(): Stream;
  isReady(stream: Stream): boolean;
  decode(stream: Stream): void;
  getResult(stream: Stream): { keyword?: string; start_time?: number; timestamps?: number[] };
}
const models = new Map<string, Promise<NativeSpotter>>();

async function verifyFiles(dir: string, files: ModelFile[]) {
  for (const file of files) {
    const filename = path.join(dir, file.name);
    if (fs.statSync(filename).size !== file.size) throw new Error(`唤醒模型 ${file.name} 大小校验失败`);
    const hash = createHash("sha256");
    for await (const data of fs.createReadStream(filename)) hash.update(data);
    if (hash.digest("hex") !== file.sha256) throw new Error(`唤醒模型 ${file.name} SHA256 校验失败`);
  }
}

export function createWakeDetector(env: { dataDir: string; onStatus?: (message: string) => void }): WakeDetector {
  const dir = path.join(env.dataDir, "models", WAKE_MODEL_DIRNAME);
  function load() {
    let pending = models.get(dir);
    if (!pending) {
      pending = (async () => {
        await mkdir(dir, { recursive: true });
        const report = (message: string) => env.onStatus?.(message.replaceAll("识别模型", "塔菲唤醒模型"));
        await ensureModelFiles(dir, GRAPH_FILES, `${WAKE_MODEL_BASE_URL}/onnx`, report);
        await ensureModelFiles(dir, TOKEN_FILES, WAKE_MODEL_BASE_URL, report);
        await verifyFiles(dir, [...GRAPH_FILES, ...TOKEN_FILES]);
        const keywordsFile = path.join(dir, "taffy-keywords.txt");
        // Acoustic initials/finals with tones, independent of SenseVoice text.
        await writeFile(keywordsFile, "t ǎ f ēi @塔菲\n", "utf8");
        const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as {
          KeywordSpotter: new (config: unknown) => NativeSpotter;
        };
        return new sherpa.KeywordSpotter({
          featConfig: { sampleRate: 16000, featureDim: 80 },
          modelConfig: {
            transducer: Object.fromEntries(GRAPH_FILES.map((file) => [file.name.split(".")[0], path.join(dir, file.name)])),
            tokens: path.join(dir, "tokens.txt"), numThreads: 2, provider: "cpu", debug: 0,
          },
          // Short proper names need enough beam paths to survive the decoder's
          // preference for common words. Two blanks also separate a completed call.
          maxActivePaths: 8, numTrailingBlanks: 2, keywordsScore: 1, keywordsThreshold: 0.25, keywordsFile,
        });
      })();
      models.set(dir, pending);
      pending.catch(() => { if (models.get(dir) === pending) models.delete(dir); });
    }
    return pending;
  }

  return {
    async warmup() { await load(); },
    async detect({ samples, sampleRate }) {
      if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000 ||
          !samples.length || samples.length > sampleRate * 120 || samples.some((sample) => !Number.isFinite(sample))) {
        throw new Error("唤醒检测需要有效的单声道 PCM 音频");
      }
      const model = await load();
      const stream = model.createStream();
      // A call must open the utterance. Search its prefix with enough following
      // context, rather than detecting later mentions in a long conversation.
      const prefix = samples.subarray(0, Math.round(sampleRate * 2.4));
      stream.acceptWaveform({ samples: prefix, sampleRate });
      // Upstream's wave-file example pads 0.66s before inputFinished().
      stream.acceptWaveform({ samples: new Float32Array(Math.ceil(sampleRate * 0.66)), sampleRate });
      stream.inputFinished();
      let decoded = 0;
      while (model.isReady(stream)) {
        model.decode(stream);
        const result = model.getResult(stream);
        if (result.keyword === "塔菲" && result.timestamps?.length) {
          const start = result.start_time || 0;
          return {
            keyword: "塔菲",
            startSeconds: start + result.timestamps[0]!,
            // Token times mark decoder emission, not forced-alignment boundaries.
            // Retain a short 80ms margin after the final vowel when cropping.
            endSeconds: Math.min(prefix.length / sampleRate, start + result.timestamps.at(-1)! + 0.08),
          };
        }
        if (++decoded % 4 === 0) await setImmediate();
      }
      return null;
    },
  };
}
