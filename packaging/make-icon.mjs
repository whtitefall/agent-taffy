// 生成应用图标 build/icon.ico 和 build/icon.png：
// 取本机塔菲宠物素材里待机动作的第一帧。素材只供个人使用，生成的图标不提交（见 .gitignore）。
// 找不到素材时画一个粉色的默认图标，保证打包不会因此失败。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import pngToIco from "png-to-ico";

const CELL_W = 192;
const CELL_H = 208;
const outDir = path.resolve("build");
fs.mkdirSync(outDir, { recursive: true });

function findSheet() {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const dirs = [process.env.TAFFY_PET_DIR, path.resolve("pets", "ace-taffy"), path.join(codexHome, "pets", "ace-taffy")];
  for (const dir of dirs.filter(Boolean)) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, "pet.json"), "utf8"));
      const sheet = path.resolve(dir, meta.spritesheetPath || "spritesheet.webp");
      if (fs.existsSync(sheet)) return sheet;
    } catch {
      // 这个目录没有合法的宠物包，看下一个
    }
  }
  return null;
}

// 默认图标：粉色圆形（直接画像素，不依赖字体或 SVG）
function fallbackIcon() {
  const size = 256;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - 127.5, y - 127.5) > 120) continue;
      const i = (y * size + x) * 4;
      pixels[i] = 0xe8;
      pixels[i + 1] = 0x6a;
      pixels[i + 2] = 0xa6;
      pixels[i + 3] = 0xff;
    }
  }
  return sharp(pixels, { raw: { width: size, height: size, channels: 4 } }).png().toBuffer();
}

let base;
const sheet = findSheet();
if (sheet) {
  const cell = await sharp(sheet).extract({ left: 0, top: 0, width: CELL_W, height: CELL_H }).png().toBuffer();
  try {
    base = await sharp(cell).trim().png().toBuffer(); // 去掉四周的透明边
  } catch {
    base = cell;
  }
  console.log(`图标取自 ${sheet}`);
} else {
  base = await fallbackIcon();
  console.warn("没找到塔菲的宠物素材，用默认的粉色图标");
}

const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = [];
for (const size of sizes) {
  pngs.push(await sharp(base).resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer());
}
fs.writeFileSync(path.join(outDir, "icon.png"), pngs.at(-1));
fs.writeFileSync(path.join(outDir, "icon.ico"), await pngToIco(pngs));
console.log("已生成 build/icon.ico 和 build/icon.png");
