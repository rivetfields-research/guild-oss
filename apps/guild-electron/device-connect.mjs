/** Provider choices use the managed engine's auth store and published model catalog. */
export const SUBSCRIPTIONS = {
  chatgpt: {
    provider: "openai",
    method: "oauth",
    label: "ChatGPT / Codex",
    text: "Sign in with your ChatGPT subscription.",
  },
  claude: {
    provider: "anthropic",
    label: "Claude",
    text: "Connect with a Claude Code setup token.",
  },
  copilot: {
    provider: "github-copilot",
    method: "device",
    label: "GitHub Copilot",
    text: "Sign in with a one-time device code.",
  },
  openrouter: {
    provider: "openrouter",
    method: "oauth",
    label: "OpenRouter",
    text: "Sign in to your OpenRouter account.",
  },
  google: {
    provider: "google",
    method: "oauth",
    label: "Google AI",
    text: "Sign in with your Google AI subscription. Google decides which plans it accepts.",
  },
};

// Azure requires its resource and deployment in addition to an API key. The remaining
// providers use the engine's quick API-key setup. Keep familiar choices visible while
// the engine is starting, and use its capabilities to discover any additional providers.
const builtInKeyChoices = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Gemini",
  openrouter: "OpenRouter",
  groq: "Groq",
  mistral: "Mistral",
  deepseek: "DeepSeek",
  xai: "xAI",
  "microsoft-foundry": "Azure (Microsoft Foundry)",
};

const providerId = /^[a-z0-9][a-z0-9-]{0,79}$/u;

export function keyProviders(capabilities = []) {
  const labels = { ...builtInKeyChoices };
  for (const { provider, quickApiKeySetup, loginOptions } of capabilities) {
    if (!quickApiKeySetup || !providerId.test(provider ?? "") || Object.hasOwn(labels, provider))
      continue;
    labels[provider] = loginOptions?.[0]?.providerLabel || provider;
  }
  return Object.entries(labels).map(([id, label]) => ({ id, label }));
}

export function checkSecret(kind, provider, raw, choices = keyProviders()) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { error: kind === "claude" ? "Paste your token." : "Paste your key." };
  if (value.length > 4096 || /\s/u.test(value))
    return { error: "Check that you pasted the entire credential." };
  if (kind === "claude") {
    if (!value.startsWith("sk-ant-oat01-"))
      return { error: "A Claude token starts with sk-ant-oat01-." };
    if (value.length < 80) return { error: "That token is too short. Paste all of it." };
    return { value, provider: "anthropic" };
  }
  if (kind !== "key" || !choices.some(({ id }) => id === provider))
    return { error: "Choose an API key provider." };
  if (provider === "openai") {
    if (value.startsWith("sk-ant-")) return { error: "That’s an Anthropic key. Pick Anthropic." };
    if (!/^sk-[A-Za-z0-9_-]{20,}$/u.test(value)) return { error: "An OpenAI key starts with sk-." };
  }
  if (provider === "anthropic") {
    if (value.startsWith("sk-ant-oat"))
      return { error: "That’s a Claude plan token. Use the Claude row." };
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/u.test(value))
      return { error: "An Anthropic key starts with sk-ant-." };
  }
  return { value, provider };
}

export function checkAzureDeployment(resource, name, api = "openai-completions") {
  const url = typeof resource === "string" && URL.parse(resource.trim());
  const deployment = typeof name === "string" ? name.trim() : "";
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/^[a-z\d-]+\.(?:openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/u.test(
      url.hostname,
    ) ||
    !["/", "/openai/v1", "/openai/v1/"].includes(url.pathname) ||
    url.search ||
    url.hash
  ) {
    return { error: "Enter your Azure resource URL from the Azure portal." };
  }
  if (!/^[\w.-]{1,128}$/u.test(deployment)) return { error: "Enter your Azure deployment name." };
  if (api !== "openai-responses" && api !== "openai-completions")
    return { error: "Choose your Azure deployment API." };
  return {
    baseUrl: url.origin + "/openai/v1",
    api,
    models: [{ id: deployment, name: deployment }],
  };
}

export const OWNER_AGENT = "main";
const forOwner = ["--agent", OWNER_AGENT];
const accountRPC = (method, params = {}) => [
  "gateway",
  "call",
  method,
  "--params",
  JSON.stringify({ agentId: OWNER_AGENT, ...params }),
  "--timeout",
  "30000",
  "--json",
];
export const commands = {
  login: (row) => {
    const { provider, method } = SUBSCRIPTIONS[row];
    return ["models", "auth", "login", "--provider", provider, "--method", method, ...forOwner];
  },
  claudeToken: () => ["models", "auth", "paste-token", "--provider", "anthropic", ...forOwner],
  key: (provider) => ["models", "auth", "paste-api-key", "--provider", provider, ...forOwner],
  model: (ref) => ["models", "set", ref],
  logout: (provider, profileId) =>
    accountRPC("models.authLogout", { provider, profileIds: [profileId] }),
  configPatch: () => ["config", "patch", "--stdin"],
  status: ({ shared = false } = {}) => ["models", "status", "--json", ...(shared ? [] : forOwner)],
  capabilities: () => accountRPC("models.authStatus"),
  catalog: () => ["models", "list", "--all", "--json", ...forOwner],
};

