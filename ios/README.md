# 塔菲 iPhone 遥控 App（原生 SwiftUI）

Claude 还是跑在 Windows 电脑上（用电脑上登录的订阅额度），这个 App 只是遥控器：发文字、语音输入（iOS 自带中文识别）、确认塔菲要执行的操作、播放电脑上配置的语音。手机上不需要 API key。

宠物动画用的 spritesheet 是 App 连上电脑后从电脑读取的，App 里不打包任何素材。

## 需要

- Mac + Xcode 15 或更新（iOS 17 SDK）
- iPhone 系统 iOS 17 以上
- 一个 Apple ID（免费的就行；免费签名装上的 App 7 天后要重新从 Xcode 装一次）

## 在 Mac 上装到 iPhone

```bash
brew install xcodegen
cd ios
xcodegen            # 生成 TaffyRemote.xcodeproj
open TaffyRemote.xcodeproj
```

1. Xcode → Settings → Accounts，登录你的 Apple ID。
2. 选中 TaffyRemote 工程 → TaffyRemote target → Signing & Capabilities，Team 选你的 Apple ID（Personal Team）。如果提示 Bundle Identifier 被占用，把 `local.agenttaffy.remote` 改成别的，比如加上你的名字。
3. iPhone 用线连上 Mac，第一次需要在 iPhone 上打开 设置 → 隐私与安全性 → 开发者模式。
4. Xcode 顶部选你的 iPhone，点 ▶ 运行。
5. 第一次打开如果提示"不受信任的开发者"：iPhone 设置 → 通用 → VPN 与设备管理 → 信任你的 Apple ID。

## 配对

1. 电脑上启动塔菲，右键托盘图标 → 勾选 **手机遥控**，弹出配对二维码。
2. 手机和电脑连同一个 Wi-Fi，打开 App 扫码。第一次会问是否允许访问本地网络，选允许。
3. Windows 防火墙如果弹窗，选 **专用网络** 允许。

连不上时先检查：两台设备是否同一个 Wi-Fi、Windows 当前网络是不是"专用"而不是"公用"、配置里的 `remote.port`（默认 8787）有没有被别的程序占用。

## 代码结构

- `TaffyClient.swift`：和电脑端 `src/remote/server.ts` 的接口对接（NDJSON 流式回复）
- `ChatModel.swift`：聊天状态、权限确认、朗读
- `PetView.swift`：按电脑端发来的动画表播放 spritesheet
- `SpeechInput.swift`：iOS 语音识别（zh-CN）
- `PairingView.swift`：扫码 / 粘贴链接配对
