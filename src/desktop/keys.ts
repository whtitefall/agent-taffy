/** 把 "ctrl+shift+esc" 这样的组合键解析成 Windows 虚拟键码 */

export interface KeyStroke {
  vk: number;
  /** 方向键、Home/End、Delete 等需要带“扩展键”标志，否则会被当成小键盘按键 */
  extended: boolean;
}

const MODIFIERS: Record<string, number> = {
  ctrl: 0x11, control: 0x11,
  shift: 0x10,
  alt: 0x12, menu: 0x12, option: 0x12,
  win: 0x5b, windows: 0x5b, meta: 0x5b, cmd: 0x5b, super: 0x5b, command: 0x5b,
};

const EXTENDED = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x5b, 0x5c, 0x5d, 0x6f, 0x90, 0xa3, 0xa5]);

const NAMED: Record<string, number> = {
  enter: 0x0d, return: 0x0d,
  esc: 0x1b, escape: 0x1b,
  tab: 0x09,
  space: 0x20, spacebar: 0x20,
  backspace: 0x08, back: 0x08,
  delete: 0x2e, del: 0x2e,
  insert: 0x2d, ins: 0x2d,
  home: 0x24, end: 0x23,
  pageup: 0x21, pgup: 0x21, pagedown: 0x22, pgdn: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  arrowup: 0x26, arrowdown: 0x28, arrowleft: 0x25, arrowright: 0x27,
  capslock: 0x14, numlock: 0x90, scrolllock: 0x91,
  printscreen: 0x2c, prtsc: 0x2c, pause: 0x13,
  apps: 0x5d, contextmenu: 0x5d,
  lwin: 0x5b, rwin: 0x5c, rctrl: 0xa3, rcontrol: 0xa3, ralt: 0xa5, lshift: 0xa0, rshift: 0xa1,
  volumeup: 0xaf, volumedown: 0xae, volumemute: 0xad, mute: 0xad,
  playpause: 0xb3, nexttrack: 0xb0, prevtrack: 0xb1, mediastop: 0xb2,
  plus: 0xbb, minus: 0xbd, comma: 0xbc, period: 0xbe,
};

/** 美式键盘上的符号键 */
const PUNCT: Record<string, number> = {
  ";": 0xba, "=": 0xbb, ",": 0xbc, "-": 0xbd, ".": 0xbe, "/": 0xbf, "`": 0xc0,
  "[": 0xdb, "\\": 0xdc, "]": 0xdd, "'": 0xde,
};

function keyCode(name: string): number | undefined {
  const k = name.toLowerCase();
  if (k in MODIFIERS) return MODIFIERS[k];
  if (k in NAMED) return NAMED[k];
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(k)) return 0x6f + Number(k.slice(1));
  if (/^[a-z]$/.test(k)) return k.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(k)) return k.charCodeAt(0);
  if (/^num[0-9]$/.test(k)) return 0x60 + Number(k.slice(3));
  if (k in PUNCT) return PUNCT[k];
  return undefined;
}

/** 解析一个组合键；修饰键排在前面先按下，松开时反过来 */
export function parseCombo(combo: string): KeyStroke[] {
  const raw = combo.trim();
  if (!raw) throw new Error("没有给要按的键");
  // "ctrl++" 里最后那个 + 是加号键本身
  const names = raw === "+" ? ["+"] : raw.replace(/\+\+$/, "+plus").split("+").map((s) => s.trim()).filter(Boolean);
  const mods: KeyStroke[] = [];
  const keys: KeyStroke[] = [];
  for (const name of names) {
    const vk = name === "+" ? 0xbb : keyCode(name);
    if (vk === undefined) throw new Error(`不认识的按键“${name}”。打字请用 type_text，组合键写成 ctrl+c、alt+tab、win+r 这样`);
    const stroke = { vk, extended: EXTENDED.has(vk) };
    (Object.values(MODIFIERS).includes(vk) ? mods : keys).push(stroke);
  }
  return [...mods, ...keys];
}

/** 发给辅助进程的格式："vk:扩展,vk:扩展" */
export function encodeCombo(strokes: KeyStroke[]): string {
  return strokes.map((s) => `${s.vk}:${s.extended ? 1 : 0}`).join(",");
}
