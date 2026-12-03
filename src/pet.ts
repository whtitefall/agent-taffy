import { app } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Codex 宠物包格式（v1）：
 *   pet.json        { id, displayName, description, spritesheetPath }
 *   spritesheet.webp  8 列 × 9 行，每格 192×208，共 1536×1872
 * 每一行是一个动作，列数和每帧时长见 ANIMATIONS。
 */
export const CELL_W = 192;
export const CELL_H = 208;

export type PetState =
  | "idle"
  | "running-right"
  | "running-left"
  | "waving"
  | "jumping"
  | "failed"
  | "waiting"
  | "running"
  | "review";

export interface Animation {
  row: number;
  durations: number[];
}

const seq = (n: number, each: number, last: number) => [...Array(n - 1).fill(each), last];

export const ANIMATIONS: Record<PetState, Animation> = {
  idle: { row: 0, durations: [280, 110, 110, 140, 140, 320] },
  "running-right": { row: 1, durations: seq(8, 120, 220) },
  "running-left": { row: 2, durations: seq(8, 120, 220) },
  waving: { row: 3, durations: seq(4, 140, 280) },
  jumping: { row: 4, durations: seq(5, 140, 280) },
  failed: { row: 5, durations: seq(8, 140, 240) },
  waiting: { row: 6, durations: seq(6, 150, 260) },
  running: { row: 7, durations: seq(6, 120, 220) },
  review: { row: 8, durations: seq(6, 150, 280) },
};

export interface PetManifest {
  id: string;
  displayName: string;
  description?: string;
  spritesheetPath: string;
}

export interface LoadedPet {
  manifest: PetManifest;
  /** spritesheet 的 data: URL，渲染进程直接用 */
  spritesheetDataUrl: string;
  dir: string;
}

function candidates(configured: string): string[] {
  const list: string[] = [];
  if (configured) list.push(configured);
  const appRoot = app.getAppPath();
  list.push(path.join(appRoot, "pets", "ace-taffy"));
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  list.push(path.join(codexHome, "pets", "ace-taffy"));
  // 兜底：pets/ 或 ~/.codex/pets/ 下第一个合法的宠物包
  for (const root of [path.join(appRoot, "pets"), path.join(codexHome, "pets")]) {
    try {
      for (const d of fs.readdirSync(root)) list.push(path.join(root, d));
    } catch {
      /* 目录不存在 */
    }
  }
  return list;
}

export function loadPet(configuredDir: string): LoadedPet | null {
  for (const dir of candidates(configuredDir)) {
    const manifestPath = path.join(dir, "pet.json");
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as PetManifest;
      const sheet = path.join(dir, manifest.spritesheetPath || "spritesheet.webp");
      const ext = path.extname(sheet).slice(1).toLowerCase() || "webp";
      const b64 = fs.readFileSync(sheet).toString("base64");
      return { manifest, dir, spritesheetDataUrl: `data:image/${ext};base64,${b64}` };
    } catch (e) {
      console.warn(`[pet] 跳过 ${dir}:`, e);
    }
  }
  return null;
}
