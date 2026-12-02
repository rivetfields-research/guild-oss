import assert from "node:assert/strict";
import test from "node:test";
import { defaultProviderWasRemoved, parseAccountRows } from "./model-accounts.mjs";

const authStatus = (...providers) => JSON.stringify({ ts: 1, providers });
const saved = (profileId, type, fields) => ({
  profileId,
  type,
  status: "static",
  source: "saved",
  logoutSupported: true,
  ...fields,
});

test("Gateway status lists saved sign-ins, saved keys, configured keys, and local connections", () => {
  const auth = authStatus(
    {
      provider: "openai",
      profiles: [saved("openai:plan", "oauth", { email: "worker@example.test" })],
    },
    {
      provider: "anthropic",
      profiles: [saved("anthropic:manual", "token", { displayName: "Claude Pro" })],
    },
    { provider: "github-copilot", profiles: [saved("github-copilot:dev", "oauth")] },
    {
      provider: "openrouter",
      profiles: [saved("openrouter:default", "api_key"), saved("openrouter:manual", "api_key")],
    },
    { provider: "mistral", profiles: [], apiKey: { source: "config" } },
  );
  const config = { models: { providers: { lmstudio: {}, "microsoft-foundry": {} } } };
  const rows = parseAccountRows(auth, {}, config);
  assert.deepEqual(
    rows.map(({ provider, name, kind, label }) => [provider, name, kind, label]),
    [
      ["openai", "ChatGPT / Codex", "subscription", "worker@example.test"],
      ["anthropic", "Claude", "subscription", "Claude Pro"],
      ["github-copilot", "GitHub Copilot", "subscription", undefined],
      ["openrouter", "OpenRouter", "subscription", undefined],
      ["openrouter", "OpenRouter", "api-key", undefined],
      ["mistral", "Mistral", "api-key", undefined],
      ["lmstudio", "LM Studio", "local", undefined],
    ],
  );
  assert.throws(() => parseAccountRows("{}", {}, config), /could not be read/);
  const unavailable = JSON.stringify({
    ts: 0,
    providers: [],
    unavailable: { code: "PREPARED_MODEL_AUTH_UNAVAILABLE", message: "Try again" },
  });
  assert.throws(() => parseAccountRows(unavailable, {}, config), /could not be read/);
});

test("account labels keep key values private and use Gateway-provided email addresses", () => {
  const auth = authStatus(
    { provider: "openai", profiles: [saved("openai:manual", "api_key")] },
    {
      provider: "groq",
      profiles: [
        saved("groq:short", "api_key"),
        saved("groq:raw", "api_key"),
        saved("groq:ref", "api_key"),
      ],
    },
    {
      provider: "github-copilot",
      profiles: [saved("github-copilot:sign-in", "oauth", { email: "a@example.test" })],
    },
  );
  const status = {
    auth: {
      providers: [
        {
          provider: "openai",
          profiles: { labels: ["openai:manual=sk-fixtu...abcd5678 [cooldown 2m]"] },
        },
        {
          provider: "groq",
          profiles: {
            labels: [
              "groq:short=x...x",
              "groq:raw=gsk-unmasked-fixture",
              "groq:ref=ref(env:FIXTURE_KEY)",
            ],
          },
        },
      ],
    },
  };
  assert.deepEqual(parseAccountRows(auth, status, {}).map(({ label }) => label), [
    "••••5678", undefined, undefined, undefined, "a@example.test",
  ]);
});

test("Gateway status shows inherited logins and marks environment keys read-only", () => {
  const auth = authStatus(
    {
      provider: "openai",
      profiles: [
        saved("openai:cli", "oauth", { source: "external" }),
        saved("openai:other-agent", "oauth", { source: "inherited" }),
        saved("openai:secret-ref", "api_key", { logoutSupported: undefined }),
      ],
    },
    { provider: "groq", profiles: [], apiKey: { source: "env", envVar: "GROQ_API_KEY" } },
  );
  assert.deepEqual(
    parseAccountRows(auth, {}, {}).map(({ provider, profileId, removable }) => ({
      provider,
      profileId,
      removable: removable !== false,
    })),
    [
      { provider: "openai", profileId: "openai:other-agent", removable: true },
      { provider: "groq", profileId: undefined, removable: false },
    ],
  );
});

test("default model needs a fallback only when the last connection for its provider is removed", () => {
  const chatgpt = { provider: "openai", kind: "subscription" };
  const openaiKey = { provider: "openai", kind: "api-key" };
  const ollama = { provider: "ollama", kind: "local" };
  assert.equal(defaultProviderWasRemoved("openai/gpt-fixture", [chatgpt], [ollama]), true);
  assert.equal(defaultProviderWasRemoved("openai/gpt-fixture", [chatgpt], [openaiKey]), false);
  assert.equal(defaultProviderWasRemoved("openai/gpt-fixture", [ollama], [chatgpt]), false);
});
