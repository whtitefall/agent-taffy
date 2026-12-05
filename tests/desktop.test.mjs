import assert from "node:assert/strict";
import test from "node:test";
import { encodeCombo, parseCombo } from "../dist/desktop/keys.js";
import { fitView, parseScreens, regionToPhysical, toPhysical, toView } from "../dist/desktop/geometry.js";
import { desktopTools, DESKTOP_READONLY_TOOLS } from "../dist/desktop/server.js";
import { HELPER_SCRIPT } from "../dist/desktop/helper.js";

test("combos put modifiers first and mark extended keys", () => {
  assert.equal(encodeCombo(parseCombo("ctrl+c")), "17:0,67:0");
  assert.equal(encodeCombo(parseCombo("C + Ctrl")), "17:0,67:0");
  assert.equal(encodeCombo(parseCombo("ctrl+shift+esc")), "17:0,16:0,27:0");
  assert.equal(encodeCombo(parseCombo("win+r")), "91:1,82:0");
  assert.equal(encodeCombo(parseCombo("Alt+F4")), "18:0,115:0");
  assert.equal(encodeCombo(parseCombo("left")), "37:1");
  assert.equal(encodeCombo(parseCombo("ctrl++")), "17:0,187:0");
  assert.equal(encodeCombo(parseCombo("ctrl+/")), "17:0,191:0");
  assert.throws(() => parseCombo("ctrl+你好"), /type_text/);
  assert.throws(() => parseCombo("  "));
});

test("screenshots shrink to fit and coordinates map back to physical pixels", () => {
  const [main, side] = parseScreens("0,0,2560,1440,1|-1920,0,1920,1080,0");
  assert.equal(main.primary, true);
  const view = fitView(2560, 1440, 1280, 800);
  assert.deepEqual(view, { width: 1280, height: 720 });
  assert.deepEqual(toPhysical(main, view, 640, 360), { x: 1280, y: 720 });
  assert.deepEqual(toPhysical(main, view, 1279, 719), { x: 2558, y: 1438 });
  assert.throws(() => toPhysical(main, view, 1280, 10), /超出/);
  assert.deepEqual(toView(main, view, 1280, 720), { x: 640, y: 360 });
  assert.equal(toView(main, view, -5, 10), null);
  const sideView = fitView(1920, 1080, 1280, 800);
  assert.deepEqual(toPhysical(side, sideView, 0, 0), { x: -1920, y: 0 });
  assert.deepEqual(regionToPhysical(main, view, { x: 100, y: 50, width: 200, height: 100 }), { x: 200, y: 100, width: 400, height: 200 });
  assert.deepEqual(fitView(1000, 600, 1280, 800), { width: 1000, height: 600 }, "never upscales");
});

function fakeBackend({ cursor = [500, 500] } = {}) {
  const calls = [];
  const backend = {
    cursor,
    calls,
    async request(cmd, ...args) {
      calls.push([cmd, ...args]);
      switch (cmd) {
        case "screens": return ["0,0,2560,1440,1"];
        case "cursor": return backend.cursor.map(String);
        case "shot": return ["/9j/AAAA"];
        case "windows": return [Buffer.from("132\tnotepad\t100,100,800,600\tfront\t无标题 - 记事本\n").toString("base64")];
        default: return [];
      }
    },
    dispose() {},
  };
  return backend;
}

const byName = (tools) => Object.fromEntries(tools.map((t) => [t.name, t]));

test("screenshot returns an image plus how to read its coordinates", async () => {
  const b = fakeBackend({ cursor: [1280, 720] });
  const { screenshot } = byName(desktopTools(b));
  const r = await screenshot.handler({}, {});
  assert.equal(r.isError, undefined);
  assert.equal(r.content[0].type, "image");
  assert.equal(r.content[0].mimeType, "image/jpeg");
  assert.match(r.content[1].text, /1280x720/);
  assert.match(r.content[1].text, /\(640, 360\)/);
  assert.deepEqual(b.calls.find((c) => c[0] === "shot"), ["shot", 0, 0, 2560, 1440, 1280, 720]);
});

test("zooming into a region captures that area at higher detail", async () => {
  const b = fakeBackend();
  const { screenshot } = byName(desktopTools(b));
  const r = await screenshot.handler({ region: { x: 100, y: 50, width: 200, height: 100 } }, {});
  assert.deepEqual(b.calls.find((c) => c[0] === "shot"), ["shot", 200, 100, 400, 200, 800, 400]);
  assert.match(r.content[1].text, /放大图/);
});

test("click, type and keys translate to helper commands", async () => {
  const b = fakeBackend();
  const t = byName(desktopTools(b));
  await t.click.handler({ x: 640, y: 360, clicks: 2 }, {});
  assert.deepEqual(b.calls.find((c) => c[0] === "click"), ["click", 1280, 720, "left", 2]);
  await t.type_text.handler({ text: "你好 Taffy" }, {});
  const typed = b.calls.find((c) => c[0] === "type");
  assert.equal(Buffer.from(typed[1], "base64").toString("utf8"), "你好 Taffy");
  await t.press_keys.handler({ keys: "ctrl+s", repeat: 2 }, {});
  assert.equal(b.calls.filter((c) => c[0] === "keys").length, 2);
  await t.scroll.handler({ x: 10, y: 10, direction: "down", amount: 5 }, {});
  assert.deepEqual(b.calls.find((c) => c[0] === "scroll"), ["scroll", 20, 20, -5, 0]);
  const bad = await t.click.handler({ x: 5000, y: 10 }, {});
  assert.equal(bad.isError, true);
});

test("moving the mouse to the top-left corner stops her", async () => {
  const b = fakeBackend({ cursor: [0, 0] });
  let stopped = 0;
  const t = byName(desktopTools(b, { onEmergencyStop: () => stopped++ }));
  const r = await t.click.handler({ x: 100, y: 100 }, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /紧急停止/);
  assert.equal(stopped, 1);
  assert.equal(b.calls.some((c) => c[0] === "click"), false);
  // 看一眼不受影响
  const shot = await t.screenshot.handler({}, {});
  assert.equal(shot.isError, undefined);
});

test("her own click into the corner does not count as an emergency stop", async () => {
  const b = fakeBackend();
  let stopped = 0;
  const t = byName(desktopTools(b, { onEmergencyStop: () => stopped++ }));
  await t.click.handler({ x: 0, y: 0 }, {});
  b.cursor = [0, 0];
  const r = await t.press_keys.handler({ keys: "enter" }, {});
  assert.equal(r.isError, undefined);
  assert.equal(stopped, 0);
});

test("window list shows ids, programs and titles", async () => {
  const t = byName(desktopTools(fakeBackend()));
  const r = await t.list_windows.handler({}, {});
  assert.match(r.content[0].text, /132 \| notepad \| 无标题 - 记事本（当前窗口）/);
});

test("only looking tools skip the permission prompt", () => {
  assert.deepEqual(DESKTOP_READONLY_TOOLS, ["mcp__desktop__screenshot", "mcp__desktop__list_windows", "mcp__desktop__wait"]);
});

test("the PowerShell helper survives being embedded in a template string", () => {
  // String.raw 里不能有反引号和 ${，PowerShell 的转义符和插值会被吃掉
  assert.ok(!HELPER_SCRIPT.includes("`"));
  assert.match(HELPER_SCRIPT, /line\.Split\('\\t'\)/);
  assert.match(HELPER_SCRIPT, /if \(c == '\\n'\)/);
  assert.equal((HELPER_SCRIPT.match(/^'@$/gm) ?? []).length, 1);
});
