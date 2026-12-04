import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { platformFeatures } from "./platform.mjs";

/** Main's real start on a computer where every macOS-only feature is off (Windows). */
test("on Windows Guild starts to setup with the Mac-only parts off, and quits with its last window", async (t) => {
  const dataRoot = mkdtempSync(path.join(os.tmpdir(), "guild-windows-"));
  const windows = [];
  const opened = [];
  let menu;
  let quits = 0;
  const directories = { appData: dataRoot, home: dataRoot, userData: dataRoot };
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    setName() {},
    setPath: (kind, target) => (directories[kind] = target),
    getPath: (kind) => directories[kind],
    getAppPath: () => "C:\\Program Files\\Guild\\resources\\app.asar",
    getVersion: () => "1.0.0",
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    quit: () => (quits += 1),
    // Open at Login is macOS-only in desktop-main.mjs; these keep a run on a Mac host quiet.
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings() {},
  });
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        send: (_channel, view) => (this.view = view),
        setWindowOpenHandler() {},
      });
      windows.push(this);
    }
    isDestroyed() {
      return false;
    }
    show() {}
    async loadFile() {}
  }
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const unavailable = (name) => () => assert.fail(`${name} must not be used on Windows`);
  const electron = {
    app,
    BrowserWindow,
    ipcMain,
    desktopCapturer: { getSources: unavailable("desktopCapturer") },
    dialog: {},
    systemPreferences: {
      getMediaAccessStatus: unavailable("Screen Recording"),
      isTrustedAccessibilityClient: unavailable("Accessibility"),
    },
    autoUpdater: { setFeedURL: unavailable("autoUpdater"), checkForUpdates: unavailable("autoUpdater") },
    // Schedules (issue #28): only used once a workspace with schedules is open.
    powerMonitor: new EventEmitter(),
    powerSaveBlocker: { start: () => 0, stop() {}, isStarted: () => false },
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu: (value) => (menu = value) },
    session: { fromPartition: () => ({}) },
    shell: { openExternal: async (url) => opened.push(url) },
    // Google connect copies the gog install command.
    clipboard: { writeText() {} },
  };
  const platform = { platformFeatures: () => platformFeatures("win32", "x64"), canInstallUpdates: () => false };
  globalThis.guildWindowsFixture = { electron, platform };
  const modules = { electron: Object.keys(electron), platform: Object.keys(platform) };
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const name =
        specifier === "electron"
          ? "electron"
          : specifier === "./platform.mjs" && context.parentURL?.endsWith("/desktop-main.mjs")
            ? "platform"
            : undefined;
      if (!name) return next(specifier, context);
      const source = modules[name]
        .map((key) => `export const ${key} = globalThis.guildWindowsFixture.${name}.${key};`)
        .join("\n");
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
    },
  });
  const previousRoot = process.env.GUILD_DESKTOP_DATA_ROOT;
  process.env.GUILD_DESKTOP_DATA_ROOT = dataRoot;
  Object.defineProperty(process, "resourcesPath", { value: dataRoot, configurable: true });
  t.after(() => {
    hook.deregister();
    delete globalThis.guildWindowsFixture;
    if (previousRoot === undefined) delete process.env.GUILD_DESKTOP_DATA_ROOT;
    else process.env.GUILD_DESKTOP_DATA_ROOT = previousRoot;
    delete process.resourcesPath;
    rmSync(dataRoot, { recursive: true, force: true });
  });

  await import("./desktop-main.mjs");
  let welcome;
  for (let i = 0; i < 50 && !welcome?.view; i += 1) {
    welcome = windows[0];
    if (welcome) ipcMain.emit("guild-welcome:ready", { sender: welcome.webContents, senderFrame: welcome.webContents.mainFrame });
    await setImmediate();
  }
  assert.equal(welcome?.view?.title, "Connect the AI you already use");

  // No computer control, no Mac engine, no CUA driver folder.
  const items = menu[0].submenu.map(({ label }) => label);
  assert.ok(!items.includes("Allow Computer Control…"));
  assert.ok(!existsSync(path.join(dataRoot, "Guild")));

  // Get started opens setup; the engine Guild starts itself on a Mac is not set up here.
  ipcMain.emit("guild-welcome:action", { sender: welcome.webContents, senderFrame: welcome.webContents.mainFrame }, "start-setup");
  for (let i = 0; i < 20; i += 1) await setImmediate();
  assert.equal(welcome.view.kind, "connect");
  assert.ok(!existsSync(path.join(dataRoot, "Guild")));

  // With no Dock to return to, closing the last window quits.
  app.emit("window-all-closed");
  assert.equal(quits, 1);
  assert.deepEqual(opened, []);
});
