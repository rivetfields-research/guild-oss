import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

function electronFixture(dataRoot, requests) {
  const windows = [];
  const confirmations = [];
  const responses = [];
  const loginItems = [];
  const copied = [];
  const openDialogs = [];
  let menu;
  const directories = { appData: dataRoot, home: dataRoot, userData: dataRoot };
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    setName() {},
    setPath: (kind, target) => (directories[kind] = target),
    getPath: (kind) => directories[kind],
    getAppPath: () => "/Applications/Guild.app",
    getVersion: () => "1.0.0",
    requestSingleInstanceLock: () => true,
    getLoginItemSettings: () => ({ openAtLogin: loginItems.at(-1)?.openAtLogin === true }),
    setLoginItemSettings: (settings) => loginItems.push(settings),
    whenReady: async () => {},
    focus() {},
  });
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        reload() {},
        send: (_channel, view) => (this.view = view),
        setWindowOpenHandler() {},
      });
      windows.push(this);
    }
    getBounds() {
      return { width: 1280, height: 830 };
    }
    isDestroyed() {
      return Boolean(this.destroyed);
    }
    show() {}
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
    async loadFile() {}
    async loadURL(url) {
      requests.push(url.split("#")[0]);
      this.emit("ready-to-show");
    }
  }
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const partition = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    webRequest: { onErrorOccurred() {}, onCompleted() {} },
  };
  const electron = {
    app,
    BrowserWindow,
    ipcMain,
    desktopCapturer: {},
    clipboard: { writeText: (text) => copied.push(text) },
    dialog: {
      async showOpenDialog(_window, options) {
        const filePaths = openDialogs.shift();
        assert.ok(filePaths, "unexpected open dialog");
        assert.deepEqual(options.filters, [{ name: "JSON", extensions: ["json"] }]);
        return { canceled: filePaths.length === 0, filePaths };
      },
      async showMessageBox(_window, options) {
        confirmations.push(options);
        const response = options.buttons.indexOf(responses.shift());
        assert.notEqual(response, -1, "expected confirmation button is missing");
        return { response };
      },
    },
    systemPreferences: {},
    powerMonitor: new EventEmitter(),
    powerSaveBlocker: { start: () => 1, stop() {} },
    autoUpdater: {
      setFeedURL: ({ url }) => requests.push(url),
      checkForUpdates: () => requests.push("update check"),
    },
    Menu: {
      buildFromTemplate: (template) => template,
      setApplicationMenu: (value) => (menu = value),
    },
    session: { fromPartition: () => partition },
    shell: { openExternal: async (url) => requests.push(url) },
  };
  return {
    electron,
    windows,
    confirmations,
    responses,
    loginItems,
    copied,
    openDialogs,
    menu: () => menu,
    send(window, channel, value) {
      ipcMain.emit(
        "guild-welcome:" + channel,
        {
          sender: window.webContents,
          senderFrame: window.webContents.mainFrame,
        },
        value,
      );
    },
  };
}

async function until(get, explanation) {
  for (let i = 0; i < 50; i += 1) {
    const value = get();
    if (value) return value;
    await setImmediate();
  }
  assert.fail(explanation);
}

