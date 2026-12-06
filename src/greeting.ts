import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface Greeting { id: string; text: string }
interface Options { now?: () => Date; random?: () => number }
interface State { version: 1; recentIds: string[]; lastOpenedAt?: string }
type TimeOfDay = "morning" | "afternoon" | "evening" | "late";
type Visit = "first" | "quick" | "return" | "long";
const HISTORY_LIMIT = 16;
const QUICK_RETURN_MS = 15 * 60 * 1000;
const LONG_GAP_MS = 12 * 60 * 60 * 1000;

// Stable IDs are based on context and array position. Add future lines at the end.
const LINES: Record<Visit, readonly string[]> = {
  first: [
    "本小姐已经在桌边站好啦，今天想从哪件小事开始？",
    "先把这声招呼送到，再慢慢说说今天的安排，本小姐在这里。",
    "本小姐带着一点好奇来报到啦，想先聊聊还是一起做点事？",
    "这张桌面又热闹起来啦，有什么新想法，就叫本小姐一声。",
    "今天先不着急，本小姐在这里，陪你把眼前的小事慢慢理顺。",
    "先朝主人认真挥挥手，本小姐已经准备好，听听今天的小计划。",
    "本小姐到桌边报到啦，先轻松聊两句，再看看今天想做些什么。",
    "桌面搭档当然要好好打个招呼，有哪件事想和本小姐一起办？",
    "本小姐的桌边席位就绪啦，接下来想聊天还是做事都可以。",
    "本小姐先朝主人眨眨眼，接下来陪着你，把眼前的事情慢慢理清。",
    "先把这声招呼送给主人，本小姐就在桌边，等你说说今天的想法。",
    "本小姐今天也认真来报到啦，先向主人挥挥手，再一起慢慢开始。",
  ],
  quick: [
    "这么快又见面啦，本小姐刚站稳，正好接着陪你聊两句。",
    "转眼又碰面啦，本小姐还在桌边，接下来想先做些什么？",
    "刚刚才挥过手就又见面，本小姐再补一声招呼，欢迎回来。",
    "欢迎又回来啦，本小姐的桌边席位还热乎，随时听你安排。",
    "又见面啦，看来今天和本小姐挺有缘，想聊什么就开口吧。",
    "本小姐又来报到啦，短短一会儿不见，先给你挥个小手。",
    "这么快就回来啦，本小姐再打个招呼，咱们慢慢开始就好。",
    "桌面又热闹起来啦，本小姐已经就位，有新想法就告诉我。",
    "才一会儿又见到主人，本小姐的招呼也要跟上，欢迎回来。",
    "又把本小姐叫出来啦，正好伸个懒腰，再陪你做点小事情。",
    "欢迎回来，本小姐刚整理好表情，现在认真听听你的想法。",
    "本小姐又在桌边冒头啦，今天下一件小事，咱们一起看看？",
  ],
  return: [
    "本小姐准时来桌边报到啦，今天有什么想法，慢慢讲给我听。",
    "又见面啦，本小姐先挥挥手，陪你把接下来的事情慢慢理顺。",
    "欢迎回来，先把这声招呼收好，本小姐已经准备陪你忙一会儿。",
    "本小姐的桌边席位已经坐稳啦，想先聊聊天，还是一起做事？",
    "今天的桌面搭档已经上线，本小姐先站好，听听你的安排。",
    "先向主人挥个手，本小姐在这里，有件小事也可以一起想想。",
    "本小姐带着一点精神来报到啦，接下来想把时间花在哪里？",
    "又能在桌边碰面啦，本小姐先打个招呼，今天也慢慢来就好。",
    "欢迎回来，本小姐已经站好位置，随时准备听你说点新鲜事。",
    "本小姐先眨眨眼再报到，想做事就一起做，想聊天也欢迎。",
    "桌边有本小姐陪着啦，先选一件小事，咱们轻轻松松开始。",
    "本小姐又来当桌面搭档啦，先问候一声，再听听你今天的想法。",
  ],
  long: [
    "隔了一阵又见面啦，本小姐先挥挥手，今天想从哪里开始？",
    "好一阵没碰面啦，本小姐已经重新就位，先慢慢说说想法。",
    "欢迎回来，本小姐先认真报个到，接下来的事情咱们一起看。",
    "隔了些时间又见面，本小姐的招呼先送到，今天也慢慢来。",
    "本小姐又在桌边站好啦，歇过一阵再出发，想先做些什么？",
    "又能和主人碰面啦，本小姐先打个招呼，听听今天的新计划。",
    "这次见面先多挥一下手，本小姐准备好陪你，重新理理思路。",
    "欢迎再次回来，本小姐把桌边席位留好了，先轻松聊两句吧。",
    "隔了一会儿又碰面，本小姐已经精神就位，接下来听你的。",
    "本小姐重新来报到啦，先收好这声招呼，再挑一件小事开始。",
    "又见面真不错，本小姐先眨眨眼，陪你把今天的节奏找回来。",
    "好啦，本小姐回到桌边啦，先轻轻打个招呼，再一起慢慢开始。",
  ],
};

