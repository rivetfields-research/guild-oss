// The workspace bridge exposes native model setup, app updates and speech-to-text setup.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("guildApp", {
  // The model picker's "Add Claude models" / "Add ChatGPT models" rows (this Mac only).
  models: {
    canConnect: () => ipcRenderer.invoke("guild-app:models-can-connect"),
    connect(provider) {
      if (provider !== "claude" && provider !== "chatgpt") return;
      ipcRenderer.send("guild-app:models-connect", provider);
    },
  },
  // The account menu's "Accounts and sign out" row opens the native Accounts & Models window.
  accounts: {
    open: () => ipcRenderer.send("guild-app:accounts-open"),
  },
  // Settings > Voice: whether speech-to-text on this Mac is set up, and the opt-in model download.
  speech: {
    state: () => ipcRenderer.invoke("guild-app:speech-state"),
    download: () => ipcRenderer.send("guild-app:speech-download"),
    cancel: () => ipcRenderer.send("guild-app:speech-cancel"),
    onChange(callback) {
      if (typeof callback !== "function") return () => {};
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("guild-app:speech", listener);
      return () => ipcRenderer.removeListener("guild-app:speech", listener);
    },
  },
  updates: {
    state: () => ipcRenderer.invoke("guild-app:update-state"),
    check: () => ipcRenderer.send("guild-app:update-check"),
    restart: () => ipcRenderer.send("guild-app:update-restart"),
    onChange(callback) {
      if (typeof callback !== "function") return () => {};
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("guild-app:update", listener);
      return () => ipcRenderer.removeListener("guild-app:update", listener);
    },
  },
});
