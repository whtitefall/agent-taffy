// Use the packaged Electron runtime, not source-tree dependencies.
// Optional second argument: a mono PCM16 WAV for real offline recognition.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const executable = path.resolve(process.argv[2] || "release/win-unpacked/agent-taffy.exe");
if (process.argv.includes("--wake")) assert.ok(process.argv[3] && process.argv[3] !== "--wake", "--wake requires a name-call WAV sample");
const appRoot = path.join(path.dirname(executable), "resources", "app");
for (const name of ["package.json", "dist/main.js", "dist/stt/index.js", "dist/stt/wake.js", "dist/stt/wake-input.js", "src/preload.cjs",
  "dist/memory.js", "dist/memory-tools.js", "dist/desktop/helper.js", "dist/desktop/server.js",
  "dist/greeting.js", "dist/greeting-session.js",
  "renderer/index.html", "renderer/renderer.js", "renderer/pcm-worklet.js",
  "renderer/memory.html", "renderer/memory.js", "renderer/memory.css", "prompts/taffy.md",
  "dist/tts/local-service.js", "dist/tts/ready.js",
  "scripts/start-local-tts.ps1", "scripts/start-taffy-v23.ps1",
  "scripts/taffy-local-server.py", "scripts/taffy-v23-server.py"]) {
  assert.ok(fs.existsSync(path.join(appRoot, name)), `Missing packaged resource: ${name}`);
}
for (const name of ["key.txt", "config.json", ".env", "docs", "tests", "pets"]) {
  assert.ok(!fs.existsSync(path.join(appRoot, name)), `Unexpected private or development resource: ${name}`);
}
assert.deepEqual(fs.readdirSync(path.join(appRoot, "scripts")).sort(), [
  "start-local-tts.ps1", "start-taffy-v23.ps1", "taffy-local-server.py", "taffy-v23-server.py",
].sort(), "Only the four local voice runtime entries may be packaged");

