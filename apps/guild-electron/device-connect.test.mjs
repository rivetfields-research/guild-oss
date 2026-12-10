import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAzureDeployment,
  checkSecret,
  commands,
  configureConnectedProvider,
  connectedFromStatus,
  connectRows,
  detectLocalProvider,
  findDeviceCode,
  findSignInURL,
  keyProviders,
  localRows,
  modelChoices,
  isPremiumModel,
  pickDefaultModel,
} from "./device-connect.mjs";

test("the connection choices include subscriptions, keys, and both local servers", () => {
  assert.deepEqual(
    connectRows().map(({ id }) => id),
    ["chatgpt", "claude", "copilot", "openrouter", "google"],
  );
  assert.deepEqual(
    localRows({}).map(({ id }) => id),
    ["ollama", "lmstudio"],
  );
  assert.deepEqual(
    keyProviders().map(({ id }) => id),
    [
      "openai",
      "anthropic",
      "google",
      "openrouter",
      "groq",
      "mistral",
      "deepseek",
      "xai",
      "microsoft-foundry",
    ],
  );
  assert.equal(connectRows({ claudeCode: false })[1].state, "form");
});

test("quick API-key setup adds engine-supported providers", () => {
  const choices = keyProviders([
    { provider: "cerebras", quickApiKeySetup: true, loginOptions: [{ providerLabel: "Cerebras" }] },
    { provider: "device-only", quickApiKeySetup: false },
  ]);
  assert.deepEqual(choices.at(-1), { id: "cerebras", label: "Cerebras" });
  assert.equal(
    choices.some(({ id }) => id === "device-only"),
    false,
  );
  assert.deepEqual(checkSecret("key", "cerebras", "fixture-key", choices), {
    value: "fixture-key",
    provider: "cerebras",
  });
  assert.match(checkSecret("key", "device-only", "fixture-key", choices).error, /provider/u);
});

test("key validation keeps providers distinct and sends the provider ID to the engine command", () => {
  for (const [provider, key] of [
    ["openai", "sk-" + "a".repeat(24)],
    ["anthropic", "sk-ant-" + "b".repeat(24)],
    ["google", "AIza-fixture"],
    ["openrouter", "sk-or-fixture"],
    ["groq", "gsk_fixture"],
    ["mistral", "mistral-fixture"],
    ["deepseek", "sk-fixture"],
    ["xai", "xai-fixture"],
    ["microsoft-foundry", "azure-fixture"],
  ]) {
    assert.deepEqual(checkSecret("key", provider, " " + key + "\n"), { provider, value: key });
    assert.deepEqual(commands.key(provider), [
      "models",
      "auth",
      "paste-api-key",
      "--provider",
      provider,
      "--agent",
      "main",
    ]);
  }
  assert.match(checkSecret("key", "openai", "sk-ant-" + "z".repeat(40)).error, /Anthropic/u);
  assert.match(checkSecret("key", "anthropic", "sk-ant-oat01-" + "z".repeat(90)).error, /Claude/u);
  assert.match(checkSecret("claude", "", "sk-ant-oat01-token").error, /too short/u);
});

test("Azure config uses the user's Azure deployment and leaves credentials in the auth store", () => {
  const connection = checkAzureDeployment(
    "https://fixture.openai.azure.com/",
    "my-gpt",
    "openai-responses",
  );
  assert.deepEqual(connection, {
    baseUrl: "https://fixture.openai.azure.com/openai/v1",
    api: "openai-responses",
    models: [{ id: "my-gpt", name: "my-gpt" }],
  });
  assert.equal(
    checkAzureDeployment("https://fixture.openai.azure.com/", "my-gpt").api,
    "openai-completions",
  );
  assert.match(checkAzureDeployment("https://example.invalid", "my-gpt").error, /Azure resource/u);
  assert.match(
    checkAzureDeployment("https://fixture.openai.azure.com", "bad deployment").error,
    /deployment/u,
  );
  const saved = configureConnectedProvider(
    { models: { providers: { openai: { agentRuntime: { id: "openclaw" } } } } },
    "microsoft-foundry",
    connection,
  );
  assert.deepEqual(saved.models.providers["microsoft-foundry"], connection);
  assert.equal(saved.models.providers.openai.agentRuntime.id, "openclaw");
});

test("detects Ollama and LM Studio only at their fixed loopback addresses", async () => {
  const requests = [];
  const request = async (url, options) => {
    requests.push(url);
    assert.equal(options.redirect, "error");
    return {
      ok: true,
      json: async () => ({
        models: [
          { name: "llama:8b" },
          { name: "cloud:latest", remote_host: "https://example.invalid" },
        ],
        data: [{ id: "qwen" }, { id: "qwen" }],
      }),
    };
  };
  assert.deepEqual((await detectLocalProvider("ollama", request)).models, [
    { id: "llama:8b", name: "llama:8b" },
  ]);
  assert.deepEqual((await detectLocalProvider("lmstudio", request)).models, [
    { id: "qwen", name: "qwen" },
  ]);
  assert.deepEqual(requests, [
    "http://127.0.0.1:11434/api/tags",
    "http://127.0.0.1:1234/v1/models",
  ]);
  assert.match(
    (
      await detectLocalProvider("ollama", async () => {
        throw new Error("down");
      })
    ).error,
    /Start the Ollama server/u,
  );
  assert.match(
    (
      await detectLocalProvider("lmstudio", async () => ({
        ok: true,
        json: async () => ({ data: [] }),
      }))
    ).error,
    /Load a model/u,
  );
});

