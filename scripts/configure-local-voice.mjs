import { readFile, writeFile, mkdir, rename, copyFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { DEFAULT_LOCAL_TTS } from "../dist/tts/config.js";
import { DEFAULT_STT } from "../dist/stt/config.js";

const port = Number(process.argv[2] || 9880);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
const dataDir = path.resolve(process.argv[3] || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "agent-taffy", "tts"));
const device = process.argv[4] || "auto";
if (!["auto", "cuda", "cpu"].includes(device)) throw new Error("Invalid device: expected auto, cuda or cpu");
const configPath = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "agent-taffy", "config.json");
let config = {};
let existing = false;
try {
  config = JSON.parse(await readFile(configPath, "utf8"));
  if (!config || Array.isArray(config) || typeof config !== "object") throw new Error("Configuration must be a JSON object");
  existing = true;
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
config.tts = {
  ...DEFAULT_LOCAL_TTS, url: `http://127.0.0.1:${port}/tts`,
  localService: { version: "original", dataDir, device },
};
config.stt = { ...DEFAULT_STT, ...(config.stt || {}), provider: "sensevoice" };
await mkdir(path.dirname(configPath), { recursive: true });
if (existing) await copyFile(configPath, `${configPath}.before-voice-${Date.now()}.bak`);
const temporary = `${configPath}.${randomUUID()}.tmp`;
await writeFile(temporary, JSON.stringify(config, null, 2), "utf8");
await rename(temporary, configPath);
console.log(`Local speech input and output configured: ${configPath}`);