const probe = String.raw`
(async () => {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  const {createRequire} = require('node:module');
  const {pathToFileURL} = require('node:url');
  const {execFileSync} = require('node:child_process');
  const root = process.env.TAFFY_PACKAGED_ROOT;
  const packagedRequire = createRequire(path.join(root, 'package.json'));
  const sherpa = packagedRequire('sherpa-onnx-node');
  assert.equal(typeof sherpa.OfflineRecognizer.createAsync, 'function');
  assert.equal(typeof sherpa.KeywordSpotter, 'function');
  const wake = await import(pathToFileURL(path.join(root, 'dist/stt/wake.js')).href);
  assert.equal(typeof wake.createWakeDetector, 'function');
  const sdk = await import(pathToFileURL(packagedRequire.resolve('@anthropic-ai/claude-agent-sdk')).href);
  assert.equal(typeof sdk.query, 'function');
  const claude = packagedRequire.resolve('@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe');
  const version = execFileSync(claude, ['--version'], {encoding:'utf8', windowsHide:true, timeout:20000}).trim();
  const result = {electron:process.versions.electron, node:process.version, sdk:version, nativeSttLoaded:true};
  const memoryModule = await import(pathToFileURL(path.join(root, 'dist/memory.js')).href);
  const greetingModule = await import(pathToFileURL(path.join(root, 'dist/greeting.js')).href);
  const greetingSession = await import(pathToFileURL(path.join(root, 'dist/greeting-session.js')).href);
  const memoryTools = await import(pathToFileURL(path.join(root, 'dist/memory-tools.js')).href);
  const desktopTools = await import(pathToFileURL(path.join(root, 'dist/desktop/server.js')).href);
  const temporary = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'agent-taffy-package-features-'));
  try {
    const store = new memoryModule.MemoryStore(path.join(temporary, 'memory.json'));
    const greetings = new greetingModule.GreetingStore(path.join(temporary, 'greeting.json'));
    const first = greetings.next();
    const next = greetings.next();
    assert.ok(first.text && next.text && first.text !== next.text);
    const spoken = [];
    const greeting = new greetingSession.OpeningGreetingSession({
      next:() => next, canOffer:() => true, speak:(text) => spoken.push(text), stopSpeech:() => {},
    });
    const offer = greeting.offer();
    assert.ok(greeting.accept(offer.token));
    assert.deepEqual(spoken, [next.text]);
    assert.equal(greeting.accept(offer.token), false);
    result.openingGreetingLoaded = true;
    assert.ok(memoryTools.memoryTools(store).some(tool => tool.name === 'remember'));
    assert.ok(memoryTools.createMemoryServer(store, () => false));
    const backend = {request:async () => {throw new Error('Desktop input is disabled in package verification');}};
    assert.ok(desktopTools.desktopTools(backend).some(tool => tool.name === 'screenshot'));
    assert.ok(desktopTools.createDesktopServer(backend, {isEnabled:() => false}));
    result.featureServersLoaded = true;
  } finally {
    fs.rmSync(path.join(temporary, 'memory.json'), {force:true});
    fs.rmSync(path.join(temporary, 'greeting.json'), {force:true});
    fs.rmdirSync(temporary);
  }
  if (process.env.TAFFY_PACKAGED_SAMPLE) {
    const wav = fs.readFileSync(process.env.TAFFY_PACKAGED_SAMPLE);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    let rate, data;
    for (let offset = 12; offset + 8 <= wav.length;) {
      const type = wav.toString('ascii', offset, offset + 4);
      const size = wav.readUInt32LE(offset + 4), start = offset + 8;
      assert.ok(start + size <= wav.length, 'Truncated WAV');
      if (type === 'fmt ') {
        assert.ok(size >= 16);
        assert.equal(wav.readUInt16LE(start), 1);
        assert.equal(wav.readUInt16LE(start + 2), 1);
        assert.equal(wav.readUInt16LE(start + 14), 16);
        rate = wav.readUInt32LE(start + 4);
      } else if (type === 'data') data = wav.subarray(start, start + size);
      offset = start + size + (size & 1);
    }
    assert.ok(rate && data?.length && data.length % 2 === 0, 'Missing mono PCM16 data');
    const samples = Float32Array.from({length:data.length / 2}, (_, index) => data.readInt16LE(index * 2) / 32768);
    const {createStt} = await import(pathToFileURL(path.join(root, 'dist/stt/index.js')).href);
    const stt = createStt({provider:'sensevoice', language:'zh'}, {
      baseDir:root, dataDir:path.join(process.env.APPDATA, 'agent-taffy')
    });
    result.recognized = await stt.transcribe({samples, sampleRate:rate, wav});
    assert.ok(result.recognized.trim(), 'Packaged recognizer returned empty text');
    if (process.env.TAFFY_PACKAGED_CHECK_WAKE === '1') {
      const {transcribeWithWake} = await import(pathToFileURL(path.join(root, 'dist/stt/wake-input.js')).href);
      const detector = wake.createWakeDetector({dataDir:path.join(process.env.APPDATA, 'agent-taffy')});
      result.wake = await transcribeWithWake({samples, sampleRate:rate, wav}, stt, detector);
      assert.equal(result.wake.wakeWord, '塔菲', 'Packaged acoustic detector did not wake on the sample');
    }
  }
  console.log(JSON.stringify(result, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
`;
const output = execFileSync(executable, ["--eval", probe], {
  cwd: process.env.TEMP || path.dirname(executable),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TAFFY_PACKAGED_ROOT: appRoot,
    TAFFY_PACKAGED_SAMPLE: process.argv[3] ? path.resolve(process.argv[3]) : "",
    TAFFY_PACKAGED_CHECK_WAKE: process.argv.includes("--wake") ? "1" : "0" },
  windowsHide: true, encoding: "utf8", timeout: 120000, maxBuffer: 1024 * 1024,
});
process.stdout.write(output);
