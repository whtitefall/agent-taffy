import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

/**
 * SenseVoice Small（FunAudioLLM/SenseVoice），由 sherpa-onnx 转成 ONNX 的 int8 版本。
 * 固定到某个提交，保证下载到的文件和下面的大小、哈希一致。
 */
export const SENSEVOICE_DIRNAME = "sensevoice-zh-en-ja-ko-yue-2024-07-17";
export const SENSEVOICE_BASE_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07";

export interface ModelFile {
  name: string;
  size: number;
  sha256?: string;
}

export const SENSEVOICE_FILES: ModelFile[] = [
  { name: "tokens.txt", size: 315_894 },
  {
    name: "model.int8.onnx",
    size: 239_233_841,
    sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
  },
];

export interface SenseVoicePaths {
  model: string;
  tokens: string;
}

/** 目录里已经有可用的模型就直接返回（也接受手动放进去的 model.onnx） */
export function findSenseVoice(dir: string): SenseVoicePaths | null {
  const tokens = path.join(dir, "tokens.txt");
  if (!fs.existsSync(tokens)) return null;
  for (const name of ["model.int8.onnx", "model.onnx"]) {
    const model = path.join(dir, name);
    if (fs.existsSync(model)) return { model, tokens };
  }
  return null;
}

const MB = 1024 * 1024;

/**
 * 确保模型文件都在；缺的从 baseUrl 下载。
 * 先下载到 .part 文件，校验大小（和 sha256）通过后才改名，所以目录里出现的文件一定是完整的。
 */
export async function ensureModelFiles(
  dir: string,
  files: ModelFile[],
  baseUrl: string,
  onProgress?: (msg: string) => void,
): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  const missing = files.filter((f) => !fs.existsSync(path.join(dir, f.name)));
  if (!missing.length) return;

  const totalBytes = missing.reduce((n, f) => n + f.size, 0);
  let doneBytes = 0;
  let lastReport = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 800) return;
    lastReport = now;
    const pct = Math.floor((doneBytes / totalBytes) * 100);
    onProgress?.(`第一次用语音输入，正在下载识别模型 ${pct}%（共 ${Math.round(totalBytes / MB)}MB，只需下载一次）`);
  };
  report(true);

  for (const f of missing) {
    const url = `${baseUrl.replace(/\/+$/, "")}/${f.name}`;
    const dest = path.join(dir, f.name);
    const part = `${dest}.part`;
    let res: Response;
    try {
      res = await fetch(url, { redirect: "follow" });
    } catch (e) {
      throw new Error(`下载 ${f.name} 失败（${e instanceof Error ? e.message : e}）。网络不通的话，可以手动下载后放进 ${dir}`);
    }
    if (!res.ok || !res.body) throw new Error(`下载 ${f.name} 失败：HTTP ${res.status}（${url}）`);

    const hash = createHash("sha256");
    let got = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        got += chunk.length;
        doneBytes += chunk.length;
        report();
        cb(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), meter, fs.createWriteStream(part));
    } catch (e) {
      fs.rmSync(part, { force: true });
      throw new Error(`下载 ${f.name} 中断：${e instanceof Error ? e.message : e}`);
    }

    const digest = hash.digest("hex");
    if (got !== f.size || (f.sha256 && digest !== f.sha256)) {
      fs.rmSync(part, { force: true });
      throw new Error(`${f.name} 校验失败（大小 ${got}/${f.size}${f.sha256 ? `，sha256 ${digest.slice(0, 12)}…` : ""}），请重试`);
    }
    fs.renameSync(part, dest);
  }
  doneBytes = totalBytes;
  onProgress?.("识别模型下载好了");
}
