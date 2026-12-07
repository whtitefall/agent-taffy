# 本地部署手册（Windows / Agent）

从全新克隆开始，按本文顺序部署。所有命令在项目根目录的 PowerShell 中执行，每一步成功后再继续；原生命令的退出码可通过 `$LASTEXITCODE` 检查。

## 运行结构与环境

`麦克风 → SenseVoice（本机 CPU）→ Claude（在线）→ Taffy-Bert-VITS2（本机 CUDA/CPU）→ 扬声器`

| 项目 | 要求或位置 |
| --- | --- |
| 系统 | Windows 10/11 x64；当前安装/启动脚本不面向 Linux、macOS |
| Node.js | 22.12+；锁定的 Electron 及构建依赖要求此版本，`npm ci` 使用仓库锁文件 |
| Python | 3.11 x64；默认通过 `py -3.11` 创建独立 venv |
| GPU | NVIDIA 驱动正常时可用 CUDA；无需另外安装 CUDA Toolkit，脚本安装 CUDA 12.4 版 PyTorch |
| 无 GPU | 使用下面的 CPU 安装路径 |
| 空间 | 建议至少 15GB，涵盖模型、venv、依赖下载及缓存 |
| 联网 | 首次安装需访问 npm、PyPI、PyTorch 和 Hugging Face；Claude 聊天始终需要网络 |

Taffy 推理权重约 1.8GiB，SenseVoice int8 模型约 228MiB。`tts:setup` 仅准备 Taffy，SenseVoice 在首次 `voice:check` 或语音输入时下载。两类模型齐全后，语音合成和识别可离线运行。

## 默认部署：从克隆到启动

### 1. 检查环境、安装 Node 依赖

```powershell
git clone --branch main https://github.com/whtitefall/agent-taffy.git
cd agent-taffy
node --version
npm.cmd --version
py -3.11 --version
npm ci
```

