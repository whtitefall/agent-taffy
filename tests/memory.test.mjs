import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MAX_ENTRIES, MemoryStore } from "../dist/memory.js";
import { MEMORY_TOOLS, memoryPrompt, memoryTools } from "../dist/memory-tools.js";

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "taffy-memory-")), "memory.json");

test("memories survive a restart (a new store on the same file)", () => {
  const file = tmpFile();
  const a = new MemoryStore(file);
  assert.equal(a.add("path", "主人的项目都放在 D:\\code").ok, true);
  assert.equal(a.add("todo", "周五前交报告").ok, true);
  const b = new MemoryStore(file);
  assert.deepEqual(b.list().map((e) => [e.id, e.kind, e.text]), [
    ["m1", "path", "主人的项目都放在 D:\\code"],
    ["m2", "todo", "周五前交报告"],
  ]);
  assert.equal(b.add("fact", "喜欢猫").entry.id, "m3", "ids keep counting after a restart");
});

test("bad input is refused and duplicates are not stored twice", () => {
  const s = new MemoryStore(tmpFile());
  assert.equal(s.add("secret", "x").ok, false);
  assert.equal(s.add("fact", "   ").ok, false);
  s.add("preference", "叫主人“老大”");
  const again = s.add("preference", " 叫主人“老大”。 ");
  assert.equal(again.ok, true);
  assert.match(again.note, /本来就记着/);
  assert.equal(s.size, 1);
  assert.equal(s.add("fact", "长".repeat(1000)).entry.text.length, 300);
});

test("update, complete, forget and clear", () => {
  const s = new MemoryStore(tmpFile());
  const todo = s.add("todo", "买猫粮").entry;
  assert.equal(s.update(todo.id, { text: "买两袋猫粮" }).entry.text, "买两袋猫粮");
  assert.ok(s.complete(`[${todo.id}]`).entry.doneAt, "ids in brackets work too");
  assert.equal(s.complete(todo.id, false).entry.doneAt, undefined);
  const fact = s.add("fact", "x").entry;
  assert.equal(s.complete(fact.id).ok, false, "only to-dos can be completed");
  assert.equal(s.remove(fact.id).ok, true);
  assert.equal(s.remove("m99").ok, false);
  s.clear();
  assert.equal(s.size, 0);
});

test("a rejected update cannot mutate memory or be persisted by a later write", () => {
  const file = tmpFile();
  const s = new MemoryStore(file);
  const original = s.add("fact", "原来的内容").entry;
  const rejected = s.update(original.id, { text: "不应该保存的内容", kind: "invalid-kind" });
  assert.equal(rejected.ok, false);
  assert.deepEqual(s.get(original.id), original);
  s.add("habit", "另一条合法的记忆");
  assert.deepEqual(new MemoryStore(file).get(original.id), original);
});

test("the prompt lists open memories with ids and hides finished to-dos", () => {
  const s = new MemoryStore(tmpFile());
  assert.match(memoryPrompt(s), /还什么都没记/);
  s.add("path", "下载都在 E:\\Downloads");
  const done = s.add("todo", "交房租").entry;
  s.add("todo", "给妈妈打电话");
  s.complete(done.id);
  const p = memoryPrompt(s);
  assert.match(p, /### 常用路径\n- \[m1\] 下载都在 E:\\Downloads/);
  assert.match(p, /\[m3\] 给妈妈打电话/);
  assert.doesNotMatch(p, /交房租/);
  assert.match(p, /不要记密码/);
});

test("finished to-dos are cleaned up after two weeks", () => {
  const file = tmpFile();
  let now = new Date("2026-12-01T00:00:00Z");
  const s = new MemoryStore(file, () => now);
  s.complete(s.add("todo", "旧的").entry.id);
  s.add("todo", "还没做的");
  now = new Date("2026-12-20T00:00:00Z");
  assert.deepEqual(new MemoryStore(file, () => now).list().map((e) => e.text), ["还没做的"]);
});

test("a full memory drops the oldest finished to-do, otherwise refuses", () => {
  const s = new MemoryStore(tmpFile());
  for (let i = 0; i < MAX_ENTRIES; i++) s.add("fact", `事情 ${i}`);
  assert.equal(s.add("fact", "再来一条").ok, false);
  s.update("m1", { kind: "todo" });
  s.complete("m1");
  assert.equal(s.add("fact", "再来一条").ok, true);
  assert.equal(s.get("m1"), undefined);
  assert.equal(s.size, MAX_ENTRIES);
});

test("a broken memory file is backed up instead of overwritten", () => {
  const file = tmpFile();
  fs.writeFileSync(file, "{ not json");
  const s = new MemoryStore(file);
  assert.equal(s.size, 0);
  assert.ok(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith("memory.json.broken-")));
});

test("the agent's memory tools read and write the store", async () => {
  const s = new MemoryStore(tmpFile());
  const tools = Object.fromEntries(memoryTools(s).map((t) => [t.name, t]));
  assert.deepEqual(MEMORY_TOOLS, Object.keys(tools).map((n) => `mcp__taffy-memory__${n}`));
  const r = await tools.remember.handler({ kind: "habit", text: "主人晚上 11 点睡觉" }, {});
  assert.match(r.content[0].text, /记住了：\[m1\]/);
  await tools.update_memory.handler({ id: "m1", text: "主人晚上 12 点睡觉" }, {});
  assert.equal(s.get("m1").text, "主人晚上 12 点睡觉");
  const missing = await tools.forget.handler({ id: "m5" }, {});
  assert.equal(missing.isError, true);
  await tools.forget.handler({ id: "m1" }, {});
  assert.equal(s.size, 0);
});

test("existing memory tools reject every write while disabled and work after re-enabling", async () => {
  const file = tmpFile();
  const s = new MemoryStore(file);
  const fact = s.add("fact", "原来的事实").entry;
  const todo = s.add("todo", "尚未完成的待办").entry;
  let enabled = true;
  const tools = Object.fromEntries(memoryTools(s, () => enabled).map((tool) => [tool.name, tool]));
  const original = s.list();
  enabled = false;
  for (const [name, args] of [
    ["remember", { kind: "habit", text: "关闭期间不应新增" }],
    ["update_memory", { id: fact.id, text: "关闭期间不应修改" }],
    ["forget", { id: fact.id }],
    ["complete_todo", { id: todo.id }],
  ]) {
    const result = await tools[name].handler(args, {});
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /长期记忆已关闭/);
    assert.deepEqual(s.list(), original, name);
  }
  assert.deepEqual(new MemoryStore(file).list(), original);
  enabled = true;
  assert.notEqual((await tools.remember.handler({ kind: "habit", text: "重新开启后可以记住" }, {})).isError, true);
  assert.notEqual((await tools.update_memory.handler({ id: fact.id, text: "重新开启后可以修改" }, {})).isError, true);
  assert.equal(s.get(fact.id).text, "重新开启后可以修改");
  assert.notEqual((await tools.complete_todo.handler({ id: todo.id }, {})).isError, true);
  assert.ok(s.get(todo.id).doneAt);
  assert.notEqual((await tools.forget.handler({ id: fact.id }, {})).isError, true);
  assert.equal(s.get(fact.id), undefined);
});
