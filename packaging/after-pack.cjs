// electron-builder 打包完成后调用：把图标和版本信息写进 agent-taffy.exe。
// （配置里关掉了 electron-builder 自带的改 exe 步骤，见 electron-builder.yml）
const fs = require("node:fs");
const path = require("node:path");
const rcedit = require("rcedit");

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;
  const exe = path.join(context.appOutDir, "agent-taffy.exe");
  if (!fs.existsSync(exe)) {
    const found = fs.readdirSync(context.appOutDir).filter((f) => f.endsWith(".exe"));
    throw new Error(`找不到 ${exe}（目录里的 exe：${found.join(", ") || "无"}）`);
  }
  const projectDir = context.packager.projectDir || process.cwd();
  const version = context.packager.appInfo.version;
  await rcedit(exe, {
    icon: path.join(projectDir, "build", "icon.ico"),
    "version-string": {
      ProductName: "塔菲",
      FileDescription: "塔菲",
      InternalName: "agent-taffy",
      OriginalFilename: "agent-taffy.exe",
      LegalCopyright: "仅供个人使用",
    },
    "file-version": version,
    "product-version": version,
  });
  console.log(`  • 已写入图标和版本信息：${exe}`);
};
