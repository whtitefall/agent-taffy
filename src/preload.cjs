// 预加载脚本（沙箱模式下必须是 CommonJS）
const { contextBridge, ipcRenderer } = require("electron");

const on = (channel) => (cb) => {
  const listener = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld("taffy", {
  getPet: () => ipcRenderer.invoke("pet:get"),
  setIgnoreMouse: (ignore) => ipcRenderer.send("mouse:ignore", ignore),
  dragStart: (x, y) => ipcRenderer.send("drag:start", x, y),
  dragMove: (x, y) => ipcRenderer.send("drag:move", x, y),
  dragEnd: () => ipcRenderer.send("drag:end"),
  send: (text) => ipcRenderer.send("agent:send", text),
  cancel: () => ipcRenderer.send("agent:cancel"),
  newConversation: () => ipcRenderer.send("agent:new"),
  onState: on("agent:state"),
  onDelta: on("agent:delta"),
  onTool: on("agent:tool"),
  onDone: on("agent:done"),
  onError: on("agent:error"),
  onBubble: on("bubble:set"),
  onNote: on("bubble:note"),
  onOpenInput: on("open-input"),
  onAudio: on("tts:play"),
});
