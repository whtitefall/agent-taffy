import fs from "node:fs";
import path from "node:path";

/**
 * 塔菲的长期记忆：主人的习惯偏好、常用路径、待办和其他值得记住的事。
 * 存在 userData\memory.json，跨对话、跨重启都在。只在本机，不上传到别处（除了每轮对话
 * 会作为提示词的一部分发给 Claude）。
 */

export const MEMORY_KINDS = ["preference", "habit", "path", "todo", "fact"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const KIND_LABELS: Record<MemoryKind, string> = {
  preference: "喜好和称呼",
  habit: "习惯",
  path: "常用路径",
  todo: "待办",
  fact: "其他",
};

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  text: string;
  /** 只有待办用：完成时间（ISO 字符串） */
  doneAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface MemoryFile {
  version: 1;
  nextId: number;
  entries: MemoryEntry[];
}

export const MAX_TEXT = 300;
export const MAX_ENTRIES = 200;
/** 完成的待办留多久（之后自动清掉） */
const DONE_TODO_DAYS = 14;

export type MemoryResult =
  | { ok: true; entry: MemoryEntry; note?: string }
  | { ok: false; error: string };

export class MemoryStore {
  private data: MemoryFile;
  private listeners = new Set<() => void>();

  constructor(
    readonly file: string,
    private now: () => Date = () => new Date(),
  ) {
    this.data = this.load();
    if (this.pruneDoneTodos()) this.save();
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  list(): MemoryEntry[] {
    return this.data.entries.map((e) => ({ ...e }));
  }

  get size(): number {
    return this.data.entries.length;
  }

  get(id: string): MemoryEntry | undefined {
    const e = this.data.entries.find((x) => x.id === id);
    return e && { ...e };
  }

  add(kind: unknown, text: unknown): MemoryResult {
    const k = asKind(kind);
    const t = cleanText(text);
    if (!k) return { ok: false, error: `分类只能是 ${MEMORY_KINDS.join(" / ")}` };
    if (!t) return { ok: false, error: "要记的内容是空的" };
    const same = this.data.entries.find((e) => e.kind === k && normalize(e.text) === normalize(t) && !e.doneAt);
    if (same) return { ok: true, entry: { ...same }, note: "这条本来就记着" };
    if (this.data.entries.length >= MAX_ENTRIES && !this.dropOldestDoneTodo()) {
      return { ok: false, error: `记忆满了（最多 ${MAX_ENTRIES} 条），先忘掉一些旧的` };
    }
    const stamp = this.now().toISOString();
    const entry: MemoryEntry = { id: `m${this.data.nextId++}`, kind: k, text: t, createdAt: stamp, updatedAt: stamp };
    this.data.entries.push(entry);
    this.commit();
    return { ok: true, entry: { ...entry } };
  }

  update(id: unknown, changes: { text?: unknown; kind?: unknown }): MemoryResult {
    const e = this.find(id);
    if (!e) return { ok: false, error: `没有编号为 ${String(id)} 的记忆` };
    // Validate the complete update before changing the stored entry.
    let text: string | undefined;
    if (changes.text !== undefined) {
      text = cleanText(changes.text);
      if (!text) return { ok: false, error: "新内容是空的" };
    }
    let kind: MemoryKind | null | undefined;
    if (changes.kind !== undefined) {
      kind = asKind(changes.kind);
      if (!kind) return { ok: false, error: `分类只能是 ${MEMORY_KINDS.join(" / ")}` };
    }
    if (text !== undefined) e.text = text;
    if (kind !== undefined && kind !== null) {
      e.kind = kind;
      if (kind !== "todo") delete e.doneAt;
    }
    e.updatedAt = this.now().toISOString();
    this.commit();
    return { ok: true, entry: { ...e } };
  }

  /** 待办标成完成（done 为 false 时恢复成未完成） */
  complete(id: unknown, done = true): MemoryResult {
    const e = this.find(id);
    if (!e) return { ok: false, error: `没有编号为 ${String(id)} 的记忆` };
    if (e.kind !== "todo") return { ok: false, error: `${e.id} 不是待办` };
    const stamp = this.now().toISOString();
    if (done) e.doneAt = stamp;
    else delete e.doneAt;
    e.updatedAt = stamp;
    this.commit();
    return { ok: true, entry: { ...e } };
  }

  remove(id: unknown): MemoryResult {
    const e = this.find(id);
    if (!e) return { ok: false, error: `没有编号为 ${String(id)} 的记忆` };
    this.data.entries = this.data.entries.filter((x) => x !== e);
    this.commit();
    return { ok: true, entry: { ...e } };
  }

  clear(): void {
    this.data.entries = [];
    this.commit();
  }

  /** 给系统提示词用的“塔菲记得的事”，没有记忆时返回空字符串 */
  promptSection(): string {
    const open = this.data.entries.filter((e) => !e.doneAt);
    if (!open.length) return "";
    const lines: string[] = [];
    for (const kind of MEMORY_KINDS) {
      const items = open.filter((e) => e.kind === kind);
      if (!items.length) continue;
      lines.push(`### ${KIND_LABELS[kind]}`);
      for (const e of items) lines.push(`- [${e.id}] ${e.text}${kind === "todo" ? `（记于 ${e.createdAt.slice(0, 10)}）` : ""}`);
    }
    return lines.join("\n");
  }

  private find(id: unknown): MemoryEntry | undefined {
    if (typeof id !== "string") return undefined;
    const key = id.trim().replace(/^\[|\]$/g, "");
    return this.data.entries.find((e) => e.id === key);
  }

  private commit() {
    this.save();
    for (const cb of this.listeners) {
      try {
        cb();
      } catch (e) {
        console.warn("[memory] listener", e);
      }
    }
  }

  private dropOldestDoneTodo(): boolean {
    const done = this.data.entries.filter((e) => e.doneAt).sort((a, b) => a.doneAt!.localeCompare(b.doneAt!));
    if (!done.length) return false;
    this.data.entries = this.data.entries.filter((e) => e !== done[0]);
    return true;
  }

  private pruneDoneTodos(): boolean {
    const cutoff = this.now().getTime() - DONE_TODO_DAYS * 86_400_000;
    const before = this.data.entries.length;
    this.data.entries = this.data.entries.filter((e) => !e.doneAt || Date.parse(e.doneAt) >= cutoff);
    return this.data.entries.length !== before;
  }

  private load(): MemoryFile {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      return { version: 1, nextId: 1, entries: [] };
    }
    try {
      return sanitize(JSON.parse(raw));
    } catch (e) {
      // 文件坏了：留一份备份再从空白开始，别把主人的记忆悄悄覆盖掉
      const backup = `${this.file}.broken-${Date.now()}`;
      try {
        fs.copyFileSync(this.file, backup);
      } catch {
        /* ignore */
      }
      console.warn(`[memory] memory.json 读不了，已备份到 ${backup}`, e);
      return { version: 1, nextId: 1, entries: [] };
    }
  }

  /** 先写临时文件再改名，写到一半断电也不会把记忆写坏 */
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
}

function sanitize(input: unknown): MemoryFile {
  const obj = (input ?? {}) as Partial<MemoryFile>;
  const entries: MemoryEntry[] = [];
  const seen = new Set<string>();
  let maxId = 0;
  for (const raw of Array.isArray(obj.entries) ? obj.entries : []) {
    const e = (raw ?? {}) as Partial<MemoryEntry>;
    const kind = asKind(e.kind);
    const text = cleanText(e.text);
    if (!kind || !text || typeof e.id !== "string" || !/^m\d+$/.test(e.id) || seen.has(e.id)) continue;
    seen.add(e.id);
    maxId = Math.max(maxId, Number(e.id.slice(1)));
    const createdAt = validDate(e.createdAt) ?? new Date(0).toISOString();
    entries.push({
      id: e.id,
      kind,
      text,
      createdAt,
      updatedAt: validDate(e.updatedAt) ?? createdAt,
      ...(kind === "todo" && validDate(e.doneAt) ? { doneAt: validDate(e.doneAt) } : {}),
    });
  }
  const nextId = Math.max(maxId + 1, Number.isInteger(obj.nextId) ? Number(obj.nextId) : 1);
  return { version: 1, nextId, entries: entries.slice(-MAX_ENTRIES) };
}

function asKind(v: unknown): MemoryKind | null {
  return typeof v === "string" && (MEMORY_KINDS as readonly string[]).includes(v) ? (v as MemoryKind) : null;
}

function cleanText(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

function normalize(t: string): string {
  return t.toLowerCase().replace(/[\s，。,.!！?？、]/g, "");
}

function validDate(v: unknown): string | undefined {
  return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined;
}