仅 GPU 部署时运行 `nvidia-smi` 检查 NVIDIA 驱动。没有 NVIDIA 显卡或不使用 GPU 时，转到 [CPU 部署](#cpu-部署)，不要求该命令成功。

已有仓库先查看 `git status`，保留现有改动，再更新到需要部署的提交。不要使用 reset 或清理命令覆盖用户工作。

没有 `py` 启动器，但已有 Python 3.11 时，安装步骤使用：

```powershell
npm.cmd run tts:setup -- -Python "C:\Python311\python.exe"
```

示例中的 Python 路径要替换为实际安装位置。`-Python` 只在新建 venv 时生效；已有非 3.11 环境时，脚本会停止，应选择新的 `-DataDir`。

### 2. 安装 Taffy 环境和权重

先从托盘退出正在运行的桌宠，防止旧进程将内存配置写回文件。
如果是在已有安装上重装依赖或切换 CPU/CUDA 版 PyTorch，也先按下文的停止流程关闭后台 TTS 服务，避免 Windows 锁定正在使用的 DLL。

```powershell
npm run tts:setup
```

脚本会创建独立 Python 3.11 环境，安装固定版本的依赖，下载固定 revision 的推理文件，校验两份权重 SHA256，并 build 项目、配置本地语音。成功时最后显示 `Setup complete`。

脚本可重复运行，已有依赖和下载缓存会被复用。配置文件会先备份为 `config.json.before-voice-*.bak`；TTS 会改为本地 HTTP、`fallback: false`，STT 会改为 SenseVoice，其他配置字段保留。

### 3. 启动服务并验收语音

```powershell
npm.cmd run tts:start -- -Background
Invoke-RestMethod http://127.0.0.1:9880/health
npm run voice:check
```

启动成功的健康信息应包含：

```json
{
  "service": "agent-taffy-tts",
  "ready": true,
  "state": "ready",
  "device": "cuda:0",
  "sample_rate": 44100,
  "speakers": ["taffy"],
  "error": null
}
```

CPU 模式的 `device` 为 `cpu`。模型加载期间 `/health` 返回 HTTP 503；启动脚本会等待最多三分钟，并在模型加载失败时报告错误。

`voice:check` 合成“今天天气很好，我们一起出去散步吧。”，再将生成的 WAV 交给 SenseVoice，与原文比对。退出码为 0，末行显示“本地合成 → SenseVoice 离线识别检查成功”表示通过；控制台会给出 WAV 路径和识别文字。

这一步不需要 Claude 登录、宠物素材或真实麦克风。首次下载 SenseVoice 后可以重复离线检查。不要用其他音色代替失败的本地 Taffy 来判断部署成功。

### 4. 准备角色素材和 Claude 登录

任选一种方式放入宠物包：

```powershell
npx codex-pets add ace-taffy
```

或把已有的合法宠物包放到 `pets/ace-taffy/`，包含 `pet.json` 和对应图集。也可以在配置中用 `petDir` 指定目录；程序还会查找 `~/.codex/pets/`。

使用 Claude 订阅时：

```powershell
& .\node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe auth login
```

浏览器登录由账号持有人完成。默认 `auth: "subscription"` 会忽略 `ANTHROPIC_API_KEY`；如果用户选择 API key 模式，应使用 `auth: "apiKey"`，不要将密钥写入仓库或文档。

### 5. 启动桌宠

```powershell
npm run start:local
```

它会 build 并启动 Electron，在窗口显示后异步启动或复用配置中的本地塔菲服务；`npm start` 和安装版也相同。窗口位于屏幕右下角，`Alt+T` 打字，`Alt+V` 语音输入。语音输入停顿约 1.2 秒后自动识别并发送；`Esc` 或“停”按钮可取消录音/识别。模型未就绪时，回复朗读会等待加载完成，停止或换对话后不会重播旧回复。

启动开场白会显示并由当前 TTS 朗读，首次模型加载时等待服务就绪；时段、周末和距上次打开的时间会影响措辞，最近用过的句子会避开。双击已运行的应用或从托盘显示时，仅空闲状态打招呼；开始打字、录音、停止、隐藏、换对话或重新加载语音设置会取消旧开场。选择记录保存在 `%APPDATA%\agent-taffy\greeting.json`，只含近期句子 ID 和上次打开时间，不调用 Claude、不改写长期记忆；`tts.provider: none` 时仅显示文字。

双击启动后，桌宠在界面加载时自动显示。默认本地塔菲模型启动期间仍可喊“塔菲”，有效唤醒会让开场白让位。只喊名字时，塔菲会显示“本小姐在！主人请说～”并响一声提示音。语音服务就绪时，她还会用当前音色说“本小姐在！”，之后几秒内可直接说下一句。

免按键说话默认关闭。右键塔菲或托盘 →“免按键说话”→“喊‘塔菲’再说”，之后可说“塔菲，今天天气怎么样”。回复结束后 8 秒内可以直接接着说。它复用当前的本地 SenseVoice 与 `tts` 配置，兼容原版 9880 和已配置的 2.3 / 9881；切换监听模式不会更换音色。模型生成、播放和回声保护期间暂停监听；点“停”或 × 可停止朗读。

默认“塔菲”由本地声音关键词检测辅助唤醒，不依赖 SenseVoice 把名字写对。首次开启 wake 模式时，程序会下载并校验约 13MB 的 sherpa-onnx Zipformer zh-en 3M 唤醒模型（CPU）；文件位于 `%APPDATA%\agent-taffy\models\kws-zipformer-zh-en-3m-2025-12-20`。自定义唤醒词和英文仍走文字匹配。模型来源及版本见 `src/stt/wake.ts` 和 [官方模型说明](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/)。

`npm run voice:handsfree:check` 检查真实 Taffy 合成 → SenseVoice → 模拟“一直听”发送 → 塔菲回复音频与播放期间暂停/恢复监听。叫名应另用真实 PCM16 单声道录音运行 `npm.cmd run voice:wake:check -- --file "D:\audio\taffy-call.wav"`；负例加 `--expect ignore`。它会回放实际分段、声音关键词检测和 renderer 唤醒流程；不修改配置、不采集麦克风、不请求 Claude。合成模型可能把短名字读错，因此不能用合成文本标签代替真人发音验收，也不会将“他们”等普通词加作唤醒别名。

首次人工验收时，应确认麦克风能录到用户的声音、识别文字符合实际、能收到 Claude 回复且扬声器正常播放。自动检查不会采集真实麦克风或调用 Claude。

信任模式、风险确认、长期记忆和 Windows 桌面控制默认开启，已有配置中的明确选择会保留。右键菜单可切换信任模式、记忆和桌面控制；`confirmRisky` 由配置控制。风险识别使用常见命令规则，日志记录工具请求及放行结果。桌面控制关闭或任务取消时会终止辅助进程中的当前操作。

长期记忆保存在 `%APPDATA%\agent-taffy\memory.json`，会作为后续 Claude 对话的提示词发送；关闭后不再提供新对话记忆或允许自动改写，已有文件保留。右键“塔菲的记忆”可管理，清空全部需要确认。桌面截图仅在工具被调用时采集并发送 Claude。`npm test` 的桌面测试使用模拟后端，不操作真实鼠标键盘；新增功能的真实聊天验收需在准备好的测试窗口中进行。

## 双击启动的 Windows 安装版

```powershell
npm ci
npm run dist
npm run verify:package
```

安装包生成在 `release\agent-taffy-setup-0.1.0.exe`；安装后可从桌面或开始菜单的“塔菲”图标启动。`npm run dist:dir` 只生成 `release\win-unpacked`，用于验证打包后的运行资源。

`verify:package` 使用打包的 Electron 检查运行资源、加载包内 Sherpa 原生模块和 Claude SDK，并执行包内 `claude.exe --version`，不调用 Claude 聊天或采集麦克风。也可用 `node packaging/verify-app.mjs <exe路径> <PCM16单声道WAV路径>` 额外验证包内识别引擎；对句首叫“塔菲”的短录音追加 `--wake`，还会检查包内声音唤醒模型实际命中。

安装版包含 Electron、Claude SDK 及其原生执行文件、SenseVoice 的 Node 原生模块，运行桌宠无需另开 Node 终端。它仍使用同一份 `%APPDATA%\agent-taffy` 配置与识别模型，并从已配置的位置查找宠物素材。

安装版包含两份受控启动脚本和两份服务入口，双击后自动启动/复用已部署的本地塔菲。它不包含 Python、模型权重或安装/下载脚本；首次仍需完成上面的模型部署。加载时显示准备提示，朗读会等待就绪。已有健康且匹配的服务会复用，不会停止未知端口占用者；退出桌宠后后台模型继续运行。

构建输出与由本机素材生成的图标均在 `.gitignore` 中；源码提交不会带入安装包、模型权重、配置或密钥。

## CPU 部署

不使用 NVIDIA GPU时：

如果旧服务正在运行，先停止它，再安装或切换下面的依赖。

```powershell
npm.cmd run tts:setup -- -CpuOnly
npm.cmd run tts:start -- -Background -Device cpu
npm run voice:check
npm start
```

显式 `-Device cpu` 会在导入模型前禁用该服务进程的 CUDA，避免 BERT 先占用 GPU。CPU 版 PyTorch 也可以用 `npm run start:local` 自动选择 CPU。切换设备前先停止旧服务；启动脚本不会将一个已运行的 CUDA 服务偷偷当作 CPU 服务复用。

## 自定义目录、端口和识别模型

例如将 Taffy 安装到其他磁盘，监听 9890（9881 留给 2.3 测试版）：

```powershell
npm.cmd run tts:setup -- -DataDir "D:\TaffyTTS" -Port 9890
npm.cmd run tts:start -- -DataDir "D:\TaffyTTS" -Port 9890 -Background
$env:TAFFY_TTS_URL = "http://127.0.0.1:9890/tts"
npm run voice:check
Remove-Item Env:TAFFY_TTS_URL
npm start
```

手动运行 `tts:start` 时仍要传入相同目录与端口。`tts:setup` 现在会在 HTTP 配置的 `localService` 保存版本、安装目录和设备，桌宠（包括 `start:local` 与安装版）会使用这些参数自动准备服务。旧版自定义配置可补上：

```json
"localService": { "version": "original", "dataDir": "D:\\TaffyTTS", "device": "auto" }
```

2.3 测试版使用 `"localService": { "version": "2.3", "device": "auto" }`（目录默认 `tts-v23`）。其他自定义端口不会推断模型版本，需明确配置；远程服务和 `localService: false` 不会自动启动本地进程。服务启动仍需要该目录中的既有 venv 和固定版本模型，不会自动安装 Python 或更换音色。

`-DataDir` 仅改变 Taffy 的 venv、权重和日志位置。配置仍在 `%APPDATA%\agent-taffy\config.json`，SenseVoice 仍使用默认识别模型目录。

若把 SenseVoice 单独放到其他目录，在 `stt.modelDir` 填写该目录，里面需要 `tokens.txt` 与 `model.int8.onnx`（或 `model.onnx`）。`voice:check` 不读取桌宠配置，需单独传入：

```powershell
$env:TAFFY_TTS_URL = "http://127.0.0.1:9890/tts"
npm.cmd run voice:check -- --model-dir "D:\SenseVoice"
Remove-Item Env:TAFFY_TTS_URL
```

也可检查已有 PCM16 WAV：

```powershell
npm.cmd run voice:check -- --file "D:\audio\speech.wav" --expect "这段录音对应的文字"
```

带 `--` 参数时使用 `npm.cmd`，避免 Windows PowerShell 的 `npm.ps1` 参数转发问题。

## 文件位置和服务生命周期

| 内容 | 默认位置 |
| --- | --- |
| Python | `%LOCALAPPDATA%\agent-taffy\tts\venv\Scripts\python.exe` |
| Taffy/BERT 权重及原推理源码 | `%LOCALAPPDATA%\agent-taffy\tts\model` |
| 下载 revision 和权重哈希 | 上述模型目录中的 `deployment.json` |
| 服务日志 | `%LOCALAPPDATA%\agent-taffy\tts\server.stdout.log`、`server.stderr.log` |
| 启动 PID 记录 | `%LOCALAPPDATA%\agent-taffy\tts\server.pid` |
| 桌宠配置 | `%APPDATA%\agent-taffy\config.json` |
| 长期记忆 | `%APPDATA%\agent-taffy\memory.json` |
| 工具请求日志 | `%APPDATA%\agent-taffy\actions.log`（旧日志 `actions.old.log`） |
| SenseVoice | `%APPDATA%\agent-taffy\models\sensevoice-zh-en-ja-ko-yue-2024-07-17` |
| 测试音频 | `%TEMP%\agent-taffy-voice-*\speech.wav` |

退出桌宠不会停止单独启动的后台 Python 服务，模型会继续占用内存或显存。前台运行 `npm run tts:start` 时，用该终端的 `Ctrl+C` 停止。

停止后台服务前，先查询实际监听进程：

```powershell
$voiceProcesses = Get-NetTCPConnection -LocalPort 9880 -State Listen |
  Select-Object -ExpandProperty OwningProcess -Unique
$voiceProcesses | ForEach-Object {
  Get-CimInstance Win32_Process -Filter "ProcessId=$_" |
    Select-Object ProcessId, ExecutablePath, CommandLine
}
```

确认是本项目的 `scripts\taffy-local-server.py` 和预期模型目录后，只停止核实过的 PID：

```powershell
Stop-Process -Id $voiceProcesses
```

不要直接结束未知端口占用者；不要只凭旧 `server.pid` 杀进程。Windows venv 的启动器与实际监听的 Python 子进程可能有不同 PID，记录也可能过期。

## 常见问题

| 现象 | 检查与处理 |
| --- | --- |
| 找不到 Python 3.11 | `py -0p` 查看已安装解释器，或向 setup 传入 `-Python`；安装脚本不自动安装系统 Python |
| 已有 venv 的 Python 版本错误 | 使用新 `-DataDir` 建立 3.11 环境；重复 `-Python` 不会替换已有 venv |
| 9880 已被占用 | 先核实监听进程；本项目已有服务可复用，其他程序则选择新端口并同步 `tts.url` |
| `/health` 一直失败或模型加载报错 | 查看 `server.stderr.log`；确认安装完成、模型校验通过、使用 `-X utf8` 的脚本入口启动 |
| 没有 CUDA | 检查 `nvidia-smi` 和 venv 内 `torch.cuda.is_available()`；驱动/环境不支持时选择 CPU 路径 |
| 下载出现鉴权或网络错误 | 公共 Taffy 下载使用匿名请求，不需要 HF token；检查 Hugging Face/CDN 连通性；可重复 setup 复用缓存 |
| SenseVoice 下载失败 | 在 `stt.downloadBaseUrl` 设置可用来源，或手工准备 `modelDir` 内的两份模型文件；自动下载会校验大小和哈希 |
| 开不了麦克风 | Windows 设置 → 隐私和安全性 → 麦克风，允许桌面应用访问；确认麦克风已连接 |
| 朗读无声 | 检查 `/health`、托盘“试听语音”、系统音量及输出设备；本地默认不回退成 Edge 音色 |
| 快捷键无效 | 检查气泡提示和 `stt.hotkey`，避免与其他程序冲突；托盘也可启动语音输入 |
| `voice:check` 文本不匹配 | 查看生成 WAV 和识别文字；默认短句用于回归检查，自定义人名或专有名词可能有识别误差 |
| 修改代码后行为不变 | Node 源码需重新 build 并重启 Electron，Python 源码需重启对应服务；托盘“重新加载语音设置”只重载配置和插件 |

## 更新和开发检查

保留用户本地改动，更新源码后安装与锁文件一致的依赖并验证：

```powershell
npm ci
npm run typecheck
npm test
npm run voice:check
```

依赖或模型安装方式有更新时再重新运行 `tts:setup`，并先退出桌宠和停止对应后台 TTS 服务，防止配置写回或 DLL 占用。模型、venv、密钥、`config.json` 和宠物图集不得进入 Git；安装脚本和测试代码应随源码一起提交。
