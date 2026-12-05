import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { DesktopBackend } from "./helper.js";
import { parseScreens, regionToPhysical, toPhysical, toView, viewOf, type Display } from "./geometry.js";
import { encodeCombo, parseCombo } from "./keys.js";

export const DESKTOP_SERVER = "desktop";
const P = `mcp__${DESKTOP_SERVER}__`;
/** 只看不动的工具：不用问主人 */
export const DESKTOP_READONLY_TOOLS = [`${P}screenshot`, `${P}list_windows`, `${P}wait`];

export interface DesktopOptions {
  /** Checked again after awaits and between chunks, so stale tool servers cannot restart control. */
  isEnabled?: () => boolean;
  /** 截图缩小到不超过这个尺寸（越大越清楚，也越费额度） */
  maxWidth?: number;
  maxHeight?: number;
  /** 主人把鼠标甩到主屏左上角时调用：停下整个任务 */
  onEmergencyStop?: () => void;
}

type Result = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; isError?: boolean };

const text = (t: string): Result => ({ content: [{ type: "text", text: t }] });
const fail = (e: unknown): Result => ({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });

const coord = z.number().min(0).describe("截图上的像素坐标");
const displayArg = z.number().int().min(0).optional().describe("第几块屏幕，0 是主屏（默认）");