/** Exercise main's real launch and IPC listeners without credentials, Electron or provider traffic. */
test("a fresh Mac starts offline, connects several keys, gets a default model and opens the loopback workspace", async (t) => {
  const dataRoot = mkdtempSync(path.join(os.tmpdir(), "guild-start-"));
  const requests = [];
  const fixtures = electronFixture(dataRoot, requests);
  const [realEngine, realClaude, realPlatform, realGoogle] = await Promise.all([
    import("./engine-setup.mjs"),
    import("./claude-code.mjs"),
    import("./platform.mjs"),
    import("./google-connect.mjs"),
  ]);
  const paths = realEngine.managedPaths(dataRoot);
  const calls = [];
  const profiles = new Map();
  const readConfig = () => JSON.parse(readFileSync(paths.configPath, "utf8"));
  const writeConfig = (config) => {
    writeFileSync(paths.configPath, JSON.stringify(config), { mode: 0o600 });
  };
  const json = (data) => ({ code: 0, stdout: JSON.stringify(data) });
  let installed = false;
  let engineStops = 0;
  let failAuthStatus = false;
  let withdrawAuthAfterNextLogout = false;
  let authSnapshotUnavailable = false;
  let envDeepSeekKey = false;

  const overrides = {
    ...realEngine,
    readBundledEngine: () => ({ version: "fixture" }),
    deviceEngineState: () => (installed ? "ready" : "install"),
    managedPointer: () =>
      installed ? { configPath: paths.configPath, start: paths.launcher } : undefined,
    async installEngine(_bundle, _paths, { pointerFile }) {
      mkdirSync(paths.state, { recursive: true });
      writeConfig({
        gateway: { bind: "loopback", port: 19400 },
        agents: {
          defaults: { systemAgent: { agentId: "main" } },
          entries: { main: { model: "deepseek/fixture" }, researcher: { name: "Researcher" } },
        },
      });
      realEngine.writePointerOnce(pointerFile, paths);
      installed = true;
    },
    async stopEngine() {
      engineStops += 1;
      return false;
    },
    async runEngineCommand(_paths, argv, options = {}) {
      calls.push({ argv, input: options.input });
      if (argv[1] === "auth" && argv[2] === "login") {
        assert.ok(argv.includes("openai"));
        profiles.set("openai:fixture", {
          id: "openai:fixture",
          provider: "openai",
          type: "oauth",
          email: "member@example.test",
        });
        return { code: 0, output: "Signed in as member@example.test" };
      }
      if (argv.includes("paste-api-key") || argv.includes("paste-token")) {
        const provider = argv[argv.indexOf("--provider") + 1];
        const type = argv.includes("paste-token") ? "token" : "api_key";
        const id = provider + ":manual";
        profiles.set(id, { id, provider, type });
        return { code: 0 };
      }
      const config = readConfig();
      if (argv[0] === "gateway" && argv[1] === "call") {
        const paramsIndex = argv.indexOf("--params");
        const params = paramsIndex === -1 ? {} : JSON.parse(argv[paramsIndex + 1]);
        if (argv[2] === "cron.list") {
          assert.equal(params.compact, true);
          return json({ jobs: [{ id: "brief", enabled: true, nextRunAtMs: Date.now() + 3_600_000 }] });
        }
        if (argv[2] === "models.authStatus") {
          if (failAuthStatus) return { code: 1, stdout: "" };
          assert.equal(params.agentId, "main");
          if (authSnapshotUnavailable) {
            return json({
              ts: 1,
              providers: [],
              unavailable: { code: "PREPARED_MODEL_AUTH_UNAVAILABLE", message: "Try again" },
            });
          }
          const providers = new Map();
          for (const { id, provider, type, email } of profiles.values()) {
            const entry = providers.get(provider) ?? {
              provider,
              displayName: provider,
              status: "static",
              profiles: [],
            };
            entry.profiles.push({
              profileId: id,
              type,
              status: "static",
              source: "saved",
              logoutSupported: true,
              email,
            });
            providers.set(provider, entry);
          }
          for (const [provider, entry] of Object.entries(config.models?.providers ?? {})) {
            if (entry.apiKey && !["ollama", "lmstudio"].includes(provider)) {
              providers.set(provider, {
                provider,
                displayName: provider,
                status: "static",
                profiles: providers.get(provider)?.profiles ?? [],
                apiKey: { source: "config" },
              });
            }
          }
          if (envDeepSeekKey) {
            providers.set("deepseek", {
              provider: "deepseek",
              displayName: "DeepSeek",
              status: "static",
              profiles: providers.get("deepseek")?.profiles ?? [],
              apiKey: { source: "env", envVar: "DEEPSEEK_API_KEY" },
            });
          }
          return json({
            ts: 1,
            providers: [...providers.values()].sort((a, b) => a.provider.localeCompare(b.provider)),
            providerCapabilities: [{ provider: "cerebras", quickApiKeySetup: true }],
          });
        }
        if (argv[2] === "models.authLogout") {
          const { agentId, provider, profileIds } = params;
          assert.equal(agentId, "main");
          for (const id of profileIds) {
            assert.equal(profiles.get(id)?.provider, provider);
            profiles.delete(id);
          }
          if (withdrawAuthAfterNextLogout) {
            withdrawAuthAfterNextLogout = false;
            authSnapshotUnavailable = true;
            return json({
              provider,
              removedProfiles: profileIds,
              abortedRunIds: [],
              warning: "Model auth changes were saved, but the Gateway could not refresh them.",
            });
          }
          return json({ provider, removedProfiles: profileIds, abortedRunIds: [] });
        }
      }
      if (argv.join(" ") === "config patch --stdin") {
        const patch = JSON.parse(options.input);
        for (const [provider, entry] of Object.entries(patch.models.providers)) {
          if (entry === null) delete config.models.providers[provider];
          else if (entry.apiKey === null) delete config.models.providers[provider].apiKey;
        }
        writeConfig(config);
        return { code: 0 };
      }
      if (argv[1] === "status") {
        const primary =
          (argv.includes("--agent") ? config.agents.entries.main.model : undefined) ??
          config.agents.defaults?.model?.primary;
        return json({
          defaultModel: primary,
          resolvedDefault: primary,
          auth: {
            providers: [
              ...[...profiles.values()].map(({ id, provider, type }) => ({
                provider,
                effective: { kind: "profiles" },
                profiles: {
                  [type === "api_key" ? "apiKey" : type]: 1,
                  labels: [id + "=sk-fixtu...0831ABCD"],
                },
              })),
              ...Object.entries(config.models?.providers ?? {}).map(([provider, entry]) => ({
                provider,
                effective: {
                  kind: entry.apiKey || ["ollama", "lmstudio"].includes(provider)
                    ? "models.json"
                    : "missing",
                },
              })),
            ],
          },
        });
      }
      if (argv[1] === "list") {
        const saved = new Set([...profiles.values()].map(({ provider }) => provider));
        if (envDeepSeekKey) saved.add("deepseek");
        const cloud = ["google", "groq", "deepseek", "cerebras", "anthropic", "openai"]
          .filter((provider) => saved.has(provider))
          .map((provider) => ({ key: provider + "/fixture", name: provider, available: true }));
        const local = Object.entries(config.models?.providers ?? {}).flatMap(([provider, entry]) =>
          entry.models.map(({ id, name }) => ({ key: provider + "/" + id, name, available: true })),
        );
        return json({ models: [...cloud, ...local] });
      }
      if (argv[1] === "set") {
        config.agents.defaults = { ...config.agents.defaults, model: { primary: argv[2] } };
        writeConfig(config);
        return { code: 0 };
      }
      assert.fail("Unexpected engine command " + argv.join(" "));
    },
  };
  const previousRoot = process.env.GUILD_DESKTOP_DATA_ROOT;
  const previousResources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
  process.env.GUILD_DESKTOP_DATA_ROOT = dataRoot;
  Object.defineProperty(process, "resourcesPath", { value: dataRoot, configurable: true });
  const claude = { ...realClaude, findClaudeCode: () => undefined };
  // This is a Mac on Apple Silicon, whichever computer runs the test.
  const platform = {
    ...realPlatform,
    platformFeatures: () => realPlatform.platformFeatures("darwin", "arm64"),
    canInstallUpdates: (options) => realPlatform.canInstallUpdates({ ...options, platform: "darwin", arch: "arm64" }),
  };
    // A pretend gog: nothing here runs the real one or reaches a Google account.
  const gog = { installed: false, accounts: [], clients: [], runs: [], signIns: [], failSignIn: false };
  const google = {
    ...realGoogle,
    findGog: () => (gog.installed ? "/opt/homebrew/bin/gog" : undefined),
    async runGog(file, args, options = {}) {
      gog.runs.push({ file, args, input: options.input });
      if (args.join(" ") === "auth list --json --no-input") {
        return { code: 0, stdout: JSON.stringify({ accounts: gog.accounts.map((email) => ({ email })) }), stderr: "" };
      }
      if (args.join(" ") === "auth credentials list --json --no-input") {
        return { code: 0, stdout: JSON.stringify({ clients: gog.clients }), stderr: "" };
      }
      if (args.join(" ") === "auth credentials set - --no-input") {
        gog.clients = [{ client: "default" }];
        return { code: 0, stdout: "client\tdefault\n", stderr: "" };
      }
      assert.fail("Unexpected gog command " + args.join(" "));
    },
    async startGogSignIn(file, email, { onOutput }) {
      gog.signIns.push({ file, args: realGoogle.gogCommands.signIn(email) });
      onOutput("Opening browser for authorization…\nhttps://accounts.google.com/o/oauth2/auth?state=fixture\n");
      await setImmediate();
      if (gog.failSignIn) return { code: 1, output: "Error: oauth2: access_denied", cancelled: false };
      gog.accounts.push(email);
      return { code: 0, output: "email\t" + email + "\n", cancelled: false };
    },
  };
  globalThis.guildDesktopFixture = { electron: fixtures.electron, engine: overrides, claude, platform, google };
  const modules = {
    electron: Object.keys(fixtures.electron),
    engine: Object.keys(overrides),
    claude: Object.keys(claude),
    platform: Object.keys(platform),
    google: Object.keys(google),
  };
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const name =
        specifier === "electron"
          ? "electron"
          : specifier === "./engine-setup.mjs"
            ? "engine"
            : specifier === "./claude-code.mjs"
              ? "claude"
              : specifier === "./platform.mjs" && context.parentURL?.endsWith("/desktop-main.mjs")
                ? "platform"
                : specifier === "./google-connect.mjs"
                  ? "google"
                  : undefined;
      if (!name) return next(specifier, context);
      const source = modules[name]
        .map((key) => `export const ${key} = globalThis.guildDesktopFixture.${name}.${key};`)
        .join("\n");
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
    },
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(String(url));
    if (url === "http://127.0.0.1:11434/api/tags") {
      return { ok: true, json: async () => ({ models: [{ name: "llama:8b" }] }) };
    }
    if (url === "http://127.0.0.1:1234/v1/models") {
      return { ok: true, json: async () => ({ data: [{ id: "local/fixture" }] }) };
    }
    throw new Error("Unexpected external request");
  });
  t.mock.method(http, "get", (url, _options, onResponse) => {
    requests.push(url);
    queueMicrotask(() => onResponse({ statusCode: 200, destroy() {} }));
    return new EventEmitter();
  });
  t.after(() => {
    hook.deregister();
    delete globalThis.guildDesktopFixture;
    if (previousRoot === undefined) delete process.env.GUILD_DESKTOP_DATA_ROOT;
    else process.env.GUILD_DESKTOP_DATA_ROOT = previousRoot;
    if (previousResources) Object.defineProperty(process, "resourcesPath", previousResources);
    else delete process.resourcesPath;
    for (const window of fixtures.windows) if (!window.isDestroyed()) window.destroy();
    rmSync(dataRoot, { recursive: true, force: true });
  });

  await import("./desktop-main.mjs");
  const welcome = await until(() => fixtures.windows[0], "welcome window opens");
  fixtures.send(welcome, "ready");
  assert.equal(welcome.view.title, "Connect the AI you already use");
  assert.deepEqual(requests, []);
  assert.deepEqual(calls, []);
  assert.equal(
    fixtures.menu()[0].submenu.some(({ label }) => label === "Check for Updates…"),
    false,
  );

  const help = fixtures.menu().find(({ role }) => role === "help");
  assert.deepEqual(help.submenu.map(({ label }) => label), ["Report a Problem…"]);
  help.submenu[0].click();
  await setImmediate();
  const report = new URL(requests.pop());
  assert.equal(report.pathname, "/rivetfields-research/guild-oss/issues/new");
  assert.equal(report.searchParams.get("version"), "1.0.0");
  assert.deepEqual(requests, []);

  const accountMenu = fixtures.menu()[0].submenu.find(({ label }) => label === "Accounts and Models…");
  assert.ok(accountMenu);
  await t.test("Opening Accounts before onboarding shows setup without preparing the engine", async () => {
    accountMenu.click();
    try {
      assert.equal(welcome.view.kind, "connect");
      await setImmediate();
      assert.equal(installed, false);
      assert.equal(engineStops, 0);
      assert.deepEqual(calls, []);
      assert.deepEqual(requests, []);
    } finally {
      fixtures.send(welcome, "action", "setup-back");
    }
  });

  fixtures.send(welcome, "action", "start-setup");
  assert.deepEqual(
    welcome.view.rows.map(({ id }) => id),
    ["chatgpt", "claude", "copilot", "openrouter", "google"],
  );
  assert.deepEqual(
    welcome.view.localRows.map(({ id }) => id),
    ["ollama", "lmstudio"],
  );
  for (const provider of ["google", "groq", "deepseek", "cerebras"]) {
    fixtures.send(welcome, "action", "choose-key");
    await until(
      () => welcome.view.providers?.some(({ id }) => id === provider),
      "key provider is available",
    );
    const value = "fixture-" + provider;
    fixtures.send(welcome, "secret", { form: "key", provider, value });
    await until(
      () => welcome.view.kind === "connect" && welcome.view.start.enabled,
      "key is saved",
    );
    assert.ok(
      calls.some(
        ({ argv, input }) =>
          argv.includes(provider) && !argv.includes(value) && input === value + "\n",
      ),
    );
  }

  assert.equal(welcome.view.rows.find(({ id }) => id === "claude").state, "form");
  const token = "sk-ant-oat01-" + "t".repeat(90);
  fixtures.send(welcome, "secret", { form: "claude", provider: "", value: token });
  await until(
    () => welcome.view.rows.find(({ id }) => id === "claude").state === "connected",
    "Claude setup token is saved",
  );
  assert.ok(
    calls.some(({ argv, input }) => argv.includes("paste-token") && input === token + "\n"),
  );

  fixtures.send(welcome, "action", "connect-ollama");
  await until(
    () => welcome.view.localRows.find(({ id }) => id === "ollama").state === "connected",
    "local server is connected",
  );
  fixtures.send(welcome, "action", "connect-lmstudio");
  await until(
    () => welcome.view.localRows.find(({ id }) => id === "lmstudio").state === "connected",
    "a second local server is connected",
  );

  fixtures.send(welcome, "action", "connect-start");
  // No "choose a model" step: Guild saves a strong default and opens the workspace.
  const workspace = await until(() => fixtures.windows[1], "workspace opens");
  const saved = calls.find(({ argv }) => argv[0] === "models" && argv[1] === "set");
  assert.ok(saved, "a default model is saved without asking");
  assert.equal(workspace.options.title, "Guild");
  assert.equal(workspace.options.webPreferences.backgroundThrottling, false);
  assert.ok(requests.length && requests.every((url) => url.startsWith("http://127.0.0.1:")));
  const owner = JSON.parse(
    readFileSync(path.join(dataRoot, "guild-desktop", "local-setup.json"), "utf8"),
  );
  const pointer = JSON.parse(
    readFileSync(path.join(dataRoot, "guild-desktop", "local-workspace.json"), "utf8"),
  );
  assert.equal(owner.complete, true);
  assert.equal(owner.ownerId, pointer.ownerUserId);
  // The owner has a schedule, so Guild opens at login from now on (macOS only).
  if (process.platform === "darwin") {
    await until(() => fixtures.loginItems.length, "open at login is turned on for the schedule");
    assert.deepEqual(fixtures.loginItems, [{ openAtLogin: true, openAsHidden: true }]);
    const loginItem = fixtures
      .menu()[0]
      .submenu.find(({ label }) => label === "Open Guild at Login");
    assert.equal(loginItem.checked, true);
  }

  const configuredProvider = {
    baseUrl: "https://api.example.test/v1",
    models: [{ id: "fixture", name: "Configured model" }],
  };
  const config = readConfig();
  config.models.providers.mistral = { ...configuredProvider, apiKey: "fixture-config-key" };
  writeConfig(config);

  async function openAccountsWindow() {
    const index = fixtures.windows.length;
    accountMenu.click();
    const window = await until(() => fixtures.windows[index], "Accounts & Models window opens");
    fixtures.send(window, "ready");
    return window;
  }
  const stopsBeforeAccounts = engineStops;
  let accounts = await openAccountsWindow();
  const currentAccounts = () =>
    accounts.view?.kind === "accounts" && !accounts.view.busy && !accounts.view.loading
      ? accounts.view
      : undefined;
  const accountRow = (name) => currentAccounts()?.rows?.find((row) => row.name === name);
  const logoutCalls = () =>
    calls
      .filter(({ argv }) => argv[0] === "gateway" && argv[2] === "models.authLogout")
      .map(({ argv }) => JSON.parse(argv[argv.indexOf("--params") + 1]));

  await t.test("Opening Accounts keeps the engine running", async () => {
    await until(() => accountRow("Google Gemini"), "the saved accounts load");
    assert.equal(engineStops, stopsBeforeAccounts);
  });

  await t.test("Accounts shows Google, guides the setup and signs in through gog", async () => {
    const googleView = () => currentAccounts()?.google;
    await until(() => googleView()?.installed === false, "gog is reported missing");
    assert.equal(googleView().installCommand, "brew install gogcli");
    assert.equal(gog.runs.length, 0);
    fixtures.send(accounts, "action", "google-copy-install");
    assert.deepEqual(fixtures.copied, ["brew install gogcli"]);

    gog.installed = true;
    fixtures.send(accounts, "action", "google-check");
    await until(() => googleView()?.installed === true && !googleView().checking, "gog status loads");
    assert.deepEqual(googleView().accounts, []);
    assert.equal(googleView().clientReady, false);
    assert.equal(JSON.stringify(googleView()).includes("https://"), false);

    const opened = requests.length;
    for (const step of ["project", "apis", "consent", "audience", "client"]) {
      fixtures.send(accounts, "action", "google-open-" + step);
    }
    fixtures.send(accounts, "action", "google-open-elsewhere");
    await setImmediate();
    assert.deepEqual(
      requests.slice(opened),
      realGoogle.GOOGLE_STEPS.map(({ url }) => url),
    );

    // A file that isn't a Desktop app client never reaches gog.
    const folder = mkdtempSync(path.join(os.tmpdir(), "guild-google-"));
    const webClient = path.join(folder, "web.json");
    writeFileSync(webClient, JSON.stringify({ web: { client_id: "1-a.apps.googleusercontent.com", client_secret: "fixture" } }));
    fixtures.openDialogs.push([webClient]);
    fixtures.send(accounts, "action", "google-choose-file");
    await until(() => googleView()?.error, "the wrong file is refused");
    assert.match(googleView().error, /Desktop app/);
    assert.equal(gog.runs.some(({ args }) => args.includes("set")), false);

    const clientText = JSON.stringify({
      installed: { client_id: "1-a.apps.googleusercontent.com", client_secret: "GOCSPX-fixture" },
    });
    const desktopClient = path.join(folder, "client_secret_fixture.json");
    writeFileSync(desktopClient, clientText);
    fixtures.openDialogs.push([desktopClient]);
    fixtures.send(accounts, "action", "google-choose-file");
    await until(() => googleView()?.clientReady && !googleView().working, "the client is saved");
    const saved = gog.runs.find(({ args }) => args.includes("set"));
    assert.deepEqual(saved.args, ["auth", "credentials", "set", "-", "--no-input"]);
    assert.equal(saved.input, clientText);
    assert.equal(JSON.stringify(accounts.view).includes("GOCSPX-fixture"), false);

    fixtures.send(accounts, "google-sign-in", "not an email");
    assert.match(googleView().error, /Gmail address/);
    assert.equal(gog.signIns.length, 0);

    gog.failSignIn = true;
    fixtures.send(accounts, "google-sign-in", "member@example.test");
    await until(() => !googleView()?.working && googleView()?.error, "a refused sign-in is explained");
    assert.match(googleView().error, /published/);
    gog.failSignIn = false;

    fixtures.send(accounts, "google-sign-in", "member@example.test");
    await until(() => googleView()?.accounts.includes("member@example.test"), "Google is connected");
    assert.match(googleView().notice, /summarise your inbox/);
    assert.deepEqual(gog.signIns.at(-1).args, [
      "auth", "add", "member@example.test", "--services", "gmail,calendar,drive,contacts,docs,sheets", "--timeout", "5m",
    ]);
    // Another window's page cannot start a sign-in.
    const other = new fixtures.electron.BrowserWindow({});
    fixtures.send(other, "google-sign-in", "member@example.test");
    await setImmediate();
    assert.equal(gog.signIns.length, 2);
    other.destroy();
    rmSync(folder, { recursive: true, force: true });
  });

  await t.test("Google's \"Set it up for me\" hands the setup to the Chief", async () => {
    const before = requests.length;
    fixtures.send(accounts, "action", "google-chief");
    await until(
      () => requests.slice(before).find((url) => url.endsWith("/custodian?intent=connect-google")),
      "the Chief opens with the Google request",
    );
    accounts = await openAccountsWindow();
  });

  await t.test("A Gateway read failure displays an Accounts error without stopping the engine", async () => {
    fixtures.send(accounts, "action", "accounts-close");
    failAuthStatus = true;
    try {
      accounts = await openAccountsWindow();
      await until(() => currentAccounts()?.error, "the Accounts load error is shown");
      assert.equal(engineStops, stopsBeforeAccounts);
    } finally {
      failAuthStatus = false;
    }
    fixtures.send(accounts, "action", "accounts-close");
    accounts = await openAccountsWindow();
  });

  await t.test("Accounts offers one confirmation and falls back when the default provider is removed", async () => {
    const google = await until(() => accountRow("Google Gemini"), "Google API key is listed");
    assert.equal(currentAccounts().defaultModel.id, "google/fixture");
    assert.equal(google.kind, "api-key");
    assert.equal(accountRow("Claude").kind, "subscription");
    assert.equal(accountRow("Ollama").kind, "local");

    fixtures.responses.push("Cancel");
    fixtures.send(accounts, "account-remove", google.id);
    await until(
      () => fixtures.confirmations.length === 1 && currentAccounts(),
      "cancel returns to Accounts",
    );
    assert.deepEqual(logoutCalls(), []);
    assert.equal(currentAccounts().defaultModel.id, "google/fixture");
    assert.match(fixtures.confirmations[0].message, /Google Gemini/u);
    assert.match(
      fixtures.confirmations[0].message + " " + fixtures.confirmations[0].detail,
      /workers/iu,
    );

    fixtures.responses.push("Remove");
    fixtures.send(accounts, "account-remove", accountRow("Google Gemini").id);
    const after = await until(
      () => currentAccounts()?.defaultModel?.id === "groq/fixture" && currentAccounts(),
      "Groq replaces the unavailable default",
    );
    assert.equal(accountRow("Google Gemini"), undefined);
    assert.match(after.notice, /default/iu);
    assert.match(after.notice, /groq/iu);
    assert.deepEqual(logoutCalls(), [
      { agentId: "main", provider: "google", profileIds: ["google:manual"] },
    ]);
    assert.equal(engineStops, stopsBeforeAccounts);
    assert.equal(fixtures.confirmations.length, 2);
  });

  await t.test("Accounts changes the default and removes config-backed connections while the engine runs", async () => {
    fixtures.send(accounts, "action", "accounts-connect");
    await until(() => accounts.view.kind === "connect", "the existing connect screen opens");
    fixtures.send(accounts, "action", "setup-back");
    await until(() => currentAccounts()?.rows?.length, "cancel returns to Accounts");

    fixtures.send(accounts, "action", "accounts-change-model");
    const picker = await until(
      () => accounts.view.kind === "model" && !accounts.view.busy && accounts.view,
      "default model picker opens from Accounts",
    );
    assert.equal(picker.selected, "groq/fixture");
    assert.ok(picker.models.some(({ id }) => id === "deepseek/fixture"));
    fixtures.send(accounts, "model", "deepseek/fixture");
    await until(
      () => currentAccounts()?.defaultModel?.id === "deepseek/fixture",
      "new default is shown in Accounts",
    );
    assert.equal(readConfig().agents.defaults.model.primary, "deepseek/fixture");

    fixtures.responses.push("Remove");
    fixtures.send(accounts, "account-remove", accountRow("Ollama").id);
    await until(
      () => currentAccounts() && !accountRow("Ollama"),
      "removed local provider is absent",
    );
    assert.equal(readConfig().models.providers.ollama, undefined);
    assert.ok(readConfig().models.providers.lmstudio);

    const mistral = accountRow("Mistral");
    assert.equal(mistral.kind, "api-key");
    fixtures.responses.push("Remove");
    fixtures.send(accounts, "account-remove", mistral.id);
    await until(() => currentAccounts() && !accountRow("Mistral"), "the configured key is absent");
    assert.deepEqual(readConfig().models.providers.mistral, configuredProvider);
    assert.deepEqual(
      calls
        .filter(({ argv }) => argv.join(" ") === "config patch --stdin")
        .map(({ input }) => JSON.parse(input)),
      [
        { models: { providers: { ollama: null } } },
        { models: { providers: { mistral: { apiKey: null } } } },
      ],
    );
    assert.equal(logoutCalls().length, 1);
    assert.equal(currentAccounts().defaultModel.id, "deepseek/fixture");
    assert.equal(engineStops, stopsBeforeAccounts);
  });

  await t.test("Removing a saved default-provider key keeps its environment connection and default", async () => {
    fixtures.send(accounts, "action", "accounts-close");
    envDeepSeekKey = true;
    try {
      accounts = await openAccountsWindow();
      const rows = await until(() => currentAccounts()?.rows, "environment and saved keys load");
      const deepseek = rows.filter(({ name }) => name === "DeepSeek");
      assert.equal(deepseek.length, 2);
      const environment = deepseek.find(({ removable }) => removable === false);
      const saved = deepseek.find(({ removable }) => removable !== false);
      assert.ok(environment);
      assert.ok(saved);

      const confirmationsBefore = fixtures.confirmations.length;
      const logoutsBefore = logoutCalls().length;
      fixtures.send(accounts, "account-remove", environment.id);
      assert.equal(fixtures.confirmations.length, confirmationsBefore);

      fixtures.responses.push("Remove");
      fixtures.send(accounts, "account-remove", saved.id);
      const remaining = await until(() => currentAccounts()?.rows, "saved key removal completes");
      assert.deepEqual(
        remaining.filter(({ name }) => name === "DeepSeek").map(({ removable }) => removable),
        [false],
      );
      assert.deepEqual(logoutCalls().slice(logoutsBefore), [
        { agentId: "main", provider: "deepseek", profileIds: ["deepseek:manual"] },
      ]);
      assert.equal(currentAccounts().defaultModel.id, "deepseek/fixture");
      assert.equal(readConfig().agents.defaults.model.primary, "deepseek/fixture");
      assert.equal(workspace.isDestroyed(), false);
      assert.equal(engineStops, stopsBeforeAccounts);
    } finally {
      envDeepSeekKey = false;
    }
    fixtures.send(accounts, "action", "accounts-close");
    accounts = await openAccountsWindow();
    await until(currentAccounts, "Accounts reloads after the environment key is cleared");
  });

  await t.test("Signing out of everything returns to onboarding when the Gateway loses its auth snapshot", async () => {
    const conversation = path.join(paths.state, "fixture-conversation.json");
    const worker = path.join(paths.workspace, "fixture-worker.md");
    mkdirSync(paths.workspace, { recursive: true });
    writeFileSync(conversation, '{"messages":["a saved conversation"]}');
    writeFileSync(worker, "Researcher instructions");

    const logoutsBefore = logoutCalls().length;
    withdrawAuthAfterNextLogout = true;
    fixtures.responses.push("Sign out of everything");
    fixtures.send(accounts, "action", "accounts-sign-out-all");
    await until(
      () => accounts.view.title === "Connect the AI you already use" || currentAccounts()?.error,
      "signing out of everything completes",
    );
    authSnapshotUnavailable = false;
    assert.equal(accounts.view.title, "Connect the AI you already use", accounts.view.error);
    assert.deepEqual(
      logoutCalls().slice(logoutsBefore).flatMap(({ profileIds }) => profileIds).sort(),
      ["anthropic:manual", "cerebras:manual", "groq:manual"],
    );
    assert.equal(profiles.size, 0);
    assert.equal(readConfig().models?.providers?.lmstudio, undefined);
    assert.equal(engineStops, stopsBeforeAccounts);
    assert.deepEqual(readConfig().agents.entries, {
      main: { model: "deepseek/fixture" },
      researcher: { name: "Researcher" },
    });
    assert.equal(readFileSync(conversation, "utf8"), '{"messages":["a saved conversation"]}');
    assert.equal(readFileSync(worker, "utf8"), "Researcher instructions");
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(dataRoot, "guild-desktop", "local-setup.json"), "utf8")),
      { ownerId: owner.ownerId, complete: false },
    );
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(dataRoot, "guild-desktop", "local-workspace.json"), "utf8")),
      pointer,
    );
    const { message, detail } = fixtures.confirmations.at(-1);
    for (const data of ["workspace", "conversations", "workers"]) {
      assert.match(message + " " + detail, new RegExp(data, "iu"));
    }
  });

  await t.test("Signing out of the last subscription opens the connect step when the Gateway loses its auth snapshot", async () => {
    accountMenu.click();
    assert.equal(accounts.view.kind, "connect");
    fixtures.send(accounts, "action", "connect-chatgpt");
    await until(
      () =>
        accounts.view.rows.find(({ id }) => id === "chatgpt")?.text ===
        "Signed in as member@example.test",
      "the ChatGPT subscription is connected",
    );
    const index = fixtures.windows.length;
    // Its model is picked automatically; no "choose a model" step.
    fixtures.send(accounts, "action", "connect-start");
    const reopened = await until(() => fixtures.windows[index], "the workspace reopens after setup");
    reopened.destroy();

    accounts = await openAccountsWindow();
    const chatgpt = await until(() => accountRow("ChatGPT / Codex"), "the subscription is listed");
    assert.equal(chatgpt.label, "member@example.test");
    const earlierCalls = calls.length;
    withdrawAuthAfterNextLogout = true;
    fixtures.responses.push("Sign out");
    fixtures.send(accounts, "account-remove", chatgpt.id);
    await until(
      () =>
        currentAccounts()?.error ||
        (accounts.view.kind === "connect" &&
          calls.slice(earlierCalls).some(({ argv }) => argv.includes("models.authStatus"))),
      "signing out of the last subscription completes",
    );
    assert.equal(accounts.view.kind, "connect", accounts.view.error);
    assert.equal(accounts.view.start.enabled, false);
    assert.equal(accounts.view.rows.find(({ id }) => id === "chatgpt").state, "idle");
    assert.equal(profiles.size, 0);
  });
});
