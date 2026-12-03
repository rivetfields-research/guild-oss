// Bridge for the welcome window. The app validates each action against the current screen.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("guildWelcome", {
  onView(callback) {
    ipcRenderer.on("guild-welcome:view", (_event, view) => callback(view));
  },
  action(name) {
    if (typeof name === "string" && /^[a-z-]{1,40}$/.test(name)) ipcRenderer.send("guild-welcome:action", name);
  },
  secret(form) {
    const { form: kind, provider, value, endpoint, deployment, api } = form ?? {};
    if (typeof provider !== "string" || typeof value !== "string" || value.length > 4096) return;
    const key = kind === "key" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(provider);
    const claude = provider === "" && (kind === "claude" || kind === "claude-code");
    if (!key && !claude) return;
    const payload = { form: kind, provider, value };
    if (provider === "microsoft-foundry") {
      if (typeof endpoint === "string" && endpoint.length <= 2048) payload.endpoint = endpoint;
      if (typeof deployment === "string" && deployment.length <= 128) payload.deployment = deployment;
      if (api === "openai-completions" || api === "openai-responses") payload.api = api;
    }
    ipcRenderer.send("guild-welcome:secret", payload);
  },
  model(id) {
    if (typeof id === "string" && id.length > 0 && id.length <= 512) ipcRenderer.send("guild-welcome:model", id);
  },
  removeAccount(id) {
    if (typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)) ipcRenderer.send("guild-welcome:account-remove", id);
  },
  // "Sign in with Google" in Accounts and Models: only the typed email, never a file or secret.
  googleSignIn(email) {
    if (typeof email === "string" && email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(email.trim())) {
      ipcRenderer.send("guild-welcome:google-sign-in", email.trim());
    }
  },
  ready() {
    ipcRenderer.send("guild-welcome:ready");
  },
});