function context(now: Date, previous?: string): { time: TimeOfDay; visit: Visit; weekend: boolean } {
  const hour = now.getHours();
  const time = hour >= 5 && hour < 12 ? "morning" : hour < 18 && hour >= 12 ? "afternoon"
    : hour >= 18 && hour < 23 ? "evening" : "late";
  const last = previous ? Date.parse(previous) : NaN;
  const gap = now.getTime() - last;
  const visit = !Number.isFinite(last) ? "first" : gap >= 0 && gap < QUICK_RETURN_MS ? "quick"
    : gap >= LONG_GAP_MS ? "long" : "return";
  return { time, visit, weekend: now.getDay() === 0 || now.getDay() === 6 };
}

function pool(now: Date, previous?: string): Greeting[] {
  const { time, visit, weekend } = context(now, previous);
  const prefix: Record<TimeOfDay, string> = {
    morning: "早安，主人。", afternoon: "午后好，主人。", evening: "晚上好，主人。", late: "夜深啦，主人。",
  };
  return LINES[visit].map((line, index) => ({
    id: `${weekend ? "weekend" : "weekday"}:${time}:${visit}:${index}`,
    text: `${weekend ? "周末" : ""}${prefix[time]}${line}`,
  }));
}

/** Local startup variation only; this file contains no chat or personal memory. */
export class GreetingStore {
  private state: State | undefined;

  constructor(readonly file: string, private readonly options: Options = {}) {}

  private load(): State {
    try {
      if (fs.statSync(this.file).size > 16384) return { version: 1, recentIds: [] };
      const value = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<State> | null;
      if (!value || value.version !== 1 || !Array.isArray(value.recentIds)) return { version: 1, recentIds: [] };
      return {
        version: 1,
        recentIds: value.recentIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 80).slice(-HISTORY_LIMIT),
        ...(typeof value.lastOpenedAt === "string" && Number.isFinite(Date.parse(value.lastOpenedAt)) ? { lastOpenedAt: value.lastOpenedAt } : {}),
      };
    } catch { return { version: 1, recentIds: [] }; }
  }

  private save(state: State): void {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { encoding: "utf8", flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } catch {
      // A locked/unwritable state file must not stop the pet's greeting. The
      // current instance still keeps history; successful future writes restore it.
      try { fs.unlinkSync(temporary); } catch {}
    }
  }

  next(): Greeting {
    const state = this.state ??= this.load();
    const supplied = this.options.now?.() ?? new Date();
    const now = supplied instanceof Date && Number.isFinite(supplied.getTime()) ? supplied : new Date();
    const greetings = pool(now, state.lastOpenedAt);
    const lastId = state.recentIds.at(-1);
    let eligible = greetings.filter((greeting) => !state.recentIds.includes(greeting.id));
    if (!eligible.length) {
      // Once a context's pool is exhausted, reuse its least recently seen line.
      const oldest = Math.min(...greetings.filter((greeting) => greeting.id !== lastId).map((greeting) => state.recentIds.lastIndexOf(greeting.id)));
      eligible = greetings.filter((greeting) => greeting.id !== lastId && state.recentIds.lastIndexOf(greeting.id) === oldest);
    }
    let random = 0;
    try { random = this.options.random?.() ?? Math.random(); } catch {}
    if (!Number.isFinite(random)) random = 0;
    const selected = eligible[Math.floor(Math.max(0, Math.min(1 - Number.EPSILON, random)) * eligible.length)]!;
    const next: State = {
      version: 1, recentIds: [...state.recentIds, selected.id].slice(-HISTORY_LIMIT), lastOpenedAt: now.toISOString(),
    };
    this.state = next;
    this.save(next);
    return selected;
  }
}
