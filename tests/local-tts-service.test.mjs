import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { LocalTaffyServiceManager } from "../dist/tts/local-service.js";

const baseDir = path.join(os.tmpdir(), "Taffy installed app", "resources", "app");
const localAppData = path.join(os.tmpdir(), "Taffy user data");
const original = { provider: "http", url: "http://127.0.0.1:9880/tts" };
const explicit = (version, port = 9880, fields = {}) => ({
  provider: "http", url: `http://127.0.0.1:${port}/tts`, localService: { version, ...fields },
});
const health = (fields = {}) => ({
  service: "agent-taffy-tts", ready: true, sample_rate: 44100, device: "cuda:0", ...fields,
});

function harness(overrides = {}) {
  const calls = { probes: [], spawns: [], files: [] };
  const state = { health: null, onSpawn: null };
  const manager = new LocalTaffyServiceManager({
    baseDir, localAppData, platform: "win32", timeoutMs: 1000, pollIntervalMs: 1,
    existsSync: (file) => { calls.files.push(file); return true; },
    probeHealth: async (url) => { calls.probes.push(url); return state.health; },
    spawn: (command, args, options) => {
      const child = new EventEmitter();
      Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), kills: 0 });
      child.kill = () => { child.kills++; child.emit("close", null); return true; };
      calls.spawns.push({ command, args, options, child });
      queueMicrotask(() => {
        if (state.onSpawn) state.onSpawn(child);
        else { state.health = health(); child.emit("close", 0); }
      });
      return child;
    },
    ...overrides,
  });
  return { manager, calls, state };
}

test("automatic plans are restricted to the default local HTTP endpoint", async () => {
  const { manager, calls } = harness();
  for (const cfg of [
    { provider: "none" }, { provider: "edge" }, { provider: "module", path: "voice.mjs" },
    { ...original, localService: false },
    { ...original, url: "https://127.0.0.1:9880/tts" },
    { ...original, url: "http://example.com:9880/tts", localService: { version: "original" } },
    { ...original, url: "http://[::1]:9880/tts" },
    { ...original, url: "http://127.0.0.1:9880/other" },
    { ...original, url: "http://127.0.0.1:9881/tts" },
    { ...original, url: "http://127.0.0.1:9990/tts" },
    { ...original, url: "invalid" },
  ]) {
    assert.equal(manager.plan(cfg), null);
    await manager.ensure(cfg);
  }
  assert.equal(calls.probes.length, 0);
  assert.equal(calls.spawns.length, 0);
  const local = manager.plan({ ...original, url: "http://localhost:9880/tts" });
  assert.equal(local.version, "original");
  assert.equal(local.healthUrl, "http://127.0.0.1:9880/health");
  assert.equal(harness({ platform: "linux" }).manager.plan(original), null);
});

test("explicit profiles retain the selected version, port, directory and device", () => {
  const { manager } = harness();
  const custom = path.join(localAppData, "custom model with spaces");
  const legacy = manager.plan(explicit("original", 9881, { dataDir: custom, device: "cpu" }));
  assert.deepEqual(legacy, {
    version: "original", dataDir: custom, port: 9881, device: "cpu",
    scriptPath: path.join(baseDir, "scripts", "start-local-tts.ps1"), healthUrl: "http://127.0.0.1:9881/health",
  });
  const newer = manager.plan(explicit("2.3", 9900));
  assert.equal(newer.dataDir, path.join(localAppData, "agent-taffy", "tts-v23"));
  assert.equal(newer.scriptPath, path.join(baseDir, "scripts", "start-taffy-v23.ps1"));
});

test("a healthy matching service is reused without requiring files or launching a process", async () => {
  const { manager, calls, state } = harness();
  state.health = health();
  await manager.ensure(original);
  await manager.ensure(original);
  assert.equal(calls.probes.length, 2, "successful readiness is reprobed on later requests");
  assert.equal(calls.spawns.length, 0);
  assert.equal(calls.files.length, 0);
});

test("concurrent cold starts share one launcher and recover after a later crash", async () => {
  const { manager, calls, state } = harness();
  const first = manager.ensure(original);
  assert.equal(manager.ensure(original), first);
  await first;
  assert.equal(calls.spawns.length, 1);
  const launch = calls.spawns[0];
  const plan = manager.plan(original);
  assert.deepEqual(launch.args, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", plan.scriptPath,
    "-DataDir", plan.dataDir, "-Port", "9880", "-Device", "auto", "-Background"]);
  assert.equal(launch.options.cwd, baseDir);
  assert.equal(launch.options.windowsHide, true);
  assert.match(launch.command, /powershell\.exe$/i);
  state.health = null;
  await manager.ensure(original);
  assert.equal(calls.spawns.length, 2, "success does not conceal a service crash forever");
});

test("a loading matching service is awaited without another launch", async () => {
  let probes = 0;
  const { manager, calls } = harness({ probeHealth: async () => health({ ready: ++probes > 2, sample_rate: probes > 2 ? 44100 : 0 }) });
  await manager.ensure(original);
  assert.equal(calls.spawns.length, 0);
  assert.ok(probes >= 3);
});

test("a successfully exited launcher does not wait for pipes inherited by Python", async () => {
  const { manager, calls, state } = harness();
  state.onSpawn = (child) => {
    state.health = health();
    child.emit("exit", 0);
    // Python keeps both pipes open, so the launcher never emits "close".
  };
  await manager.ensure(original);
  const [{ child }] = calls.spawns;
  assert.equal(child.kills, 0);
  assert.ok(child.stdout.destroyed && child.stderr.destroyed);
  assert.equal(calls.probes.length, 2, "check ready health after the launcher exits");
});

