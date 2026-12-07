// 预加载脚本（沙箱模式下必须是 CommonJS）
const { contextBridge, ipcRenderer } = require("electron");

const on = (channel) => (cb) => {
  const listener = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld("taffy", {
  getPet: () => ipcRenderer.invoke("pet:get"),
  getOpeningGreeting: () => ipcRenderer.invoke("greeting:get"),
  acceptOpeningGreeting: (token) => ipcRenderer.invoke("greeting:accept", token),
  cancelOpeningGreeting: (token) => ipcRenderer.send("greeting:cancel", token),
  onOpeningGreetingRequested: on("greeting:requested"),
  onOpeningGreetingCancelled: on("greeting:cancelled"),
  setIgnoreMouse: (ignore) => ipcRenderer.send("mouse:ignore", ignore),
  dragStart: (x, y) => ipcRenderer.send("drag:start", x, y),
  dragMove: (x, y) => ipcRenderer.send("drag:move", x, y),
  dragEnd: () => ipcRenderer.send("drag:end"),
  send: (text) => ipcRenderer.send("agent:send", text),
  cancel: () => ipcRenderer.send("agent:cancel"),
  stopSpeech: () => ipcRenderer.send("tts:stop-request"),
  newConversation: () => ipcRenderer.send("agent:new"),
  showMenu: () => ipcRenderer.send("pet:menu"),
  showPet: () => ipcRenderer.send("pet:show"),
  acknowledgeWake: () => ipcRenderer.invoke("voice:wake-ack"),
  setTrayIcon: (images) => ipcRenderer.send("tray:icon", images),
  onState: on("agent:state"),
  onDelta: on("agent:delta"),
  onTool: on("agent:tool"),
  onDone: on("agent:done"),
  onError: on("agent:error"),
  onBubble: on("bubble:set"),
  onNote: on("bubble:note"),
  // 语音输入
  transcribe: (buf, sampleRate, options) => ipcRenderer.invoke("voice:transcribe", buf, sampleRate, options),
  onVoiceToggle: on("voice:toggle"),
  onVoiceConfig: on("voice:config"),
  onOpenInput: on("open-input"),
  onAudio: on("tts:play"),
  onAudioStop: on("tts:stop"),
  onAudioStatus: on("tts:status"),
  // 长期记忆（记忆窗口用）
  memory: {
    list: () => ipcRenderer.invoke("memory:list"),
    add: (kind, text) => ipcRenderer.invoke("memory:add", kind, text),
    update: (id, text) => ipcRenderer.invoke("memory:update", id, text),
    complete: (id, done) => ipcRenderer.invoke("memory:complete", id, done),
    remove: (id) => ipcRenderer.invoke("memory:remove", id),
    clear: () => ipcRenderer.invoke("memory:clear"),
    setEnabled: (on) => ipcRenderer.invoke("memory:set-enabled", on),
    openFolder: () => ipcRenderer.invoke("memory:open-folder"),
    onChange: on("memory:changed"),
  },
});
