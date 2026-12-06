# agent-taffy 塔菲桌宠助手

一个住在桌面上的个人助手：透明置顶的小窗口里站着塔菲，点她打字或者按快捷键直接说话就能聊天，背后是 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript)（默认 Claude Opus 5.5），能查资料、读写文件、跑命令，回复会用语音读出来。

形象直接使用 Codex 宠物包格式，所以 [codex-pets.net](https://codex-pets.net/) 上的宠物（包括 Ace Taffy）都能直接用。

**给接手部署的 agent**：先读 [AGENTS.md](AGENTS.md) 和 [本地部署手册](docs/LOCAL_DEPLOYMENT.md)。手册包含全新机器安装顺序、CPU/GPU 两种路径、自定义目录/端口、成功标准、停止服务与常见错误。语音验证无需 Claude 登录或真实麦克风。

## 快速开始（Windows）

支持 Windows 10/11 x64，需要 Git、Node.js 22.12+ 和 Python 3.11 x64。NVIDIA 显卡可使用 CUDA 加速，无显卡时可选择 CPU。识别使用 CPU，不需要额外 Python 环境。建议预留至少 15GB 磁盘空间，用于模型、Python 环境和安装缓存。

```powershell
git clone https://github.com/whtitefall/agent-taffy
cd agent-taffy
npm ci
node --version
py -3.11 --version
```

**1. 放入宠物素材（只在本地，不会提交到仓库）**

任选一种：

- 运行 `npx codex-pets add ace-taffy`，通常会装到 `~/.codex/pets/ace-taffy`，程序会自动找到（装在别处的话在配置里设置 `petDir`）；
- 或者在网页上下载 `.codex-pet.zip`，解压到项目里的 `pets/ace-taffy/`（里面应有 `pet.json` 和 `spritesheet.webp`）。

**2. 登录 Claude**

默认用你的 Claude 订阅额度（Pro / Max 都行），在项目文件夹里运行一次：

```powershell
node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe auth login
```

在浏览器里登录就好。订阅模式下程序会忽略 `ANTHROPIC_API_KEY`，避免误用按量付费的 key。

想改用 Console 的 API key（按量付费，需要先充值），就设置 `ANTHROPIC_API_KEY`，并在配置里把 `"auth"` 改成 `"apiKey"`。

**3. 启动**

首次安装本地语音环境和模型（当前机器已经安装过则跳过）：

```powershell
npm run tts:setup
```

模型与 Python 环境放在 `%LOCALAPPDATA%\agent-taffy\tts`，不进入 OneDrive 或 Git。安装脚本从 [Taffy-Bert-VITS2](https://huggingface.co/spaces/songdaooi/Taffy-Bert-VITS2/tree/main) 下载固定版本的推理文件，并校验权重哈希。

先启动后台语音服务并检查整条语音链（首次会另外下载约 228MiB SenseVoice 识别模型）：

```powershell
npm.cmd run tts:start -- -Background
Invoke-RestMethod http://127.0.0.1:9880/health
npm run voice:check
```

健康检查应返回 `ready: true`、`sample_rate: 44100`，语音检查最后应显示“检查成功”。模型加载期间 `/health` 返回 503，启动脚本会等待就绪。确认语音正常后，启动桌宠：

```powershell
npm run start:local
```

塔菲会出现在屏幕右下角。桌宠会自动启动或复用配置中的本地塔菲服务；`npm start`、`npm run start:local` 和安装版双击启动均走此流程。加载时会显示提示，立即开始对话时朗读会等待模型就绪。

没有 NVIDIA 显卡时，将安装命令改为 `npm.cmd run tts:setup -- -CpuOnly`。没有 `py` 启动器时使用 `npm.cmd run tts:setup -- -Python "C:\Python311\python.exe"`。完整 CPU、自定义目录及端口示例见[部署手册](docs/LOCAL_DEPLOYMENT.md#cpu-部署)。

## 怎么用

| 操作 | 效果 |
| --- | --- |
| 单击塔菲 / `Alt+T` | 打开或收起输入框 |
| 右键点塔菲 | 打开菜单：隐藏塔菲、语音输入、免按键说话、新对话、试听语音、打开配置、退出塔菲等 |
| 气泡右上角的 × | 关掉对话框（同时停止朗读）。不关的话，塔菲说完几秒后会自动收起；鼠标停在气泡上或正在打字时不收 |
| `Alt+V` / 输入框旁的 🎤 | 语音输入：说完停一下自动发送，再按一次提前结束，`Esc` 取消 |
| 喊“塔菲，……” | 免按键说话（默认关，在右键菜单里打开）：不用按键直接跟她说，她回完几秒内接着说不用再喊名字，见[免按键说话](#免按键说话) |
| 拖动塔菲 | 带着她走，会播左右跑的动画 |
| 双击塔菲 | 挥手 |
| 输入 `/new` | 开始新对话（默认会记住上次的对话） |
| 托盘图标（右下角） | 单击显示/隐藏塔菲；右键的菜单和右键点塔菲一样 |

塔菲的动作会跟着助手状态变化：思考时“等待”，调用工具时“干活中”，写回复时“审阅”，完成后“跳”，出错时“失败”。

打开时塔菲会挥手，用当前配置的声音打招呼。开场白根据本机时段、周末和上次打开的间隔变化，记住最近说过的话；已经开着时再双击图标，空闲时也会换一句。打字、录音、停止、隐藏或开始新对话会取消开场播报，不会打断正在进行的聊天。开场白在本机生成，无需 Claude 登录；关闭朗读时只显示文字。

**权限**：默认开着“信任模式”，塔菲运行命令、打开浏览器、写文件都直接做，不弹窗确认（气泡里会显示她正在做什么）。想让她先问你，就在托盘或右键菜单里取消勾选“信任塔菲”，或把配置里的 `trustMode` 改成 `false`；那时读文件、搜索、联网查资料仍直接放行，写文件、执行命令会弹窗，弹窗里选“总是允许”会重新打开信任模式。信任模式不是 Windows 管理员权限，她只拥有你当前账户的权限。

**风险确认和操作日志**：默认 `confirmRisky: true`，规则识别到删除文件、修改系统、关机、卸载等高风险操作时，即使信任模式开着也会弹窗（默认“拒绝”，只能“允许这一次”）。这些规则覆盖常见工具和命令写法，不能穷举所有脚本。工具请求及其放行/拒绝结果会记在数据目录的 `actions.log`，包括记忆改写和只读工具；右键菜单“查看操作日志”可打开，超过 1 MB 轮转到 `actions.old.log`。助手默认工作目录是 `~/TaffyWorkspace`。

**长期记忆**：塔菲会把你的喜好和称呼、习惯、常用路径、待办记在 `%APPDATA%\agent-taffy\memory.json`，重启、开新对话后都还记得。对她说“记住……”“忘掉……”“那件事做完了”就行，她也会顺手记下以后用得上的信息（不记密码、密钥这类东西）。托盘或右键菜单“塔菲的记忆”里可以查看、手动增删改、勾掉待办、清空全部，或者关掉长期记忆（配置里的 `memory`）。记忆只存在本机，但每次对话会作为提示词的一部分发给 Claude。

**桌面控制（Windows）**：默认 `desktopControl: true`，可以让塔菲按任务截图、找窗口、点击、输入和使用快捷键；截图会发给 Claude 理解界面。右键菜单“让塔菲看屏幕、动鼠标键盘”可关闭，并停止正在执行的桌面操作。点“停”或把鼠标移到主屏左上角也能中止操作。

## 配置

第一次启动会生成配置文件（托盘菜单“打开配置文件”），位于 `%APPDATA%\agent-taffy\config.json`：

```json
{
  "model": "claude-opus-5-5",
  "effort": "medium",
  "auth": "subscription",
  "petDir": "",
  "scale": 0.75,
  "workDir": "",
  "trustMode": true,
  "confirmRisky": true,
  "memory": true,
  "desktopControl": true,
  "tts": {
    "provider": "http", "url": "http://127.0.0.1:9880/tts",
    "method": "POST", "body": { "text": "{text}", "speaker": "taffy" },
    "timeoutMs": 120000, "fallback": false
  },
  "stt": { "provider": "sensevoice", "language": "auto", "autoSend": true, "hotkey": "Alt+V", "silenceMs": 1200, "maxSeconds": 30 }
}
```

- `petDir`：宠物包目录，留空自动查找 `pets/ace-taffy` 和 `~/.codex/pets/`。
- `scale`：塔菲的显示大小。
- 人设提示词在 `prompts/taffy.md`，随便改。

改完配置重启程序生效。

## 语音朗读

默认使用本机 Taffy-Bert-VITS2，通过 `http://127.0.0.1:9880/tts` 返回 WAV 音频。服务自动选择 CUDA 或 CPU；两类语音模型都下载完成后，语音输入和朗读均可离线运行。聊天回复仍由 Claude 在线生成。

打开桌宠后会在后台准备本地模型，不需要另开终端。查看服务日志用 `%LOCALAPPDATA%\agent-taffy\tts\server.stderr.log`。要单独在前台运行服务，可运行 `npm run tts:start`。

默认的旧版 `127.0.0.1:9880/tts` 会自动管理已有安装。自定义目录、端口或 2.3 时，在 HTTP 语音配置里指定 `localService`，例如 `"localService": { "version": "2.3", "device": "auto" }`（使用默认 `tts-v23` 目录），或 `"localService": { "version": "original", "dataDir": "D:\\TaffyTTS", "device": "cpu" }`。`tts:setup` 会保存自己的安装目录与设备；其他地址不会仅凭端口猜测模型。设为 `"localService": false` 可自行管理服务。自动启动仅适用于本机 HTTP 地址，模型与独立 Python 环境仍需首次部署一次。

安装脚本支持 `-Python`、`-DataDir`、`-Port` 和 `-CpuOnly`；启动脚本支持 `-DataDir`、`-Port`、`-Device auto|cuda|cpu` 和 `-Background`。Windows PowerShell 下带参数的命令使用 `npm.cmd`，避免 `npm.ps1` 丢失参数：

```powershell
npm.cmd run tts:start -- -Background -Device cuda
```

`tts:setup` 会保留其他配置并备份原配置文件，将语音输入设为 SenseVoice、朗读设为本地 Taffy。修改前先退出正在运行的桌宠，避免旧进程将内存中的设置写回文件。
重装依赖或切换 CPU/CUDA 版 PyTorch 前，还需先停止后台 TTS 服务，避免 Windows DLL 占用；停止方法见[部署手册](docs/LOCAL_DEPLOYMENT.md#文件位置和服务生命周期)。

也可改用 Edge 通用女声：`"tts": { "provider": "edge", "voice": "zh-CN-XiaoyiNeural", "rate": "+5%", "pitch": "+15%" }`，或使用下面的通用接口：

### 方式一：HTTP 服务（`"provider": "http"`）

适合模型已经跑成一个本地或远程的 HTTP 服务。程序把要朗读的文字发过去，拿回音频播放。

```json
"tts": {
  "provider": "http",
  "url": "http://127.0.0.1:8000/tts",
  "body": { "text": "{text}" }
}
```

- `{text}` 会被替换成要朗读的文字。写在 `url` 里会自动 URL 编码；写在 `body` 里可以放在任意层级的字符串中。
- 有 `body` 时发 POST JSON，没有就发 GET。需要鉴权头的话用 `headers`。
- 服务直接返回音频（wav / mp3 / ogg）就行。如果返回的是 JSON，用 `audioField` 指出 base64 音频所在的字段，例如 `"audioField": "data.audio"`，再用 `audioMime` 说明格式（默认 `audio/wav`）。字段值也可以是 `data:audio/...;base64,...`。
- `timeoutMs` 设超时，默认 60 秒。

### 方式二：自定义模块（`"provider": "module"`）

适合需要自己写点代码的情况，比如调用命令行程序、Python 脚本或者某个 SDK。复制 [`tts-plugins/example.mjs`](tts-plugins/example.mjs)，在 `synthesize(text)` 里调用你的模型，返回 `{ audio, mime }`：

```json
"tts": {
  "provider": "module",
  "path": "tts-plugins/my-voice.mjs",
  "options": {}
}
```

- `path` 相对项目根目录，也可以写绝对路径；`options` 会原样传给模块的 `createTts(options)`。
- 模板本身不调用任何模型，只给每句话生成一声提示音，可以先用它确认流程通了。
- 接口约定写在模板开头的注释里。

### 调试和兜底

- 托盘菜单“试听语音”读一句测试语；“重新加载语音设置”重新读取配置和插件代码，不用重启。
- 两种自定义方式都默认开启 `"fallback": true`：模型出错时这句改用默认音色读，并在气泡里小字提示一次错误原因。想直接看到失败就设成 `false`。
- `"provider": "none"` 关闭语音。

本仓库不包含模型权重，权重保存在本机应用数据目录。

### 独立测试 Bert-VITS2 2.3

较新的 `MelodyYuuka/Taffy-Bert` / `G_11100.pth` 可在单独的环境和端口测试，不改写现有桌宠语音配置：

```powershell
npm run tts:v23:setup
npm.cmd run tts:v23:start -- -Background
npm run voice:v23:check
```

测试版默认监听 `127.0.0.1:9881`，环境和权重位于 `%LOCALAPPDATA%\agent-taffy\tts-v23`。当前适配只启用中文，支持辅助风格文本；日英模型不在此安装范围。部署、同文性能对比及试听方法见 [2.3 测试手册](docs/TAFFY_V23_TEST.md)。

## 语音输入

按 `Alt+V`（或点输入框旁的 🎤）开始说话，说完停顿一下会自动结束、识别成文字发给塔菲。气泡顶上会显示识别出来的话。

开始录音时会停止旧语音，避免把塔菲自己的声音录进去。`Esc` 或“停”按钮可取消录音/识别；开始新对话、打字发送或重新加载语音设置时，旧的识别结果会丢弃。

### 免按键说话

不想每次都按键的话，右键点塔菲（或右键托盘图标）→ **免按键说话**，选一种：

| 选项 | 效果 |
| --- | --- |
| 关闭（默认） | 只有按 `Alt+V` 或点 🎤 才录音 |
| 喊“塔菲”再说 | 麦克风一直开着，一句话开头喊了“塔菲”她才回应，比如“塔菲，明天会下雨吗”。只喊一声“塔菲”她会应一句，接着直接说就行；她回答完后 8 秒内接着说也不用再喊名字 |
| 一直听，说什么都回 | 听到的每句话都发给她（“嗯”“啊”这类语气词除外），适合一个人在安静的房间里用 |

- 打开后塔菲右上角有个小耳朵 👂，听到有人说话时变成粉色；她听到你叫她会“叮咚”一声，藏起来了也会自己出来。
- 她在想、在说话或者你按键录音时，免按键说话会暂停，免得把她自己的声音当成你在说话，所以没法开口打断她；要她停下就点“停”或气泡右上角的 ×。
- 免按键回复与打字、按键录音共用 `tts` 设置，默认由本地塔菲模型朗读（9880；已配置 2.3 则使用 9881）。模型生成、播放和结束后的短暂回声保护期间暂停监听。
- 默认的“塔菲”增加了本地声音关键词检测，不再只靠 SenseVoice 是否写对名字。名字后的请求仍用 SenseVoice 识别；只喊名字时直接应答。第一次打开此模式会下载约 13MB 的 CPU 唤醒模型，后续离线使用。
- 文字匹配仍兼容踏飞、塔妃等同音写法和英文 Taffy；自定义 `wakeWords` 使用文字匹配。“他们”等普通词不会加作唤醒别名。名字要在句子开头，前面可以带简短招呼。
- 开着电视、外放视频时可能会误听，这种时候建议用“喊塔菲再说”，或者关掉。
- 用默认的本地识别时，声音只在这台电脑上处理；如果 `provider` 换成了 `http` 或 `module`，听到的每一段话（包括没喊她的）都会交给那个服务或模块识别。

**默认是本地离线识别**：用 [SenseVoice Small](https://github.com/FunAudioLLM/SenseVoice)（通过 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 运行），中文效果好，也能听懂英语、日语、韩语和粤语，中英混说也行，会自动加标点。

- 第一次用语音输入时会从 Hugging Face 下载模型（约 240MB，下载时气泡里显示进度），之后完全离线，录音不会上传到任何地方。
- 模型放在 `%APPDATA%\agent-taffy\models\` 下，不在仓库里。模型遵循 [FunASR 模型许可](https://github.com/modelscope/FunASR?tab=readme-ov-file#license)。
- 下载不了的话，可以手动下载 `model.int8.onnx` 和 `tokens.txt`（[模型页面](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17)），放进一个文件夹，在配置里用 `modelDir` 指过去；或者用 `downloadBaseUrl` 换成镜像地址。

配置项（`stt`）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `provider` | `sensevoice` | `sensevoice` / `http` / `module` / `none`（关闭） |
| `language` | `auto` | 仅 sensevoice：`auto`、`zh`、`en`、`ja`、`ko`、`yue` |
| `autoSend` | `true` | 识别完直接发送；`false` 则填进输入框，改完按回车 |
| `hotkey` | `Alt+V` | 全局快捷键 |
| `silenceMs` | `1200` | 停顿多久算说完（毫秒） |
| `maxSeconds` | `30` | 一次最长录音秒数 |
| `listenMode` | `push` | 免按键说话：`push`（关闭）/ `wake`（喊唤醒词再说）/ `always`（一直听）。一般在右键菜单里切换，会自动写进配置 |
| `wakeWords` | `["塔菲"]` | 唤醒词，可以写多个，比如 `["塔菲", "小助手"]` |
| `followUpSeconds` | `8` | 她回答完后多少秒内接着说不用再喊唤醒词；`0` 表示每次都要喊（只喊名字时仍会等你 5 秒） |

**换成别的识别模型**：和语音朗读一样，预留了两个通用接入点。

- `"provider": "http"`：把录音（16kHz 单声道 WAV）POST 给你的识别服务。默认请求体就是 WAV；设 `"format": "multipart"` 则用表单上传（文件字段名 `fileField` 默认 `file`，其他字段写在 `fields` 里），兼容常见的 `/v1/audio/transcriptions` 风格接口。返回纯文本，或 JSON（文字所在字段用 `textField` 指定，默认 `text`）。

  ```json
  "stt": {
    "provider": "http",
    "url": "http://127.0.0.1:8000/v1/audio/transcriptions",
    "format": "multipart",
    "fields": { "language": "zh" }
  }
  ```

- `"provider": "module"`：复制 [`stt-plugins/example.mjs`](stt-plugins/example.mjs)，在 `transcribe({ samples, sampleRate, wav })` 里调用你的模型，返回文字。

改完配置在托盘点“重新加载语音设置”即可，不用重启。

**无法录音或识别不到你的声音？** 检查 Windows 设置 → 隐私和安全性 → 麦克风，打开“麦克风访问权限”和“让桌面应用访问你的麦克风”。朗读无声则先检查 `/health`、系统音量和音频输出设备。

要单独检查本地合成和识别是否正常（不调用 Claude、不录制真实麦克风）：

```powershell
npm run voice:check
```

该命令会用 Taffy 合成一句中文，再交给 SenseVoice 识别并与原文比对；首次会下载识别模型，之后可离线检查。

免按键流程可单独验证：先启动本地语音服务，再运行 `npm run voice:handsfree:check`。它读取配置中的本地 Taffy 地址，用真实合成音频检查 SenseVoice、模拟“一直听”模式的发送、回复音频和播放暂停/恢复；不录制麦克风，不调用 Claude，也不修改监听模式。

叫名唤醒需另测：`npm.cmd run voice:wake:check -- --file "D:\audio\taffy-call.wav"` 将本地 PCM16 单声道录音送入实际录音分段、声音关键词模型及唤醒路由。普通话语可加 `--expect ignore` 检查不误唤醒。该命令只回放文件，不开麦、不调用 Claude，也不修改配置；唤醒模型固定版本并校验 SHA256，位于 `%APPDATA%\agent-taffy\models\kws-zipformer-zh-en-3m-2025-12-20`。请用真实叫名录音验证发音；合成模型可能把短名字读错，不能仅用合成文本判断唤醒效果。

`voice:check` 默认检查 `127.0.0.1:9880` 和默认识别模型目录，不读取桌宠配置。自定义端口时设置 `TAFFY_TTS_URL`；自定义识别目录时传 `--model-dir`，详见部署手册。

## 素材说明

宠物图集来自 codex-pets.net 上用户上传的 Ace Taffy 宠物包，角色形象属于原作者和主播本人。仅供个人使用，`pets/` 目录已在 `.gitignore` 中排除，请不要把素材提交到公开仓库或再分发。

## 开发

```
src/main.ts      Electron 主进程：透明窗口、托盘、拖动、权限弹窗、IPC
src/agent.ts     Claude Agent SDK 封装：流式输出、工具状态、会话续接、权限回调
src/pet.ts       Codex 宠物包加载与动画定义（8×9 图集，每格 192×208）
src/tts/         可插拔语音朗读（edge / http / module）
src/stt/         可插拔语音识别（sensevoice / http / module）和模型下载
scripts/         本地模型安装、服务启动及合成/识别检查
tts-plugins/     自定义朗读模块模板
stt-plugins/     自定义识别模块模板
src/preload.cjs  安全桥接
renderer/        画布动画、气泡、输入框、录音（pcm-worklet.js）
prompts/taffy.md 人设提示词
```

`npm run typecheck` 做类型检查，`npm test` 运行自动检查，`npm run voice:check` 运行真实本地语音检查。

## 打包成双击打开的应用（Windows）

```powershell
npm ci
npm run dist
npm run verify:package
```

会在 `release\` 里生成 `agent-taffy-setup-0.1.0.exe`。双击安装（只装给当前用户，不需要管理员权限），桌面和开始菜单会出现“塔菲”图标，以后双击就能打开。改了代码以后重新 `npm run dist` 再装一次就是更新。

- 安装包只带运行需要的文件及四个语音启动/服务入口，不含 `key.txt`、`config.json`、宠物素材、安装/下载脚本、`docs\` 和测试。
- 装好的应用和 `npm start` 共用同一份配置、识别模型（`%APPDATA%\agent-taffy`）和 Claude 登录（`%USERPROFILE%\.claude`）。
- 首次按部署手册安装模型后，以后双击图标即可自动启动/复用本地语音。模型加载期间朗读会等待就绪；不需要每次重启电脑后另跑命令。已有健康服务会复用，退出桌宠后后台模型继续运行。
- 宠物素材照常从 `~/.codex/pets/ace-taffy` 读取。应用图标是打包时用这份素材现生成的，不提交到仓库；找不到素材时用一个粉色的默认图标。
- 塔菲已经开着时再双击图标，不会再开一个，而是把输入框叫出来，空闲时换一句招呼。
- 卸载：Windows 设置 → 应用 → 已安装的应用 → 塔菲。卸载不会删除配置和模型。
- 安装包没有签名，只适合自己电脑上用。