test("conflicting in-flight model profiles cannot race on the same port", async () => {
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const { manager, calls } = harness({ probeHealth: () => gate });
  const pending = manager.ensure(original);
  await assert.rejects(manager.ensure(explicit("2.3")), /另一份/);
  await assert.rejects(manager.ensure(explicit("original", 9880, { device: "cpu" })), /另一份/);
  await assert.rejects(manager.ensure(explicit("original", 9880, { dataDir: path.join(localAppData, "different") })), /另一份/);
  finish(health());
  await pending;
  assert.equal(calls.spawns.length, 0);
});

test("unknown services and mismatched ready profiles fail without replacing or stopping them", async () => {
  for (const [cfg, value, message] of [
    [original, { service: "another-service", ready: true }, /其他服务/],
    [original, health({ model_version: "2.3" }), /版本/],
    [explicit("2.3"), health(), /版本/],
    [original, health({ sample_rate: 24000 }), /采样率/],
    [explicit("original", 9880, { device: "cpu" }), health(), /设备/],
    [explicit("original", 9880, { device: "cuda" }), health({ device: "cpu" }), /设备/],
    [original, health({ model_dir: path.join(localAppData, "wrong", "model") }), /目录/],
    ...[null, undefined, 123, "", "model", "../tts/model"].map((model_dir) => [original, health({ model_dir }), /无效的模型目录/]),
    [original, health({ ready: false, error: "CUDA loading failed" }), /CUDA loading failed/],
  ]) {
    const { manager, calls, state } = harness();
    state.health = value;
    await assert.rejects(manager.ensure(cfg), message);
    assert.equal(calls.spawns.length, 0);
  }
});

test("custom directories require model identity, while matching paths and CUDA devices are accepted", async () => {
  const custom = path.join(localAppData, "custom installation");
  const cfg = explicit("2.3", 9922, { dataDir: custom, device: "cuda" });
  const { manager, state, calls } = harness();
  state.health = health({ model_version: "2.3" });
  await assert.rejects(manager.ensure(cfg), /无法确认自定义/);
  state.health = health({ model_version: "2.3", model_dir: path.join(custom, "model"), device: "cuda:1" });
  await manager.ensure(cfg);
  assert.equal(calls.spawns.length, 0);
});

test("cold start validates venv, deployment metadata and both version 2.3 server files", async () => {
  const cfg = explicit("2.3", 9900);
  for (const missing of [
    path.join(localAppData, "agent-taffy", "tts-v23", "venv", "Scripts", "python.exe"),
    path.join(localAppData, "agent-taffy", "tts-v23", "model", "deployment.json"),
    path.join(baseDir, "scripts", "start-taffy-v23.ps1"),
    path.join(baseDir, "scripts", "taffy-local-server.py"),
    path.join(baseDir, "scripts", "taffy-v23-server.py"),
  ]) {
    const { manager, calls } = harness({ existsSync: (filename) => filename !== missing });
    await assert.rejects(manager.ensure(cfg), /尚未部署|资源缺失/);
    assert.equal(calls.spawns.length, 0);
  }
});

test("launcher stderr and spawn errors are reported and a failed start may be retried", async () => {
  const { manager, state, calls } = harness();
  state.onSpawn = (child) => { child.stderr.write("model environment is missing"); child.emit("close", 7); };
  await assert.rejects(manager.ensure(original), /model environment is missing/);
  state.onSpawn = (child) => { child.emit("error", new Error("PowerShell cannot start")); };
  await assert.rejects(manager.ensure(original), /PowerShell cannot start/);
  state.onSpawn = null;
  await manager.ensure(original);
  assert.equal(calls.spawns.length, 3);
});

test("launcher failures report stderr even if the background pipes stay open", async () => {
  const { manager, state, calls } = harness();
  state.onSpawn = (child) => {
    child.emit("exit", 7);
    child.stderr.write("model environment is missing");
  };
  await assert.rejects(manager.ensure(original), /退出码 7.*model environment is missing/);
  assert.equal(calls.spawns[0].child.kills, 0);
});

test("a stuck launcher is bounded and only its owned monitoring process is killed", async () => {
  const { manager, state, calls } = harness({ timeoutMs: 25 });
  state.onSpawn = () => {};
  await assert.rejects(manager.ensure(original), /超时/);
  assert.equal(calls.spawns[0].child.kills, 1);
  state.onSpawn = null;
  await manager.ensure(original);
  assert.equal(calls.spawns.length, 2);
});

test("disposing cancels the launcher monitor and forbids further starts", async () => {
  const { manager, state, calls } = harness();
  state.onSpawn = () => {};
  const pending = manager.ensure(original);
  const rejected = assert.rejects(pending, /取消/);
  await settle();
  manager.dispose();
  await rejected;
  assert.equal(calls.spawns[0].child.kills, 1);
  await assert.rejects(manager.ensure(original), /已关闭/);
});

async function withHealthServer(handler, run) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run(server.address().port); }
  finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("the HTTP health probe waits through loading 503 without launching Python", async () => {
  let requests = 0;
  await withHealthServer((_request, response) => {
    const ready = ++requests > 1;
    response.writeHead(ready ? 200 : 503, { "content-type": "application/json" });
    response.end(JSON.stringify(health({ ready })));
  }, async (port) => {
    const { manager, calls } = harness({ probeHealth: undefined });
    await manager.ensure(explicit("original", port));
    assert.equal(calls.spawns.length, 0);
    assert.equal(requests, 2);
  });
});

test("an HTTP listener returning JSON null is unknown rather than an absent service", async () => {
  await withHealthServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end("null");
  }, async (port) => {
    const { manager, calls } = harness({ probeHealth: undefined });
    await assert.rejects(manager.ensure(explicit("original", port)), /其他服务/);
    assert.equal(calls.spawns.length, 0);
  });
});
