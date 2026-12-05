import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionLog, classifyRisk, formatRecord } from "../dist/safety.js";

const bash = (command) => classifyRisk("Bash", { command });

test("deleting files and changing system settings count as high risk", () => {
  for (const cmd of [
    "rm -rf ~/Documents/old",
    "cd foo && rm notes.txt",
    "del /q C:\\Users\\me\\Desktop\\*.txt",
    "rd /s /q build",
    'powershell -Command "Remove-Item -Recurse C:\\temp\\x"',
    "git reset --hard HEAD~3",
    "git push --force origin main",
    "reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v x /d y",
    "Set-ItemProperty -Path HKLM:\\SOFTWARE\\x -Name y -Value 1",
    "shutdown /s /t 0",
    "taskkill /f /im chrome.exe",
    "netsh advfirewall set allprofiles state off",
    "Set-ExecutionPolicy Unrestricted",
    "schtasks /create /tn x /tr calc.exe /sc onlogon",
    "winget uninstall Spotify",
    "Start-Process cmd -Verb RunAs",
    "echo 1.2.3.4 evil >> C:\\Windows\\System32\\drivers\\etc\\hosts",
  ]) {
    const r = bash(cmd);
    assert.equal(r.high, true, cmd);
    assert.ok(r.reason, cmd);
  }
});

test("everyday commands stay automatic in trust mode", () => {
  for (const cmd of [
    "ls -la",
    "dir C:\\Users\\me\\Desktop",
    "npm install",
    "git status && git log --oneline -5",
    "python script.py --format json",
    "start https://www.bilibili.com",
    "mkdir reports && echo hi > reports/a.txt",
    "node -e \"console.log('model')\"",
    "Get-ChildItem -Recurse | Select-Object Name",
  ]) {
    assert.equal(bash(cmd).high, false, cmd);
  }
});

test("quoted Windows command bodies still identify deletion commands", () => {
  for (const command of [
    'cmd /c "del /q C:\\temp\\x.txt"',
    'cmd.exe /c "rd /s /q build"',
    'CMD /D /C "erase /q old.txt"',
    'cmd /c ""del" /q old.txt"',
  ]) {
    for (const tool of ["Bash", "PowerShell"]) {
      assert.equal(classifyRisk(tool, { command }).high, true, `${tool}: ${command}`);
    }
  }
  assert.equal(bash('cmd /c "model --version"').high, false);
  assert.equal(bash('cmd /c "rmdir-helper --version"').high, false);
});

test("safe Git branch deletion stays distinct from force deletion", () => {
  assert.equal(bash("git branch -d fully-merged").high, false);
  assert.equal(bash("git branch -D unmerged-work").high, true);
  assert.equal(bash("git.exe branch -D unmerged-work").high, true);
  assert.equal(bash("GIT branch -D unmerged-work").high, true);
});

test("writing into system folders is high risk, the workspace is not", () => {
  assert.equal(classifyRisk("Write", { file_path: "C:\\Windows\\System32\\x.dll" }).high, true);
  assert.equal(classifyRisk("Edit", { file_path: "C:\\Program Files\\App\\config.ini" }).high, true);
  assert.equal(
    classifyRisk("Write", { file_path: "C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\x.bat" }).high,
    true,
  );
  assert.equal(classifyRisk("Write", { file_path: "C:\\Users\\me\\TaffyWorkspace\\todo.md" }).high, false);
  assert.equal(classifyRisk("Read", { file_path: "C:\\Windows\\win.ini" }).high, false);
});

test("plugin tools named like delete or uninstall ask first", () => {
  assert.equal(classifyRisk("mcp__files__delete_file", {}).high, true);
  assert.equal(classifyRisk("mcp__browser__click", {}).high, false);
});

test("the action log writes one readable line per step and rotates", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "taffy-log-"));
  const file = path.join(dir, "actions.log");
  const log = new ActionLog(file, 200);
  const time = new Date(2026, 11, 5, 9, 3, 7);
  log.add({ time, tool: "Bash", detail: "Bash: rm -rf old", decision: "已拒绝", reason: "删除文件" });
  log.add({ time, tool: "Read", detail: "Read: a.txt\nsecond line", decision: "只读" });
  const lines = fs.readFileSync(file, "utf8").replace(/^\ufeff/, "").trim().split(/\r\n/);
  assert.deepEqual(lines, [
    "2026-12-05 09:03:07  [已拒绝]（高危：删除文件）  Bash: rm -rf old",
    "2026-12-05 09:03:07  [只读]  Read: a.txt ⏎ second line",
  ]);
  for (let i = 0; i < 5; i++) log.add({ time, tool: "Bash", detail: "Bash: ls", decision: "自动放行" });
  assert.ok(fs.existsSync(path.join(dir, "actions.old.log")));
  assert.ok(fs.statSync(file).size < 400);
  assert.match(formatRecord({ tool: "x", detail: "x", decision: "已允许" }), /\[已允许\]  x$/);
});
