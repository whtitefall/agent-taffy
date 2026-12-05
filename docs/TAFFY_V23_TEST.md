# Taffy Bert-VITS2 2.3 独立测试

本测试使用 [MelodyYuuka/Taffy-Bert](https://huggingface.co/spaces/MelodyYuuka/Taffy-Bert)，固定 revision `cca6805437829e9760ac8f05fe91fabc750808a3`，主权重 `Data/Taffy/models/G_11100.pth`。适配器遵循该版本的中文预处理、三路 BERT 输入和推理参数，保留原有 9880 服务。

## 范围和目录

- 测试服务：`http://127.0.0.1:9881`；原服务仍是 `http://127.0.0.1:9880`。
- 独立 Python 3.11 环境、模型与日志：`%LOCALAPPDATA%\agent-taffy\tts-v23`。
- 安装脚本不改写桌宠的 `config.json`，也不替换默认模型。
- 当前仅启用 `ZH` 中文，可传 `style_text`、`style_weight`；未部署日英推理资源。
- 中文 BERT 可从原部署复制，经大小与 SHA256 校验后独立保存；不会改动旧文件。没有可复用文件时自动下载。
- 不执行原仓库的多语言自动下载入口，不安装未用于推理的 CLAP/WavLM 模型。固定源码中未使用的 `VectorQuantize` 导入有检查和失败保护。

## 安装与启动

先满足 [本地部署手册](LOCAL_DEPLOYMENT.md) 的 Windows、Node 和 Python 3.11 要求，再运行：

```powershell
npm ci
npm run tts:v23:setup
npm.cmd run tts:v23:start -- -Background
Invoke-RestMethod http://127.0.0.1:9881/health
npm run voice:v23:check
```

健康信息应包含 `ready: true`、`model_version: "2.3"`、`checkpoint: "G_11100.pth"`、`languages: ["ZH"]` 和 `sample_rate: 44100`。

`voice:v23:check` 合成默认短句并用 SenseVoice 回检。识别不同会返回非零退出码，并保留打印出的音频路径；应检查原音频与识别文字，不要通过篡改预期文本掩盖差异。自动识别结果只是可懂度参考，不能代替主观音质评价。

CPU 安装与显式 CPU 启动：

```powershell
npm.cmd run tts:v23:setup -- -CpuOnly
npm.cmd run tts:v23:start -- -Background -Device cpu
```

安装脚本支持 `-Python`、`-DataDir`、`-ReuseBertDir`、`-CpuOnly`；启动脚本支持 `-DataDir`、`-Port`、`-Device`、`-Background`。更换目录后每次启动应传入同一目录。重装依赖或切换 CPU/CUDA 前先停止对应测试服务，避免 Windows DLL 占用。

## 同文性能和试听

先确保 9880 和 9881 均健康。使用测试环境的 Python：

```powershell
& "$env:LOCALAPPDATA\agent-taffy\tts-v23\venv\Scripts\python.exe" -X utf8 `
  scripts/benchmark-tts.py --matched-params --load-seconds 8
```

脚本先分别预热短句、长句，再以交替顺序各测至少三轮，保存每次 WAV 与 `results.json`。`--matched-params` 统一使用 `sdp_ratio=0.2`、`noise_scale=0.6`、`noise_scale_w=0.8`、`length_scale=1`；省略该选项则保留两套服务各自的默认值。

结果默认写到 `%LOCALAPPDATA%\agent-taffy\tts-v23\comparison\<时间与随机编号>`，包含：

- `old-short-*.wav`、`v23-short-*.wav`：同一句中文的旧版和新版试听。
- `old-long-*.wav`、`v23-long-*.wav`：较长文本。
- `results.json`：HTTP 合成耗时中位数、音频时长、RTF 和服务身份。
- `old-gpu.csv`、`v23-gpu.csv`：持续生成期间的 GPU 采样。

RTF 是合成耗时除以音频时长，越小表示生成速度越快。GPU 指标是整张显卡读数；两模型同时驻留时显存包含两者，不能将总显存直接归到正在测的模型。驱动采样窗口也可能平滑短时使用率。

可通过 `--output-dir`、`--runs`、`--load-seconds`、`--old-url`、`--new-url` 自定义测试。该检查不调用 Claude，不记录真实麦克风。

批量用 SenseVoice 回检测量音频：

```powershell
$comparison = Get-ChildItem "$env:LOCALAPPDATA\agent-taffy\tts-v23\comparison" -Directory |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
node scripts/transcribe-comparison.mjs (Join-Path $comparison.FullName "results.json") --all
```

结果保存为该目录的 `asr-results.json`，包括每条原文、识别文字、编辑距离和字符错误率 CER。省略 `--all` 只处理短句。脚本保留原文，识别错字会如实记录；CER 同时受 TTS 发音、ASR 与样本数量影响，不是主观音质评分。

## 本机测试记录：2026-12-04

RTX 4070 12GB、CUDA PyTorch 2.5.1，中文精简适配，两个服务同时驻留。数据位于 comparison 下的 `20261205T004931Z-f8c6a7`（目录名使用 UTC，日期与本地时区不同）。同一参数 `0.2 / 0.6 / 0.8 / 1`，预热后交替测量三轮，表中耗时为中位数：

| 测试 | 原版 G_15800 | 2.3 G_11100 |
| --- | ---: | ---: |
| 17 字符短句，合成耗时 | 0.087 秒 | 0.098 秒 |
| 117 字符长句，合成耗时 | 0.231 秒 | 0.274 秒 |
| 长句输出音频时长 | 23.90 秒 | 25.30 秒 |
| 短句规范化后完全回检匹配 | 2/3 | 3/3 |
| 长句合计回检 CER | 2.83% | 4.72% |
| 连续生成约 8 秒时整卡平均 GPU 使用率 | 86.1% | 80.7% |

GPU 峰值均为 100%，两服务同时驻留、预热后的整卡显存峰值为 6723MiB，不能据此推断任一模型单独的显存占用。

另以 2.3 自身默认参数 `0.5 / 0.6 / 0.9 / 1` 检查三条短句，2/3 完全匹配，一条被识别为“我们一起重新散步吧”。统一参数与默认参数样本均很少，结果不代表稳定的优劣排序；应结合保存的 WAV 实际试听。首次默认短句测试也曾出现一字偏差，核心推理参数经核对与固定上游 2.3 一致。

## 桌宠试用和恢复

试听后需要让桌宠使用新版时，备份并修改配置中的 `tts`，然后从托盘重新加载语音设置，或退出后重启桌宠：

```json
"tts": {
  "provider": "http",
  "url": "http://127.0.0.1:9881/tts",
  "localService": { "version": "2.3", "device": "auto" },
  "method": "POST",
  "body": {
    "text": "{text}", "speaker": "永雏塔菲", "language": "ZH",
    "sdp_ratio": 0.5, "noise_scale": 0.6, "noise_scale_w": 0.9, "length_scale": 1
  },
  "timeoutMs": 120000,
  "fallback": false
}
```

恢复原版时还原备份，或将 URL 改回 9880、`speaker` 改回 `taffy`，移除新版独有字段并恢复原参数。`npm run start:local` 仍只启动原版服务；新版试用需先启动 9881，再运行 `npm start`。

停止后台测试服务时，按 [进程核实流程](LOCAL_DEPLOYMENT.md#文件位置和服务生命周期) 查询 9881 的实际监听 PID，确认命令行是本项目 `taffy-v23-server.py` 后再停止。不要直接结束未知端口占用进程。
