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
| 托盘图标右键 | 显示/隐藏、新对话、打开配置、打开工作目录、退出 |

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

语音合成是可插拔的（`src/tts/index.ts`）：

- `"edge"`（默认）：微软 Edge 在线语音，用的是通用可爱女声“晓伊”，不需要密钥。可以换成别的 voice，比如 `zh-CN-XiaoxiaoNeural`。
- `"http"`：接你自己部署的声音模型服务，比如本地 GPT-SoVITS 的 api_v2：

  ```json
  "tts": {
    "provider": "http",
    "url": "http://127.0.0.1:9880/tts",
    "body": {
      "text": "{text}",
      "text_lang": "zh",
      "ref_audio_path": "D:/voices/my_voice.wav",
      "prompt_lang": "zh",
      "media_type": "wav"
    }
  }
  ```

  `{text}` 会被替换成要朗读的内容，服务返回音频即可。
- `"none"`：关闭语音。

**关于塔菲本人的声音**：本项目不包含、也不会提供永雏塔菲本人的声音克隆。未经主播本人同意训练或分发她的声音克隆有法律和伦理问题。`http` 接口留给你接入你有合法使用权的声音模型。

## 素材说明

宠物图集来自 codex-pets.net 上用户上传的 Ace Taffy 宠物包，角色形象属于原作者和主播本人。仅供个人使用，`pets/` 目录已在 `.gitignore` 中排除，请不要把素材提交到公开仓库或再分发。

## 开发

```
src/main.ts      Electron 主进程：透明窗口、托盘、拖动、权限弹窗、IPC
src/agent.ts     Claude Agent SDK 封装：流式输出、工具状态、会话续接、权限回调
src/pet.ts       Codex 宠物包加载与动画定义（8×9 图集，每格 192×208）
src/tts/         可插拔语音合成
src/preload.cjs  安全桥接
renderer/        画布动画、气泡、输入框
prompts/taffy.md 人设提示词
```

`npm run typecheck` 做类型检查。
