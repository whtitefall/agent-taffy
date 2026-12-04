// 自定义语音模型接入模板（"module" 提供者）
//
// 用法：复制这个文件（比如叫 my-voice.mjs），在 synthesize 里调用你的语音模型，
// 然后在 config.json 里设置：
//
//   "tts": {
//     "provider": "module",
//     "path": "tts-plugins/my-voice.mjs",   // 相对项目根目录，也可以写绝对路径
//     "options": { "pitch": 1.2 },          // 原样传给 createTts(options)
//     "fallback": true                      // 出错时改用默认音色，默认就是 true
//   }
//
// 改完代码后，在托盘菜单点“重新加载语音设置”就能生效，不用重启；点“试听语音”听效果。
//
// 接口约定：
//   export function createTts(options) -> { synthesize(text) }
//   synthesize(text) 返回（或 Promise 返回）：
//     { audio, mime }  audio 可以是 Buffer / Uint8Array / ArrayBuffer，mime 如 "audio/wav"、"audio/mpeg"
//     null             这句不朗读
//   抛出异常 -> 开了 fallback 就用默认音色读这句，并在气泡里提示一次错误。
//
// 下面的示例不调用任何模型，只为每句话生成一声提示音，用来确认接入流程是通的。
// 请只接入你有使用权的声音。

export function createTts(options = {}) {
  const sampleRate = 24000;

  return {
    async synthesize(text) {
      // ===== 在这里换成你的模型调用 =====
      // 例 1：本地 HTTP 服务
      //   const res = await fetch("http://127.0.0.1:8000/tts", {
      //     method: "POST",
      //     headers: { "content-type": "application/json" },
      //     body: JSON.stringify({ text, ...options }),
      //   });
      //   if (!res.ok) throw new Error(`HTTP ${res.status}`);
      //   return { audio: await res.arrayBuffer(), mime: "audio/wav" };
      //
      // 例 2：调用命令行程序，生成文件后读回来
      //   const { execFile } = await import("node:child_process");
      //   const fs = await import("node:fs/promises");
      //   await new Promise((ok, fail) => execFile("your-tts.exe", ["--out", "out.wav", text], (e) => (e ? fail(e) : ok())));
      //   return { audio: await fs.readFile("out.wav"), mime: "audio/wav" };
      // ================================

      const seconds = Math.min(0.15 + text.length * 0.01, 0.6);
      return { audio: tone(880 * (options.pitch ?? 1), seconds, sampleRate), mime: "audio/wav" };
    },
  };
}

/** 生成一段带淡入淡出的正弦波 WAV（16 位单声道） */
function tone(freq, seconds, sampleRate) {
  const n = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // 单声道
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  const fade = Math.min(n / 4, sampleRate * 0.02);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / fade, (n - i) / fade);
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.3 * env * 32767), 44 + i * 2);
  }
  return buf;
}