const signInHosts = {
  chatgpt: new Set(["auth.openai.com", "chatgpt.com", "auth0.openai.com"]),
  copilot: new Set(["github.com"]),
  openrouter: new Set(["openrouter.ai"]),
  google: new Set(["accounts.google.com"]),
};

export function findSignInURL(row, line) {
  for (const match of String(line).matchAll(/https:\/\/[^\s"'<>│|]+/gu)) {
    const url = URL.parse(match[0]);
    if (!url || !signInHosts[row]?.has(url.hostname) || url.username || url.password || url.port)
      continue;
    if (row === "copilot" && url.pathname !== "/login/device") continue;
    if (row === "openrouter" && url.pathname !== "/auth") continue;
    if (row === "google" && url.pathname !== "/o/oauth2/v2/auth") continue;
    return url.href;
  }
}

export function findDeviceCode(line) {
  return String(line).match(/\b[A-Z\d]{4}-[A-Z\d]{4}\b/u)?.[0];
}

export function connectRows({ claudeCode = true, subscriptions = [], rows = {} } = {}) {
  return Object.entries(SUBSCRIPTIONS).map(([id, { label, text }]) => {
    const row = { id, label, text };
    const current = rows[id] ?? {};
    if (subscriptions.includes(id)) {
      return {
        ...row,
        tag: "Connected",
        state: "connected",
        ...(current.account ? { text: "Signed in as " + current.account } : {}),
      };
    }
    if (id === "claude" && !claudeCode && current.state !== "form" && current.state !== "busy") {
      return {
        ...row,
        state: "form",
        text: "Run claude setup-token in Terminal, then paste the token here.",
        install: true,
      };
    }
    if (current.state === "waiting") {
      return {
        ...row,
        state: "waiting",
        text: current.text ?? "Waiting for your browser…",
        reopen: Boolean(current.url),
        code: current.code,
      };
    }
    if (current.state === "busy")
      return { ...row, state: "busy", text: current.text ?? "Connecting…" };
    if (current.state === "code")
      return {
        ...row,
        state: "code",
        text: "Approve, then paste the code your browser shows.",
        error: current.error,
      };
    if (current.state === "form")
      return {
        ...row,
        state: "form",
        text: "Paste the token from claude setup-token.",
        install: !claudeCode,
        error: current.error,
      };
    return { ...row, state: "idle", error: current.error };
  });
}

const localProviders = {
  ollama: { label: "Ollama", baseUrl: "http://127.0.0.1:11434", api: "ollama", path: "/api/tags" },
  lmstudio: {
    label: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    api: "openai-completions",
    path: "/models",
  },
};

export function localRows(rows) {
  return Object.entries(localProviders).map(([id, { label, baseUrl }]) => {
    const row = rows[id] ?? {};
    return { id, label, text: baseUrl, state: row.state ?? "idle", error: row.error };
  });
}

/** Probe only the standard loopback addresses; never follow a redirect off the Mac. */
export async function detectLocalProvider(id, request = fetch) {
  const provider = localProviders[id];
  if (!Object.hasOwn(localProviders, id)) return { error: "Choose a local model provider." };
  let data;
  try {
    const reply = await request(provider.baseUrl + provider.path, {
      redirect: "error",
      signal: AbortSignal.timeout(2_500),
    });
    if (!reply.ok) throw new Error("Model server unavailable");
    data = await reply.json();
  } catch {
    return { error: `Start the ${provider.label} server at ${provider.baseUrl} and try again.` };
  }
  const names =
    id === "ollama"
      ? Array.isArray(data?.models)
        ? data.models.filter((model) => !model?.remote_host).map((model) => model?.name)
        : []
      : Array.isArray(data?.data)
        ? data.data.map((model) => model?.id)
        : [];
  const models = [
    ...new Set(
      names.filter(
        (name) =>
          typeof name === "string" &&
          name.trim() &&
          name.length <= 256 &&
          !/\s/u.test(name) &&
          !/:cloud(?:$|-)/u.test(name),
      ),
    ),
  ].map((name) => ({ id: name, name }));
  if (!models.length) return { error: `Load a model in ${provider.label}, then try again.` };
  return { baseUrl: provider.baseUrl, api: provider.api, models };
}

export function configureConnectedProvider(config, id, connection) {
  const models = config.models ?? {};
  const providers = models.providers ?? {};
  const prior = providers[id] ?? {};
  const priorModels = prior.baseUrl === connection.baseUrl ? (prior.models ?? []) : [];
  const merged = new Map(priorModels.map((model) => [model.id, model]));
  for (const model of connection.models) if (!merged.has(model.id)) merged.set(model.id, model);
  return {
    ...config,
    models: {
      ...models,
      providers: { ...providers, [id]: { ...prior, ...connection, models: [...merged.values()] } },
    },
  };
}

export function parseEngineJSON(text) {
  try {
    return JSON.parse(String(text ?? "").trim());
  } catch {
    return undefined;
  }
}

export function connectedFromStatus(text) {
  const status = parseEngineJSON(text);
  const entries = Array.isArray(status?.auth?.providers) ? status.auth.providers : [];
  const has = (id, kinds) => {
    const profiles = entries.find(({ provider }) => provider === id)?.profiles;
    return kinds.some((kind) => profiles?.[kind] > 0);
  };
  const subscriptions = [
    ...(has("openai", ["oauth"]) ? ["chatgpt"] : []),
    ...(has("anthropic", ["oauth", "token"]) ? ["claude"] : []),
    ...(has("github-copilot", ["oauth", "token"]) ? ["copilot"] : []),
    ...(entries
      .find(({ provider }) => provider === "openrouter")
      ?.profiles?.labels?.some((label) => label.startsWith("openrouter:default="))
      ? ["openrouter"]
      : []),
    ...(has("google", ["oauth"]) ? ["google"] : []),
  ];
  const providers = entries
    .filter(
      ({ provider, effective }) =>
        providerId.test(provider ?? "") &&
        provider !== "guild-metered-provider" &&
        effective?.kind &&
        effective.kind !== "missing",
    )
    .map(({ provider }) => provider);
  return {
    providers,
    subscriptions,
    defaultModel: status?.resolvedDefault ?? status?.defaultModel,
  };
}

export function modelChoices(catalog, providers, connections = {}) {
  const rows = Array.isArray(catalog?.models) ? catalog.models : [];
  const choices = new Map();
  for (const { key, name, available } of rows) {
    if (typeof key !== "string" || available !== true) continue;
    const provider = key.split("/", 1)[0];
    if (!providers.includes(provider)) continue;
    choices.set(key, { id: key, label: name || key, text: key });
  }
  for (const [provider, connection] of Object.entries(connections)) {
    for (const model of connection.models) {
      const key = provider + "/" + model.id;
      if (!choices.has(key)) choices.set(key, { id: key, label: model.name, text: key });
    }
  }
  return [...choices.values()];
}

// The model a new setup starts with, so onboarding needs no "choose a model" step: an
// affordable everyday model of the connected providers (#76). Guild never picks a top-tier
// model (Claude Opus, GPT "pro"/Astra) on its own; the user can still choose one.
const DEFAULT_MODEL_PREFERENCE = [
  /^openai(?:-codex)?\/gpt-6\.1-sol$/u,
  /^openai(?:-codex)?\/gpt-6(?:\.\d+)?(?:-sol)?$/u,
  /^anthropic\/claude-sonnet-5-5$/u,
  /^anthropic\/claude-sonnet-/u,
  /^anthropic\/claude-haiku-/u,
  /^github-copilot\/(?:gpt-6(?:\.\d+)?(?:-sol)?$|claude-sonnet-)/u,
  /^openrouter\/(?:openai\/gpt-6(?:\.\d+)?(?:-sol)?$|anthropic\/claude-sonnet-)/u,
];

// Premium models that cost the most and use up a plan's allowance fastest.
const PREMIUM_MODEL = /(?:^|\/)claude-(?:opus|mythos)|(?:^|\/)gpt-[\d.]+-(?:pro|astra)\b/u;

export function isPremiumModel(id) {
  return PREMIUM_MODEL.test(String(id ?? ""));
}

export function pickDefaultModel(choices = []) {
  for (const pattern of DEFAULT_MODEL_PREFERENCE) {
    const match = choices.find(({ id }) => pattern.test(id));
    if (match) return match;
  }
  // Undefined when only premium models are offered: the user chooses one themselves.
  return choices.find(({ id }) => !isPremiumModel(id));
}

const plainEmail = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/u;
export const signedInAccount = (output) => String(output ?? "").match(plainEmail)?.[0];

export const CLAUDE_NEEDS_PLAN =
  "Claude needs a Pro or Max plan. Try again or choose another provider.";
export function cancelledRow(id, current = {}) {
  return id === "claude" && current.url ? { error: "Claude sign-in cancelled." } : {};
}
