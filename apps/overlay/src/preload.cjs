const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gladosOverlay", {
  show() {
    ipcRenderer.send("overlay:show");
  },
  hide() {
    ipcRenderer.send("overlay:hide");
  },
  quit() {
    ipcRenderer.send("overlay:quit");
  },
  openFullConsole() {
    ipcRenderer.send("overlay:open-console");
  },
  setHeight(height) {
    ipcRenderer.send("overlay:set-height", height);
  },
  flashTarget(x, y, label) {
    ipcRenderer.send("overlay:flash-target", { x, y, label });
  },
  notify(payload) {
    ipcRenderer.send("overlay:notify", payload);
  },
  onGlobalKill(cb) {
    const listener = () => cb();
    ipcRenderer.on("overlay:global-kill", listener);
    return () => ipcRenderer.removeListener("overlay:global-kill", listener);
  },
  onFocusInput(cb) {
    const listener = () => cb();
    ipcRenderer.on("overlay:focus-input", listener);
    return () => ipcRenderer.removeListener("overlay:focus-input", listener);
  },
});