export function desktopTools(backend: DesktopBackend, opts: DesktopOptions = {}) {
  const maxW = opts.maxWidth ?? 1280;
  const maxH = opts.maxHeight ?? 800;
  let screens: Display[] | null = null;
  /** 我们自己最后把鼠标放到的位置，用来区分“主人甩到角落”和“塔菲自己点到角落” */
  let lastPlaced: { x: number; y: number } | null = null;
  function checkEnabled() {
    if (opts.isEnabled && !opts.isEnabled()) throw new Error("桌面控制已关闭或任务已取消");
  }

  async function display(index = 0): Promise<Display> {
    if (!screens) screens = parseScreens((await backend.request("screens"))[0] ?? "");
    const d = screens[index];
    if (!d) throw new Error(`没有第 ${index} 块屏幕，一共 ${screens.length} 块`);
    return d;
  }

  async function cursor(): Promise<{ x: number; y: number }> {
    const [x, y] = (await backend.request("cursor")).map(Number);
    return { x, y };
  }

  /** 动手前检查紧急停止：主人把鼠标移到主屏左上角 */
  async function guard(): Promise<void> {
    checkEnabled();
    const c = await cursor();
    const primary = await display(0);
    checkEnabled();
    const corner = (p: { x: number; y: number }) =>
      p.x >= primary.x && p.x <= primary.x + 2 && p.y >= primary.y && p.y <= primary.y + 2;
    const inCorner = corner(c);
    const placedByUs = lastPlaced && corner(lastPlaced);
    if (inCorner && !placedByUs) {
      opts.onEmergencyStop?.();
      throw new Error("主人把鼠标移到了屏幕左上角：紧急停止。不要再操作鼠标键盘，告诉主人已经停下了。");
    }
  }

  async function point(x: number, y: number, index?: number) {
    const d = await display(index);
    return toPhysical(d, viewOf(d, maxW, maxH), x, y);
  }

  const act = <A>(fn: (a: A) => Promise<string>) => async (a: A): Promise<Result> => {
    try {
      await guard();
      return text(await fn(a));
    } catch (e) {
      screens = null; // 可能是换了显示器设置，下次重新读
      return fail(e);
    }
  };

  const look = <A>(fn: (a: A) => Promise<Result>) => async (a: A): Promise<Result> => {
    try {
      checkEnabled();
      return await fn(a);
    } catch (e) {
      screens = null;
      return fail(e);
    }
  };

  const after = "想确认效果就再截一张图。";

  return [
    tool(
      "screenshot",
      "截取屏幕看看主人现在在做什么、界面长什么样。返回一张缩小后的图，其他桌面工具的 x/y 都按这张图的像素坐标来（左上角是 0,0）。" +
        "看不清小字时用 region 放大某一块，region 也按整屏截图的坐标写，返回的放大图只用来看，点击仍按整屏坐标。",
      {
        display: displayArg,
        region: z
          .object({ x: coord, y: coord, width: z.number().positive(), height: z.number().positive() })
          .optional()
          .describe("只看这一块（整屏截图上的坐标），会放大显示"),
      },
      look(async ({ display: index, region }) => {
        const d = await display(index);
        const view = viewOf(d, maxW, maxH);
        const area = region ? regionToPhysical(d, view, region) : { x: d.x, y: d.y, width: d.width, height: d.height };
        const out = region ? fitView2(area.width, area.height, maxW, maxH) : view;
        const [jpeg] = await backend.request("shot", area.x, area.y, area.width, area.height, out.width, out.height);
        const c = await cursor().catch(() => null);
        const at = c ? toView(d, view, c.x, c.y) : null;
        const count = screens?.length ?? 1;
        const lines = [
          region
            ? `这是屏幕 ${d.index} 上 (${region.x}, ${region.y}) 起 ${region.width}x${region.height} 区域的放大图（${out.width}x${out.height}），只用来看；点击请按整屏截图（${view.width}x${view.height}）的坐标。`
            : `屏幕 ${d.index}${d.primary ? "（主屏）" : ""}，截图 ${view.width}x${view.height}，坐标按这张图的像素来。`,
          at ? `鼠标现在在 (${at.x}, ${at.y})。` : "鼠标不在这块屏幕上。",
          count > 1 ? `一共有 ${count} 块屏幕，用 display 参数切换。` : "",
          "图里那个小女孩是你自己（塔菲的桌宠窗口），别点到她。",
        ];
        return {
          content: [
            { type: "image", data: jpeg, mimeType: "image/jpeg" },
            { type: "text", text: lines.filter(Boolean).join("\n") },
          ],
        };
      }),
      { annotations: { readOnlyHint: true } },
    ),

    tool(
      "click",
      "移动鼠标到截图上的 (x, y) 并点击。先截图找准位置再点。",
      {
        x: coord,
        y: coord,
        button: z.enum(["left", "right", "middle"]).optional().describe("默认左键"),
        clicks: z.number().int().min(1).max(3).optional().describe("2 是双击，3 是三击，默认 1"),
        display: displayArg,
      },
      act(async ({ x, y, button = "left", clicks = 1, display: index }) => {
        const p = await point(x, y, index);
        await backend.request("click", p.x, p.y, button, clicks);
        lastPlaced = p;
        const what = clicks === 2 ? "双击" : clicks === 3 ? "三击" : "点击";
        return `已在 (${x}, ${y}) ${button === "left" ? "" : button === "right" ? "右键" : "中键"}${what}。${after}`;
      }),
    ),

    tool(
      "move_mouse",
      "把鼠标移到截图上的 (x, y)，不点击（比如让菜单或提示弹出来）。",
      { x: coord, y: coord, display: displayArg },
      act(async ({ x, y, display: index }) => {
        const p = await point(x, y, index);
        await backend.request("move", p.x, p.y);
        lastPlaced = p;
        return `鼠标已移到 (${x}, ${y})。`;
      }),
    ),

    tool(
      "drag",
      "按住左键从一个点拖到另一个点（拖文件、拖滑块、框选）。",
      { from_x: coord, from_y: coord, to_x: coord, to_y: coord, display: displayArg },
      act(async ({ from_x, from_y, to_x, to_y, display: index }) => {
        const a = await point(from_x, from_y, index);
        const b = await point(to_x, to_y, index);
        await backend.request("drag", a.x, a.y, b.x, b.y, "left");
        lastPlaced = b;
        return `已从 (${from_x}, ${from_y}) 拖到 (${to_x}, ${to_y})。${after}`;
      }),
    ),

    tool(
      "scroll",
      "在截图上的 (x, y) 处滚动滚轮。",
      {
        x: coord,
        y: coord,
        direction: z.enum(["up", "down", "left", "right"]),
        amount: z.number().int().min(1).max(30).optional().describe("滚几格，默认 3"),
        display: displayArg,
      },
      act(async ({ x, y, direction, amount = 3, display: index }) => {
        const p = await point(x, y, index);
        const up = direction === "up" ? amount : direction === "down" ? -amount : 0;
        const right = direction === "right" ? amount : direction === "left" ? -amount : 0;
        await backend.request("scroll", p.x, p.y, up, right);
        lastPlaced = p;
        return `已在 (${x}, ${y}) 向${{ up: "上", down: "下", left: "左", right: "右" }[direction]}滚了 ${amount} 格。${after}`;
      }),
    ),

    tool(
      "type_text",
      "在当前有焦点的输入框里打字（支持中文，不经过输入法）。换行会按回车。先点一下输入框让它获得焦点。",
      { text: z.string().min(1).max(5000) },
      act(async ({ text: t }) => {
        // Each request stays well below the helper timeout; permit cancellation
        // and the user's corner stop between chunks without splitting surrogate pairs.
        const characters = [...t];
        for (let offset = 0; offset < characters.length; offset += 200) {
          await guard();
          const chunk = characters.slice(offset, offset + 200).join("");
          await backend.request("type", Buffer.from(chunk, "utf8").toString("base64"));
        }
        return `已输入 ${[...t].length} 个字。`;
      }),
    ),

    tool(
      "press_keys",
      "按一个键或组合键，例如 enter、esc、tab、ctrl+c、ctrl+shift+esc、alt+tab、alt+f4、win+r、win+d、f5、up、pagedown。",
      {
        keys: z.string().min(1).describe("用 + 连接的组合键"),
        repeat: z.number().int().min(1).max(50).optional().describe("重复按几次，默认 1"),
      },
      act(async ({ keys, repeat = 1 }) => {
        const spec = encodeCombo(parseCombo(keys));
        for (let i = 0; i < repeat; i++) {
          await guard();
          await backend.request("keys", spec);
        }
        return `已按下 ${keys}${repeat > 1 ? ` ×${repeat}` : ""}。`;
      }),
    ),

    tool(
      "list_windows",
      "列出桌面上打开的窗口（编号、程序名、标题、位置），可以配合 focus_window 切换窗口。",
      {},
      look(async () => {
        const raw = Buffer.from((await backend.request("windows"))[0] ?? "", "base64").toString("utf8");
        const d = await display(0);
        const view = viewOf(d, maxW, maxH);
        const rows = raw
          .split("\n")
          .filter(Boolean)
          .slice(0, 60)
          .map((line) => {
            const [id, proc, rect, state, title] = line.split("\t");
            const [x, y] = rect.split(",").map(Number);
            const at = toView(d, view, x + 8, y + 8);
            const tag = state === "min" ? "（最小化）" : state === "front" ? "（当前窗口）" : "";
            return `${id} | ${proc || "?"} | ${title}${tag}${at ? ` | 左上角约 (${at.x}, ${at.y})` : ""}`;
          });
        return text(rows.length ? `编号 | 程序 | 标题\n${rows.join("\n")}` : "没有找到可见的窗口。");
      }),
      { annotations: { readOnlyHint: true } },
    ),

    tool(
      "focus_window",
      "把某个窗口切到最前面（编号来自 list_windows），最小化的会还原。",
      { id: z.string().regex(/^\d+$/).describe("list_windows 里的编号") },
      act(async ({ id }) => {
        await backend.request("focus", id);
        return `窗口 ${id} 已切到前面。${after}`;
      }),
    ),

    tool(
      "wait",
      "等一会儿（程序启动、网页加载、动画播放时用），然后再截图看。",
      { seconds: z.number().min(0.1).max(15) },
      look(async ({ seconds }) => {
        await new Promise((r) => setTimeout(r, seconds * 1000));
        return text(`等了 ${seconds} 秒。`);
      }),
      { annotations: { readOnlyHint: true } },
    ),
  ];
}

/** 放大看区域时，小区域放大到最多 2 倍、不超过上限 */
function fitView2(width: number, height: number, maxW: number, maxH: number) {
  const scale = Math.min(2, maxW / width, maxH / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function createDesktopServer(backend: DesktopBackend, opts: DesktopOptions = {}) {
  return createSdkMcpServer({ name: DESKTOP_SERVER, version: "1.0.0", tools: desktopTools(backend, opts) });
}
