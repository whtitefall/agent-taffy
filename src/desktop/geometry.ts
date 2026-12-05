/**
 * 截图坐标和屏幕物理像素之间的换算。
 * 截图会缩小到不超过 maxWidth x maxHeight，模型看到的、给出的坐标都是缩小后那张图上的像素。
 */

export interface Display {
  index: number;
  /** 物理像素，相对整个虚拟桌面（副屏可能是负数） */
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

export interface View {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 辅助进程返回 "x,y,w,h,primary|..."，主屏排在第一个 */
export function parseScreens(text: string): Display[] {
  const list = text
    .split("|")
    .filter(Boolean)
    .map((part, index) => {
      const [x, y, width, height, primary] = part.split(",").map(Number);
      return { index, x, y, width, height, primary: primary === 1 };
    });
  if (!list.length || list.some((d) => !(d.width > 0 && d.height > 0))) throw new Error(`读不到屏幕信息：${text}`);
  return list;
}

/** 等比缩小到能放进 maxWidth x maxHeight，不放大 */
export function fitView(width: number, height: number, maxWidth: number, maxHeight: number): View {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function viewOf(d: Display, maxWidth: number, maxHeight: number): View {
  return fitView(d.width, d.height, maxWidth, maxHeight);
}

/** 截图上的点 -> 屏幕物理像素 */
export function toPhysical(d: Display, view: View, x: number, y: number): { x: number; y: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= view.width || y >= view.height) {
    throw new Error(`坐标 (${x}, ${y}) 超出了屏幕 ${d.index} 的截图范围（${view.width}x${view.height}）`);
  }
  return {
    x: d.x + Math.min(d.width - 1, Math.round((x * d.width) / view.width)),
    y: d.y + Math.min(d.height - 1, Math.round((y * d.height) / view.height)),
  };
}

/** 屏幕物理像素 -> 截图上的点；不在这块屏幕上返回 null */
export function toView(d: Display, view: View, px: number, py: number): { x: number; y: number } | null {
  if (px < d.x || py < d.y || px >= d.x + d.width || py >= d.y + d.height) return null;
  return {
    x: Math.min(view.width - 1, Math.round(((px - d.x) * view.width) / d.width)),
    y: Math.min(view.height - 1, Math.round(((py - d.y) * view.height) / d.height)),
  };
}

/** 截图上的一块区域 -> 屏幕物理像素区域（裁到屏幕内） */
export function regionToPhysical(d: Display, view: View, r: Rect): Rect {
  const x2 = Math.min(r.x + r.width, view.width);
  const y2 = Math.min(r.y + r.height, view.height);
  if (r.width <= 0 || r.height <= 0 || r.x < 0 || r.y < 0 || r.x >= x2 || r.y >= y2) {
    throw new Error(`区域 (${r.x}, ${r.y}, ${r.width}x${r.height}) 不在截图范围（${view.width}x${view.height}）内`);
  }
  const left = d.x + Math.floor((r.x * d.width) / view.width);
  const top = d.y + Math.floor((r.y * d.height) / view.height);
  const right = d.x + Math.ceil((x2 * d.width) / view.width);
  const bottom = d.y + Math.ceil((y2 * d.height) / view.height);
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}