test("browser sign-in uses provider-specific URLs and displays the Copilot device code", () => {
  assert.equal(
    findSignInURL("chatgpt", "Open: https://auth.openai.com/oauth/authorize"),
    "https://auth.openai.com/oauth/authorize",
  );
  assert.equal(
    findSignInURL("copilot", "URL: <https://github.com/login/device>"),
    "https://github.com/login/device",
  );
  assert.equal(findSignInURL("copilot", "https://github.com/unrelated"), undefined);
  assert.equal(
    findSignInURL("openrouter", "Open: https://openrouter.ai/auth?state=fixture"),
    "https://openrouter.ai/auth?state=fixture",
  );
  assert.equal(
    findSignInURL("openrouter", "https://openrouter.ai@example.invalid/auth"),
    undefined,
  );
  assert.equal(
    findSignInURL(
      "google",
      "Open: https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&state=s",
    ),
    "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&state=s",
  );
  assert.equal(findSignInURL("google", "https://accounts.google.com/signin"), undefined);
  assert.equal(
    findSignInURL("google", "https://accounts.google.com.example.invalid/o/oauth2/v2/auth"),
    undefined,
  );
  assert.equal(findDeviceCode("│ Code: AB12-CD34 │"), "AB12-CD34");
});

test("a Google AI sign-in counts as the Google subscription; a Gemini key does not", () => {
  const status = (profiles) =>
    JSON.stringify({
      auth: { providers: [{ provider: "google", effective: { kind: "profile" }, profiles }] },
    });
  assert.deepEqual(connectedFromStatus(status({ oauth: 1 })).subscriptions, ["google"]);
  assert.deepEqual(connectedFromStatus(status({ oauth: 1 })).providers, ["google"]);
  assert.deepEqual(connectedFromStatus(status({ apiKey: 1 })).subscriptions, []);
  assert.deepEqual(connectedFromStatus(status({ apiKey: 1 })).providers, ["google"]);
});

test("the model picker includes available models from connected providers and the local probe", () => {
  const status = JSON.stringify({
    auth: {
      providers: [
        { provider: "openai", effective: { kind: "profile" }, profiles: { oauth: 1 } },
        { provider: "anthropic", effective: { kind: "profile" }, profiles: { apiKey: 1 } },
        {
          provider: "openrouter",
          effective: { kind: "profile" },
          profiles: { apiKey: 1, labels: ["openrouter:default=api-key"] },
        },
        {
          provider: "guild-metered-provider",
          effective: { kind: "profile" },
          profiles: { apiKey: 1 },
        },
      ],
    },
  });
  const connected = connectedFromStatus(status);
  assert.deepEqual(connected.subscriptions, ["chatgpt", "openrouter"]);
  assert.deepEqual(connected.providers, ["openai", "anthropic", "openrouter"]);
  assert.deepEqual(
    modelChoices(
      {
        models: [
          { key: "openai/gpt", name: "GPT", available: true },
          { key: "anthropic/retired", name: "Old Claude", available: false },
          { key: "google/gemini", name: "Gemini", available: true },
        ],
      },
      connected.providers,
      { ollama: { models: [{ id: "llama:8b", name: "Llama" }] } },
    ),
    [
      { id: "openai/gpt", label: "GPT", text: "openai/gpt" },
      { id: "ollama/llama:8b", label: "Llama", text: "ollama/llama:8b" },
    ],
  );
});

test("onboarding starts with a strong default model instead of asking", () => {
  const pick = (...ids) => pickDefaultModel(ids.map((id) => ({ id, label: id }))).id;
  assert.equal(pick("openai/gpt-4.1-mini", "openai/gpt-6.1-sol", "openai/gpt-6"), "openai/gpt-6.1-sol");
  assert.equal(pick("openai-codex/gpt-5.5", "openai-codex/gpt-6.1-sol"), "openai-codex/gpt-6.1-sol");
  assert.equal(pick("anthropic/claude-haiku-5-5", "anthropic/claude-sonnet-5-5"), "anthropic/claude-sonnet-5-5");
  assert.equal(pick("ollama/llama4", "ollama/qwen3"), "ollama/llama4");
  assert.equal(pickDefaultModel([]), undefined);
});

test("the automatic default is never an Opus-class or pro model (#76)", () => {
  const pick = (...ids) => pickDefaultModel(ids.map((id) => ({ id, label: id })))?.id;
  // Catalog order lists Opus first; a Claude subscription still starts on Sonnet.
  assert.equal(
    pick("anthropic/claude-opus-5-5", "anthropic/claude-opus-5", "anthropic/claude-sonnet-5-5"),
    "anthropic/claude-sonnet-5-5",
  );
  assert.equal(pick("anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5"), "anthropic/claude-sonnet-5");
  assert.equal(pick("anthropic/claude-opus-5-5", "anthropic/claude-haiku-5-5"), "anthropic/claude-haiku-5-5");
  assert.equal(pick("openai/gpt-6-astra", "openai/gpt-6.1-sol"), "openai/gpt-6.1-sol");
  assert.equal(pick("github-copilot/claude-opus-5.5", "github-copilot/claude-sonnet-5.5"), "github-copilot/claude-sonnet-5.5");
  assert.equal(pick("anthropic/claude-opus-5-5", "ollama/qwen3"), "ollama/qwen3");
  // Only premium models: no automatic pick, the user chooses.
  assert.equal(pick("anthropic/claude-opus-5-5", "openai/gpt-6-astra", "openai/gpt-5.5-pro"), undefined);
  assert.equal(isPremiumModel("anthropic/claude-opus-5-5"), true);
  assert.equal(isPremiumModel("anthropic/claude-sonnet-5-5"), false);
});
