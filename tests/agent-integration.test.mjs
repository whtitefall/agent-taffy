import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { TaffyAgent } from "../dist/agent.js";
import { MemoryStore } from "../dist/memory.js";

function config(overrides = {}) {
  return { model: "test", effort: "medium", auth: "subscription", workDir: os.tmpdir(),
    trustMode: true, confirmRisky: true, memory: true, desktopControl: true, ...overrides };
}
function handlers(overrides = {}) {
  const actions = [];
  return { actions, onState() {}, onTextDelta() {}, onTool() {}, onDone() {}, onError() {}, onSession() {},
    onAction: (...args) => actions.push(args), askPermission: async () => false, ...overrides };
}
const done = { type: "result", subtype: "success", session_id: "offline-test", result: "done" };

test("memory and desktop tools coexist and automatic writes are logged as writes", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "taffy-agent-integration-"));
  t.after(async () => { await rm(path.join(directory, "memory.json"), { force: true }); await rmdir(directory); });
  let options;
  const runner = (args) => {
    options = args.options;
    return (async function* () {
      yield { type: "assistant", message: { content: [
        { type: "tool_use", name: "mcp__taffy-memory__remember", input: { text: "测试偏好" } },
        ...(process.platform === "win32" ? [{ type: "tool_use", name: "mcp__desktop__screenshot", input: {} }] : []),
      ] } };
      yield done;
    })();
  };
  const agent = new TaffyAgent(config(), "persona", new MemoryStore(path.join(directory, "memory.json")), runner);
  t.after(() => agent.dispose());
  const h = handlers();
  await agent.send("test", h);
  assert.ok(options.mcpServers["taffy-memory"]);
  assert.ok(options.allowedTools.includes("mcp__taffy-memory__remember"));
  assert.equal(h.actions[0][2], "自动放行");
  if (process.platform === "win32") {
    assert.ok(options.mcpServers.desktop);
    assert.ok(options.allowedTools.includes("mcp__desktop__screenshot"));
    assert.equal(h.actions[1][2], "只读");
  }
});

test("trust mode retains risky-action confirmation while allowing ordinary edits", async (t) => {
  const decisions = [];
  let prompts = 0;
  const runner = ({ options }) => (async function* () {
    decisions.push(await options.canUseTool("Bash", { command: 'cmd /c "del /q example.txt"' }));
    decisions.push(await options.canUseTool("Write", { file_path: path.join(os.tmpdir(), "example.txt") }));
    yield done;
  })();
  const agent = new TaffyAgent(config({ desktopControl: false }), "persona", null, runner);
  t.after(() => agent.dispose());
  await agent.send("test", handlers({ askPermission: async () => { prompts++; return false; } }));
  assert.equal(prompts, 1);
  assert.deepEqual(decisions.map((decision) => decision.behavior), ["deny", "allow"]);
});

test("cancelling a turn rejects a late permission approval and subsequent automatic tools", async (t) => {
  let approve;
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  const decisions = [];
  let signal;
  const runner = ({ options }) => (async function* () {
    decisions.push(await options.canUseTool("Bash", { command: "echo test" }));
    decisions.push(await options.canUseTool("Read", { file_path: "unused" }));
    yield done;
  })();
  const agent = new TaffyAgent(config({ trustMode: false, desktopControl: false }), "persona", null, runner);
  t.after(() => agent.dispose());
  const h = handlers({ askPermission: async (_tool, _input, _risk, currentSignal) => {
    signal = currentSignal;
    started();
    return new Promise((resolve) => { approve = resolve; });
  } });
  const turn = agent.send("test", h);
  await waiting;
  agent.cancel();
  approve(true);
  await turn;
  assert.equal(signal.aborted, true);
  assert.deepEqual(decisions.map((decision) => decision.behavior), ["deny", "deny"]);
  assert.ok(h.actions.every((action) => action[2] === "已拒绝"));
});
