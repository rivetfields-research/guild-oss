import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./welcome-preload.cjs", import.meta.url), "utf8");

function preload() {
  let bridge;
  const sent = [];
  runInNewContext(source, {
    require(name) {
      assert.equal(name, "electron");
      return {
        contextBridge: {
          exposeInMainWorld(name, value) {
            assert.equal(name, "guildWelcome");
            bridge = value;
          },
        },
        ipcRenderer: {
          send(channel, ...args) {
            sent.push([channel, ...structuredClone(args)]);
          },
        },
      };
    },
  });
  return { bridge, sent };
}

test("the welcome bridge passes API keys for the engine's provider picker", () => {
  const { bridge, sent } = preload();
  const keys = ["openai", "anthropic", "google", "openrouter", "groq", "mistral", "deepseek", "xai"];
  for (const provider of keys) {
    bridge.secret({ form: "key", provider, value: "fixture-" + provider, endpoint: "ignored" });
  }
  const azure = {
    form: "key",
    provider: "microsoft-foundry",
    value: "fixture-azure",
    endpoint: "https://example.openai.azure.com",
    deployment: "guild-dev",
    api: "openai-responses",
  };
  bridge.secret(azure);
  bridge.secret({ ...azure, api: "openai-completions" });
  assert.deepEqual(sent, [
    ...keys.map((provider) => ["guild-welcome:secret", { form: "key", provider, value: "fixture-" + provider }]),
    ["guild-welcome:secret", azure],
    ["guild-welcome:secret", { ...azure, api: "openai-completions" }],
  ]);
});

test("the welcome bridge passes Claude setup tokens and approval codes", () => {
  const { bridge, sent } = preload();
  const forms = [
    { form: "claude", provider: "", value: "fixture-token" },
    { form: "claude-code", provider: "", value: "fixture-code" },
  ];
  for (const form of forms) bridge.secret(form);
  assert.deepEqual(sent, forms.map((form) => ["guild-welcome:secret", form]));
});

test("the welcome bridge only forwards bounded setup inputs", () => {
  const { bridge, sent } = preload();
  bridge.action("connect-reopen-openrouter");
  bridge.model("ollama/example:latest");
  bridge.model("x".repeat(513));
  const accountRow = "e9278b66-638e-4ec8-95a9-56c8bd42d239";
  bridge.removeAccount(accountRow);
  bridge.removeAccount("openai:manual");
  bridge.removeAccount({ id: accountRow });
  bridge.secret({ form: "key", provider: "https://example.test", value: "fixture-key" });
  bridge.secret({ form: "key", provider: "google", value: "x".repeat(4097) });
  bridge.secret({
    form: "key",
    provider: "microsoft-foundry",
    value: "fixture-azure",
    endpoint: "x".repeat(2049),
    deployment: "x".repeat(129),
    api: "unsupported",
  });

  assert.equal(bridge.google, undefined);
  assert.deepEqual(sent, [
    ["guild-welcome:action", "connect-reopen-openrouter"],
    ["guild-welcome:model", "ollama/example:latest"],
    ["guild-welcome:account-remove", accountRow],
    ["guild-welcome:secret", { form: "key", provider: "microsoft-foundry", value: "fixture-azure" }],
  ]);
});

test("the welcome bridge sends only a typed email for Google sign-in, on its own channel", () => {
  const { bridge, sent } = preload();
  bridge.googleSignIn(" member@example.test ");
  bridge.googleSignIn("member");
  bridge.googleSignIn("a b@example.test");
  bridge.googleSignIn("x".repeat(320) + "@example.test");
  bridge.googleSignIn({ email: "member@example.test" });
  bridge.googleSignIn(undefined);
  // Guide steps, Copy, Check again and the file picker are plain actions the app checks.
  for (const action of [
    "google-open-project",
    "google-open-apis",
    "google-open-consent",
    "google-open-audience",
    "google-open-client",
    "google-copy-install",
    "google-check",
    "google-choose-file",
    "google-reopen",
    "google-cancel",
  ]) {
    bridge.action(action);
  }
  bridge.action("google-open-https://evil.test");
  assert.deepEqual(sent, [
    ["guild-welcome:google-sign-in", "member@example.test"],
    ...[
      "google-open-project",
      "google-open-apis",
      "google-open-consent",
      "google-open-audience",
      "google-open-client",
      "google-copy-install",
      "google-check",
      "google-choose-file",
      "google-reopen",
      "google-cancel",
    ].map((action) => ["guild-welcome:action", action]),
  ]);
  assert.deepEqual(Object.keys(bridge).sort(), [
    "action",
    "googleSignIn",
    "model",
    "onView",
    "ready",
    "removeAccount",
    "secret",
  ]);
});
