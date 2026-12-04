// 自定义语音识别接入模板（"module" 提供者）
//
// 用法：复制这个文件（比如叫 my-asr.mjs），在 transcribe 里调用你的识别模型，
// 然后在 config.json 里设置：
//
//   "stt": {
//     "provider": "module",
//     "path": "stt-plugins/my-asr.mjs",   // 相对项目根目录，也可以写绝对路径
//     "options": { "language": "zh" }     // 原样传给 createStt(options)
//   }
//
// 改完代码后，在托盘菜单点“重新加载语音设置”就能生效，不用重启。
//
// 接口约定：
//   export function createStt(options) -> { transcribe(audio) }
//   audio = {
//     samples,     // Float32Array，单声道 PCM，取值 [-1, 1]
//     sampleRate,  // 16000
//     wav,         // 同一段音频的 16 位 WAV（Buffer），可以直接上传
//   }
//   transcribe 返回（或 Promise 返回）识别出的文字字符串，或 { text }。
//   抛出异常时，气泡里会显示错误原因。
//
// 下面的示例不调用任何模型，只报告录到了多长的音频，用来确认接入流程是通的。

export function createStt(options = {}) {
  return {
    async transcribe({ samples, sampleRate, wav }) {
      // ===== 在这里换成你的模型调用 =====
      // 例 1：本地 HTTP 服务（上传 WAV，返回 JSON { text }）
      //   const res = await fetch("http://127.0.0.1:8000/asr", {
      //     method: "POST",
      //     headers: { "content-type": "audio/wav" },
      //     body: wav,
      //   });
      //   if (!res.ok) throw new Error(`HTTP ${res.status}`);
      //   return (await res.json()).text;
      //
      // 例 2：调用命令行程序
      //   const { execFile } = await import("node:child_process");
      //   const fs = await import("node:fs/promises");
      //   await fs.writeFile("speech.wav", wav);
      //   return await new Promise((ok, fail) =>
      //     execFile("your-asr.exe", ["speech.wav"], (e, stdout) => (e ? fail(e) : ok(stdout.trim()))));
      // ================================

      const seconds = (samples.length / sampleRate).toFixed(1);
      return `（示例插件）收到 ${seconds} 秒录音，语言设置 ${options.language ?? "未指定"}`;
    },
  };
}
