import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isPrivate, RemoteServer } from "../dist/remote/server.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "test-token";

function fakeDeps(overrides = {}) {
  return {
    runTurn: async (text, sink) => {
      sink.onState("waiting");
      sink.onTextDelta("你说了：");
      sink.onTextDelta(text);
      sink.onDone("你说了：" + text);
    },
    busy: () => false,
    cancel: () => {},
    newConversation: () => {},
    getPet: () => null,
    synthesize: async (text) => ({ audio: Buffer.from("RIFF" + text), mime: "audio/wav" }),
    ttsEnabled: () => true,
    ...overrides,
  };
}

async function start(t, deps, opts = {}) {
  const server = new RemoteServer(deps, { port: 0, host: "127.0.0.1", token: TOKEN, webDir: path.join(ROOT, "mobile"), ...opts });
  await server.start();
  t.after(() => server.stop());
  return `http://127.0.0.1:${server.port}`;
}

const auth = { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

async function events(res) {
  return (await res.text()).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

test("health is public, everything else needs the pairing token", async (t) => {
  const base = await start(t, fakeDeps());
  assert.equal((await fetch(base + "/api/health")).status, 200);
  assert.equal((await fetch(base + "/api/info")).status, 401);
  assert.equal((await fetch(base + "/api/info", { headers: { Authorization: "Bearer wrong" } })).status, 401);
  const info = await (await fetch(base + "/api/info", { headers: auth })).json();
  assert.deepEqual(info, { name: "塔菲", busy: false, pet: null, tts: true });
});

test("chat streams NDJSON events ending in done", async (t) => {
  const base = await start(t, fakeDeps());
  const res = await fetch(base + "/api/chat", { method: "POST", headers: auth, body: JSON.stringify({ text: "你好" }) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /ndjson/);
  assert.deepEqual(await events(res), [
    { type: "state", state: "waiting" },
    { type: "delta", text: "你说了：" },
    { type: "delta", text: "你好" },
    { type: "done", text: "你说了：你好" },
  ]);
});

test("chat rejects empty text and a busy agent", async (t) => {
  let busy = false;
  const base = await start(t, fakeDeps({ busy: () => busy }));
  const post = (body) => fetch(base + "/api/chat", { method: "POST", headers: auth, body });
  assert.equal((await post(JSON.stringify({ text: "  " }))).status, 400);
  assert.equal((await post("not json")).status, 400);
  busy = true;
  assert.equal((await post(JSON.stringify({ text: "hi" }))).status, 409);
});

test("permission requests go to the phone and its answer comes back", async (t) => {
  let answer;
  const base = await start(t, fakeDeps({
    runTurn: async (_text, sink) => {
      answer = await sink.askPermission("Bash", "Bash: dir");
      sink.onDone(answer ? "allowed" : "denied");
    },
  }));
  const res = await fetch(base + "/api/chat", { method: "POST", headers: auth, body: JSON.stringify({ text: "run" }) });
  const reader = res.body.getReader();
  const { value } = await reader.read();
  const ev = JSON.parse(new TextDecoder().decode(value).trim());
  assert.equal(ev.type, "permission");
  assert.equal(ev.detail, "Bash: dir");
  const r = await fetch(base + "/api/permission", { method: "POST", headers: auth, body: JSON.stringify({ id: ev.id, allow: true }) });
  assert.equal(r.status, 200);
  let rest = "";
  for (;;) {
    const { value: v, done } = await reader.read();
    if (done) break;
    rest += new TextDecoder().decode(v);
  }
  assert.equal(answer, true);
  assert.deepEqual(JSON.parse(rest.trim()), { type: "done", text: "allowed" });
  // 同一个请求不能回答两次
  assert.equal((await fetch(base + "/api/permission", { method: "POST", headers: auth, body: JSON.stringify({ id: ev.id, allow: true }) })).status, 404);
});

test("unanswered permission requests are denied after the timeout", async (t) => {
  let answer;
  const base = await start(t, fakeDeps({
    runTurn: async (_text, sink) => {
      answer = await sink.askPermission("Write", "Write: a.txt");
      sink.onDone("x");
    },
  }), { permissionTimeoutMs: 50 });
  const res = await fetch(base + "/api/chat", { method: "POST", headers: auth, body: JSON.stringify({ text: "w" }) });
  await res.text();
  assert.equal(answer, false);
});

test("cancel, new conversation and tts reach the desktop app", async (t) => {
  const calls = [];
  const base = await start(t, fakeDeps({ cancel: () => calls.push("cancel"), newConversation: () => calls.push("new") }));
  assert.equal((await fetch(base + "/api/cancel", { method: "POST", headers: auth })).status, 200);
  assert.equal((await fetch(base + "/api/new", { method: "POST", headers: auth })).status, 200);
  assert.deepEqual(calls, ["cancel", "new"]);
  const r = await fetch(base + "/api/tts", { method: "POST", headers: auth, body: JSON.stringify({ text: "hi" }) });
  assert.equal(r.headers.get("content-type"), "audio/wav");
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), "RIFFhi");
});

test("serves the phone page but not files outside it", async (t) => {
  const base = await start(t, fakeDeps());
  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /塔菲/);
  assert.equal((await fetch(base + "/app.js")).status, 200);
  assert.equal((await fetch(base + "/..%2Fpackage.json")).status, 404);
  assert.equal((await fetch(base + "/%2e%2e/package.json")).status, 404);
});

test("only LAN addresses count as private", () => {
  for (const ip of ["192.168.1.5", "10.0.0.2", "172.20.1.1", "127.0.0.1", "::1", "::ffff:192.168.0.9", "100.101.1.2", "fe80::1"]) {
    assert.equal(isPrivate(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "172.32.0.1", "::ffff:1.1.1.1", "2001:db8::1", undefined]) {
    assert.equal(isPrivate(ip), false, String(ip));
  }
});
