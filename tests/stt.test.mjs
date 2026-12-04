import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { access, mkdtemp, rm, rmdir } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../dist/stt/index.js";
import { ensureModelFiles, findSenseVoice } from "../dist/stt/model.js";

async function temporaryModelDir(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agent-taffy-stt-test-"));
  t.after(async () => {
    for (const name of ["tokens.txt", "model.int8.onnx", "tokens.txt.part", "model.int8.onnx.part"]) {
      await rm(path.join(directory, name), { force: true });
    }
    await rmdir(directory);
  });
  return directory;
}

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test("recorded samples become mono PCM16 WAV at the original sample rate", () => {
  const samples = Float32Array.from([-2, -0.5, 0, 0.5, 2]);
  const wav = encodeWav(samples, 16000);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(4) + 8, wav.length);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), samples.length * 2);
  assert.deepEqual(Array.from({ length: samples.length }, (_, index) => wav.readInt16LE(44 + index * 2)), [-32768, -16384, 0, 16384, 32767]);
});

test("model downloads are verified before being exposed and reused without another request", async (t) => {
  const directory = await temporaryModelDir(t);
  const contents = { "tokens.txt": Buffer.from("中 1\n"), "model.int8.onnx": Buffer.from("test model payload") };
  const files = Object.entries(contents).map(([name, bytes]) => ({
    name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
  let requests = 0;
  const baseUrl = await serve(t, (request, response) => {
    requests++;
    response.end(contents[request.url.slice(1)]);
  });
  assert.equal(findSenseVoice(directory), null);
  await ensureModelFiles(directory, files, baseUrl);
  assert.deepEqual(findSenseVoice(directory), {
    model: path.join(directory, "model.int8.onnx"), tokens: path.join(directory, "tokens.txt"),
  });
  await ensureModelFiles(directory, files, baseUrl);
  assert.equal(requests, 2);
});

test("failed model checksums leave no published model or partial file and allow retry", async (t) => {
  const directory = await temporaryModelDir(t);
  const bytes = Buffer.from("model bytes");
  const baseUrl = await serve(t, (_request, response) => response.end(bytes));
  const file = { name: "model.int8.onnx", size: bytes.length, sha256: "0".repeat(64) };
  await assert.rejects(ensureModelFiles(directory, [file], baseUrl), /校验失败/);
  await assert.rejects(access(path.join(directory, file.name)), { code: "ENOENT" });
  await assert.rejects(access(path.join(directory, `${file.name}.part`)), { code: "ENOENT" });
  file.sha256 = createHash("sha256").update(bytes).digest("hex");
  await ensureModelFiles(directory, [file], baseUrl);
  await access(path.join(directory, file.name));
});
