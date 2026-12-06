import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GreetingStore } from "../dist/greeting.js";

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-taffy-greeting-test-"));
  t.after(() => {
    // Only remove this test's freshly allocated directory under the OS temp root.
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.match(path.basename(dir), /^agent-taffy-greeting-test-/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const state = (lastOpenedAt, recentIds = []) => ({ version: 1, recentIds, ...(lastOpenedAt ? { lastOpenedAt } : {}) });
function previous(now, visit) {
  const gap = { quick: 60000, return: 60 * 60 * 1000, long: 2 * 24 * 60 * 60 * 1000 }[visit];
  return gap ? new Date(now.getTime() - gap).toISOString() : undefined;
}

test("every time and visit context has twelve distinct concise TTS greetings", (t) => {
  const dir = temporary(t);
  const file = path.join(dir, "greeting.json");
  let contexts = 0;
  const allIds = new Set();
  for (const day of [4, 9]) { // Monday and Saturday, January 2027, in local time.
    for (const [time, hour] of [["morning", 8], ["afternoon", 14], ["evening", 20], ["late", 1]]) {
      for (const visit of ["first", "quick", "return", "long"]) {
        const now = new Date(2027, 0, day, hour);
        const ids = new Set(), texts = new Set();
        for (let i = 0; i < 12; i++) {
          fs.writeFileSync(file, JSON.stringify(state(previous(now, visit))));
          const greeting = new GreetingStore(file, { now: () => now, random: () => (i + 0.25) / 12 }).next();
          assert.match(greeting.id, new RegExp(`:${time}:${visit}:`));
          const total = [...greeting.text].length;
          const chinese = greeting.text.match(/\p{Script=Han}/gu)?.length ?? 0;
          assert.ok(total >= 20 && total <= 45, `TTS greeting length ${total}: ${greeting.text}`);
          assert.ok(chinese >= 20, `Greeting should contain at least twenty Chinese characters: ${greeting.text}`);
          assert.ok(!greeting.text.includes("\n"));
          if (visit === "first") assert.doesNotMatch(greeting.text, /初次|第一次|新主人|初来乍到|从今天起/);
          ids.add(greeting.id); texts.add(greeting.text); allIds.add(greeting.id);
        }
        assert.equal(ids.size, 12);
        assert.equal(texts.size, 12);
        contexts++;
      }
    }
  }
  assert.equal(contexts, 32);
  assert.equal(allIds.size, 384);
});

test("history survives restart, avoids consecutive repeats and remains bounded after exhaustion", (t) => {
  const file = path.join(temporary(t), "greeting.json");
  const now = new Date(2027, 0, 4, 9);
  const options = { now: () => now, random: () => 0 };
  let previousGreeting;
  const quickIds = new Set();
  for (let i = 0; i < 90; i++) {
    const greeting = new GreetingStore(file, options).next();
    if (previousGreeting) {
      assert.notEqual(greeting.id, previousGreeting.id);
      assert.notEqual(greeting.text, previousGreeting.text);
    }
    if (i >= 1 && i <= 12) quickIds.add(greeting.id);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(saved.recentIds.length <= 16);
    assert.equal(saved.recentIds.at(-1), greeting.id);
    assert.equal(saved.lastOpenedAt, now.toISOString());
    previousGreeting = greeting;
  }
  assert.equal(quickIds.size, 12, "all eligible lines are used before an exhausted context reuses one");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["greeting.json"], "atomic writes leave no temporary files");
});

test("time and return intervals use local dates and the previous opening", (t) => {
  const file = path.join(temporary(t), "greeting.json");
  let now = new Date(2027, 0, 4, 8);
  const store = new GreetingStore(file, { now: () => now, random: () => 0 });
  assert.match(store.next().id, /weekday:morning:first:/);
  now = new Date(2027, 0, 4, 8, 10);
  assert.match(store.next().id, /morning:quick:/);
  now = new Date(2027, 0, 4, 14);
  assert.match(store.next().id, /afternoon:return:/);
  now = new Date(2027, 0, 4, 20);
  assert.match(store.next().id, /evening:return:/);
  now = new Date(2027, 0, 5, 1);
  assert.match(store.next().id, /late:return:/);
  now = new Date(2027, 0, 9, 8);
  const weekend = store.next();
  assert.match(weekend.id, /weekend:morning:long:/);
  assert.match(weekend.text, /^周末早安/);
});

test("corrupt, oversized and unsupported state is safely replaced by valid state", (t) => {
  const dir = temporary(t);
  for (const [index, content] of [
    "{broken", "null", JSON.stringify({ version: 2, recentIds: [] }),
    JSON.stringify({ version: 1, recentIds: "wrong" }), " ".repeat(20000),
  ].entries()) {
    const file = path.join(dir, `greeting-${index}.json`);
    fs.writeFileSync(file, content);
    const result = new GreetingStore(file, { now: () => new Date(2027, 0, 4, 8), random: () => 0 }).next();
    assert.match(result.id, /:first:/);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.version, 1);
    assert.deepEqual(saved.recentIds, [result.id]);
  }
});

test("bad history entries and dates cannot leak into the bounded persisted state", (t) => {
  const file = path.join(temporary(t), "greeting.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, lastOpenedAt: "not a date",
    recentIds: [null, 4, {}, "", "x".repeat(100), ...Array.from({ length: 100 }, (_, i) => `old-${i}`)] }));
  const greeting = new GreetingStore(file, { now: () => new Date(2027, 0, 4, 8), random: () => 0 }).next();
  assert.match(greeting.id, /:first:/);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.recentIds.length, 16);
  assert.ok(saved.recentIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 80));
});

test("deterministic hooks reproduce choices and out-of-range random values stay safe", (t) => {
  const dir = temporary(t);
  const now = () => new Date(2027, 0, 4, 8);
  const a = new GreetingStore(path.join(dir, "a.json"), { now, random: () => 0.6 });
  const b = new GreetingStore(path.join(dir, "b.json"), { now, random: () => 0.6 });
  for (let i = 0; i < 25; i++) assert.deepEqual(a.next(), b.next());
  for (const [i, value] of [-5, 1, 500, NaN, Infinity].entries()) {
    const result = new GreetingStore(path.join(dir, `random-${i}.json`), { now, random: () => value }).next();
    assert.equal(typeof result.text, "string");
    assert.match(result.id, /:first:/);
  }
});

test("a greeting still works when the state directory cannot be written", (t) => {
  const dir = temporary(t);
  const parent = path.join(dir, "not-a-directory");
  fs.writeFileSync(parent, "occupied by a file");
  const store = new GreetingStore(path.join(parent, "greeting.json"), {
    now: () => new Date(2027, 0, 4, 8), random: () => 0,
  });
  const ids = new Set();
  for (let i = 0; i < 10; i++) ids.add(store.next().id);
  assert.equal(ids.size, 10, "the current process retains history even if persistence is unavailable");
  assert.equal(fs.readFileSync(parent, "utf8"), "occupied by a file");
});
