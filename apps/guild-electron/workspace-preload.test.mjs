import assert from "node:assert/strict";
// oxlint-disable no-underscore-dangle -- Module._load stands in for Electron while the preload loads.
import Module, { createRequire } from "node:module";
import { test } from "node:test";

/** Loads the workspace preload with a stand-in for Electron and returns what it exposed. */
function loadPreload() {
  const sent = [];
  const invoked = [];
  const exposed = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
    ipcRenderer: {
      send: (channel, ...args) => sent.push([channel, ...args]),
      invoke: (channel, ...args) => {
        invoked.push([channel, ...args]);
        return Promise.resolve(true);
      },
      on() {},
      removeListener() {},
    },
  };
  const require = createRequire(import.meta.url);
  const path = require.resolve("./workspace-preload.cjs");
  delete require.cache[path];
  const originalLoad = Module._load;
  Module._load = function (request, ...rest) {
    return request === "electron" ? electron : originalLoad.call(this, request, ...rest);
  };
  try {
    require(path);
  } finally {
    Module._load = originalLoad;
  }
  return { guildApp: exposed.guildApp, sent, invoked };
}

test("the model picker can open Connect for ChatGPT or Claude, and nothing else", async () => {
  const { guildApp, sent, invoked } = loadPreload();
  guildApp.models.connect("claude");
  guildApp.models.connect("chatgpt");
  guildApp.models.connect("openrouter");
  guildApp.models.connect({ toString: () => "claude" });
  assert.deepEqual(sent, [
    ["guild-app:models-connect", "claude"],
    ["guild-app:models-connect", "chatgpt"],
  ]);
  assert.equal(await guildApp.models.canConnect(), true);
  assert.deepEqual(invoked, [["guild-app:models-can-connect"]]);
});

test("the local workspace bridge exposes only accounts, model setup and app updates", () => {
  assert.deepEqual(Object.keys(loadPreload().guildApp).sort(), ["accounts", "models", "updates"]);
  assert.deepEqual(Object.keys(loadPreload().guildApp.accounts), ["open"]);
});
