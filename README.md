# agent-taffy 塔菲桌宠助手

一个住在桌面上的个人助手：透明置顶的小窗口里站着塔菲，点她就能聊天，背后是 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript)（默认 Claude Opus 5.5），能查资料、读写文件、跑命令，回复会用语音读出来。

形象直接使用 Codex 宠物包格式，所以 [codex-pets.net](https://codex-pets.net/) 上的宠物（包括 Ace Taffy）都能直接用。

## 快速开始（Windows）

需要 Node.js 20+。

```powershell
git clone https://github.com/whtitefall/agent-taffy
cd agent-taffy
npm install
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

```powershell
npm start
```

塔菲会出现在屏幕右下角。

## 怎么用

| 操作 | 效果 |
| --- | --- |
| 单击塔菲 / `Alt+T` | 打开或收起输入框 |
| 拖动塔菲 | 带着她走，会播左右跑的动画 |
| 双击塔菲 | 挥手 |
| 输入 `/new` | 开始新对话（默认会记住上次的对话） |
| 托盘图标右键 | 显示/隐藏、新对话、试听语音、重新加载语音设置、打开配置、打开工作目录、退出 |

塔菲的动作会跟着助手状态变化：思考时“等待”，调用工具时“干活中”，写回复时“审阅”，完成后“跳”，出错时“失败”。

**权限**：读文件、搜索、联网查资料会直接放行；写文件、执行命令等操作会弹窗问你，点“允许”才会执行。助手默认工作目录是 `~/TaffyWorkspace`。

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
  "tts": { "provider": "edge", "voice": "zh-CN-XiaoyiNeural", "rate": "+5%", "pitch": "+15%" }
}
```

- `petDir`：宠物包目录，留空自动查找 `pets/ace-taffy` 和 `~/.codex/pets/`。
- `scale`：塔菲的显示大小。
- 人设提示词在 `prompts/taffy.md`，随便改。

改完配置重启程序生效。

## 语音

默认用微软 Edge 的通用中文女声“晓伊”，不需要密钥。想换别的 Edge 音色，改 `voice` 就行（比如 `zh-CN-XiaoxiaoNeural`），`rate` 和 `pitch` 调语速和音调。

另外预留了两个**通用的语音模型接入点**，不绑定任何具体模型，你部署了什么模型都能接：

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

**关于塔菲本人的声音**：本项目不包含、也不会提供永雏塔菲本人的声音克隆。未经本人同意训练或使用真人的声音克隆有法律和伦理问题，接入点请只接你有合法使用权的声音。

## 素材说明

宠物图集来自 codex-pets.net 上用户上传的 Ace Taffy 宠物包，角色形象属于原作者和主播本人。仅供个人使用，`pets/` 目录已在 `.gitignore` 中排除，请不要把素材提交到公开仓库或再分发。

## 开发

```
src/main.ts      Electron 主进程：透明窗口、托盘、拖动、权限弹窗、IPC
src/agent.ts     Claude Agent SDK 封装：流式输出、工具状态、会话续接、权限回调
src/pet.ts       Codex 宠物包加载与动画定义（8×9 图集，每格 192×208）
src/tts/         可插拔语音合成（edge / http / module）
tts-plugins/     自定义语音模块模板
src/preload.cjs  安全桥接
renderer/        画布动画、气泡、输入框
prompts/taffy.md 人设提示词
```

`npm run typecheck` 做类型检查。
