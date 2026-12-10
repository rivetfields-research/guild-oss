import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  powerSaveBlocker,
  session,
  shell,
  systemPreferences,
} from "electron";
import { readUpdateSettings, updateCheckReply } from "./app-updates.mjs";
import {
  CLAUDE_CODE_PAGE,
  claudeCodeEnv,
  findApproveURL,
  findClaudeCode,
  checkApprovalCode,
  findSetupToken,
  plainOutput,
  setupTokenCommand,
} from "./claude-code.mjs";
import {
  bundledDriver,
  computerEndpoint,
  createCuaDriverHost,
  cuaPaths,
} from "./computer-control.mjs";
import {
  cancelledRow,
  checkAzureDeployment,
  checkSecret,
  commands,
  CLAUDE_NEEDS_PLAN,
  configureConnectedProvider,
  connectedFromStatus,
  connectRows,
  detectLocalProvider,
  findDeviceCode,
  findSignInURL,
  keyProviders,
  localRows,
  modelChoices,
  pickDefaultModel,
  parseEngineJSON,
  signedInAccount,
  SUBSCRIPTIONS,
} from "./device-connect.mjs";
import {
  deviceEngineState,
  installEngine,
  isManagedPointer,
  managedPaths,
  managedPointer,
  readBundledEngine,
  readEngineConfig,
  refreshEngineSetup,
  runEngineCommand,
  stopEngine,
  updateEngineConfig,
  useManagedPointer,
  withRuntimeDefaults,
} from "./engine-setup.mjs";
import { externalLink } from "./external-link.mjs";
import {
  checkClientFile,
  checkEmail,
  CLIENT_FILE_MAX_BYTES,
  findGog,
  gogCommands,
  gogError,
  googleView,
  INSTALL_COMMAND,
  parseGogAccounts,
  parseGogClients,
  runGog,
  signInStage,
  signInURL,
  startGogSignIn,
  stepURL,
} from "./google-connect.mjs";
import {
  createSpeechDownloads,
  downloadSpeechModel,
  speechStatus,
} from "./local-speech.mjs";
import { guildMenuItems, helpMenuItems } from "./guild-menu.mjs";
import {
  claimLocalWorkspace,
  ensureLocalGateway,
  isLocalWorkspaceURL,
  readLocalGateway,
  readLocalWorkspace,
} from "./local-workspace.mjs";
import { defaultProviderWasRemoved, parseAccountRows } from "./model-accounts.mjs";
import {
  createScheduleKeeper,
  loginItemSettings,
  readLoginChoice,
  scheduleListCommand,
  shouldAutoEnableLogin,
  writeLoginChoice,
} from "./schedules.mjs";
import { canInstallUpdates, platformFeatures } from "./platform.mjs";
import { readLocalSetup, setLocalSetupComplete } from "./setup-choice.mjs";

// The Mac-only parts (computer control, the engine Guild starts itself, the Mac voice,
// updates) are off elsewhere. See platform.mjs.
const features = platformFeatures();

// Menus say "Guild", while the app keeps the data folder it has always used.
app.setName("Guild");
// GUILD_DESKTOP_DATA_ROOT stands in for ~/Library/Application Support, so a test run can behave
// like a fresh Mac without touching the real data folders. macOS ignores HOME for this.
const dataRoot = process.env.GUILD_DESKTOP_DATA_ROOT;
if (dataRoot && path.isAbsolute(dataRoot)) app.setPath("appData", dataRoot);
app.setPath("userData", path.join(app.getPath("appData"), "guild-desktop"));

const workspaceWebPreferences = {
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  // Electron's occlusion state can park chat updates across renderer reloads.
  backgroundThrottling: false,
  preload: path.join(import.meta.dirname, "workspace-preload.cjs"),
};
let welcome;
let workspace;
let currentView = "checking";
let viewPayload;
let setupPending;
let localSetup;
let openingWorkspace;
let updateReady;
let accounts;

const localPartition = () => session.fromPartition("persist:guild-local");
const pointerFile = () => path.join(app.getPath("userData"), "local-workspace.json");
const devicePaths = () => managedPaths(app.getPath("appData"));
const bundledEngine = () =>
  features.deviceEngine
    ? readBundledEngine(
        app.isPackaged ? process.resourcesPath : path.join(import.meta.dirname, "build-engine"),
      )
    : undefined;
const deviceComputerEndpoint = () =>
  app.isPackaged && features.computerControl
    ? computerEndpoint({ resourcesPath: process.resourcesPath, guildRoot: devicePaths().root })
    : undefined;

// Desktop diagnostics: which step ran and how it ended. Only step names, HTTP statuses,
// short server error codes, URL paths and counts are recorded. Never a cookie, token,
// sign-in code, query string, fragment or any message text.
let lastStage = "not started";
function stage(name, detail = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(detail)) {
    if (typeof value === "number" || typeof value === "boolean") safe[key] = value;
    else if (typeof value === "string")
      safe[key] = value.replaceAll(/[^A-Za-z0-9_ .:/-]/g, "").slice(0, 120);
  }
  lastStage = safe.status === undefined ? name : name + " (" + safe.status + ")";
  try {
    const directory = app.getPath("userData");
    mkdirSync(directory, { recursive: true });
    appendFileSync(
      path.join(directory, "sign-in-stages.log"),
      JSON.stringify({ at: new Date().toISOString(), stage: name, ...safe }) + "\n",
      { mode: 0o600 },
    );
  } catch {
    // Diagnostics must never change what sign-in does.
  }
}
const pathOnly = (raw) => {
  try {
    const url = new URL(raw);
    return url.protocol + "//" + url.host + url.pathname;
  } catch {
    return "unreadable";
  }
};

const retry = { label: "Try again", action: "retry" };
const views = {
  checking: { title: "Opening Guild", text: "One moment.", busy: true },
  ready: {
    title: "Connect the AI you already use",
    text: "Bring a subscription, an API key, or a model running on this Mac.",
    primary: { label: "Get started", action: "start-setup" },
  },
  connect: { kind: "connect" },
  localStarting: {
    title: "Starting your workspace",
    text: "Your Guild workspace on this Mac is starting up.",
    busy: true,
  },
  deviceFailed: {
    title: "Guild couldn’t set up on this Mac",
    text: "Try again. If you’re running from source, build the bundled engine first.",
    primary: { label: "Try again", action: "device-retry" },
    secondary: { label: "Back", action: "setup-back" },
  },
  connecting: { title: "Connecting", text: "One moment.", busy: true },
  computer: { kind: "computer" },
  failed: {
    title: "Guild couldn’t open your workspace",
    text: "Check that your workspace on this Mac is available and try again.",
    primary: retry,
  },
};

function setView(name, payload) {
  currentView = name;
  viewPayload = payload ?? views[name];
  stage("welcome view", { view: name });
  if (welcome && !welcome.isDestroyed())
    welcome.webContents.send("guild-welcome:view", viewPayload);
}

function showWelcome(name, payload) {
  currentView = name;
  viewPayload = payload ?? views[name];
  if (welcome && !welcome.isDestroyed()) {
    setView(name, payload);
    welcome.show();
    return;
  }
  const win = new BrowserWindow({
    width: 1280,
    height: 830,
    minWidth: 720,
    minHeight: 520,
    title: "Guild",
    backgroundColor: "#ffffff",
    show: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, "welcome-preload.cjs"),
      partition: "guild-welcome",
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  welcome = win;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.once("ready-to-show", () => win.show());
  win.on("close", (event) => {
    if (welcome === win && accounts?.busy) event.preventDefault();
  });
  win.on("closed", () => {
    if (welcome === win) welcome = undefined;
    accounts?.google?.abort?.abort();
    accounts = undefined;
    if (setupPending && !setupPending.finishing) setupPending = undefined;
    abortSignIns();
  });
  void win.loadFile(path.join(import.meta.dirname, "welcome", "index.html"));
}

function closeWelcome() {
  const win = welcome;
  welcome = undefined;
  if (win && !win.isDestroyed()) win.destroy();
}

// ---- Workspace windows ----

function workspaceBounds() {
  const from =
    welcome && !welcome.isDestroyed() ? welcome.getBounds() : { width: 1280, height: 830 };
  return { ...from, minWidth: 720, minHeight: 520 };
}

function watchWindow(win, partition) {
  win.webContents.on("did-navigate", (_event, target, status) =>
    stage("window navigated", { path: pathOnly(target), status }),
  );
  win.webContents.on("did-fail-load", (_event, code, reason, target, mainFrame) =>
    stage("window load failed", { status: code, reason, path: pathOnly(target), mainFrame }),
  );
  win.webContents.on("did-finish-load", () => stage("window finished loading"));
  win.webContents.on("render-process-gone", (_event, gone) =>
    stage("window process gone", { reason: gone?.reason }),
  );
  partition.webRequest.onErrorOccurred((failed) =>
    stage("window request failed", {
      kind: failed.resourceType,
      path: pathOnly(failed.url),
      reason: failed.error,
    }),
  );
  win.once("ready-to-show", () => {
    win.show();
    closeWelcome();
  });
  win.on("closed", () => {
    if (workspace === win) workspace = undefined;
  });
}

const tokenScreenCheck = `(() => {
  const seen = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (element.tagName === "INPUT" && /token or type the password/i.test(element.placeholder || "")) return true;
      if (element.shadowRoot && seen(element.shadowRoot)) return true;
    }
    return false;
  };
  return seen(document);
})()`;

const localPermissions = new Set([
  "media",
  "clipboard-read",
  "clipboard-sanitized-write",
  "notifications",
  "fullscreen",
]);

function openLocalWorkspace({ origin: localOrigin, configPath }) {
  const partition = localPartition();
  // The page is the owner's own workspace on this Mac. It still gets no Node access; the only
  // bridge is the app-update one.
  const win = new BrowserWindow({
    ...workspaceBounds(),
    title: "Guild",
    show: false,
    webPreferences: { ...workspaceWebPreferences, session: partition },
  });
  const fromWorkspace = (raw) => isLocalWorkspaceURL(raw, localOrigin);
  partition.setPermissionRequestHandler((contents, permission, callback) =>
    callback(fromWorkspace(contents?.getURL()) && localPermissions.has(permission)),
  );
  partition.setPermissionCheckHandler(
    (_contents, permission, requestingOrigin) =>
      fromWorkspace(requestingOrigin) && localPermissions.has(permission),
  );
  // Links in a conversation open in the person's own browser, never inside Guild.
  const outside = (raw) => {
    const link = externalLink(raw);
    if (link) void shell.openExternal(link);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!fromWorkspace(url)) outside(url);
    return { action: "deny" };
  });
  for (const event of ["will-navigate", "will-redirect"]) {
    win.webContents.on(event, (navigation, legacyTarget) => {
      const target = navigation.url ?? legacyTarget;
      if (!fromWorkspace(target)) {
        navigation.preventDefault();
        stage("navigation blocked", { event, path: pathOnly(target) });
        if (event === "will-navigate") outside(target);
      }
    });
  }
  stage("local window created", { path: localOrigin });
  watchWindow(win, partition);
  partition.webRequest.onCompleted((done) => {
    if (
      done.resourceType === "mainFrame" ||
      done.resourceType === "webSocket" ||
      done.statusCode >= 400
    )
      stage("window request", {
        kind: done.resourceType,
        path: pathOnly(done.url),
        status: done.statusCode,
      });
  });

  // The owner's token is read from their own config file at this moment and handed to the page
  // in the address fragment, which never leaves this Mac. The profile then keeps its own
  // device sign-in, so reloads need nothing more.
  const token = readLocalGateway(configPath)?.token;
  const open = (route = "/chat") =>
    void win
      .loadURL(localOrigin + route + (token ? "#token=" + encodeURIComponent(token) : ""))
      .catch(showFailure);
  win.openModelSettings = () => open("/settings/model-providers?connect=1");
  // Opens the Chief's chat with a setup it does for the owner (see the UI's custodian route).
  win.openChiefSetup = (intent) => open("/custodian?intent=" + encodeURIComponent(intent));
  // The Gateway keeps one quietly approved device per kind. Another browser profile signing in
  // (or a Gateway restart) can leave this window on the Gateway's own token screen. The owner
  // should never see that here: when it shows, hand the token over again.
  let lastRefresh = Date.now();
  const watch = setInterval(async () => {
    if (win.isDestroyed()) return;
    if (!fromWorkspace(win.webContents.getURL()) || win.webContents.isLoading()) return;
    const asking = await win.webContents.executeJavaScript(tokenScreenCheck).catch(() => false);
    if (asking === true && Date.now() - lastRefresh > 15_000) {
      lastRefresh = Date.now();
      stage("local sign-in refreshed");
      open();
    }
  }, 4_000);
  win.on("closed", () => clearInterval(watch));
  workspace = win;
  win.reloadWorkspace = () => win.webContents.reload();
  open();
}

const JSON_OUTPUT = { stdoutLimit: 4 * 1024 * 1024, timeoutMs: 45_000 };
let device = {};

function showFailure(error) {
  stage("workspace opening failed", { after: lastStage, code: error?.code });
  if (workspace && !workspace.isDestroyed()) workspace.destroy();
  showWelcome("failed");
}

async function resume() {
  if (openingWorkspace) return openingWorkspace;
  try {
    localSetup ??= readLocalSetup(app.getPath("userData"));
    const pointer = readLocalWorkspace(pointerFile());
    const paths = devicePaths();
    const managed = isManagedPointer(pointer, paths);
    if (pointer && (localSetup.complete || !managed)) {
      showWelcome("localStarting");
      return openWorkspace(pointer);
    }
    showWelcome("ready");
    // An upgraded installation may have left a cloud-configured process running.
    // Apply the local config and retire that process while the welcome screen is open.
    if (
      managed &&
      refreshEngineSetup(paths, {
        computerEndpoint: deviceComputerEndpoint(),
        macVoice: features.macVoice,
      })
    ) {
      deviceRetirement = stopEngine(paths).catch((error) => {
        stage("previous desktop engine did not stop", { code: error?.code });
        throw error;
      });
      await deviceRetirement;
    }
  } catch (error) {
    deviceRetirement = undefined;
    showFailure(error);
  }
}

function openWorkspace(pointer, { started = false } = {}) {
  if (openingWorkspace) return openingWorkspace;
  openingWorkspace = (async () => {
    const paths = devicePaths();
    if (!started && isManagedPointer(pointer, paths)) {
      await installDeviceEngine();
      await prepareComputerControl(pointer);
    }
    const gateway = readLocalGateway(pointer.configPath);
    if (
      !gateway ||
      (!started && !(await ensureLocalGateway(pointer, gateway.origin, { waitMs: 180_000 })))
    ) {
      throw new Error("The workspace on this Mac is not running");
    }
    claimLocalWorkspace(pointer, localSetup.ownerId);
    openLocalWorkspace({ origin: gateway.origin, configPath: pointer.configPath });
    if (isManagedPointer(pointer, paths)) keepSchedulesOnTime();
  })()
    .catch(showFailure)
    .finally(() => {
      openingWorkspace = undefined;
    });
  return openingWorkspace;
}

function beginConnect({ later = false, row, fromAccounts = false, prepare = true, notice } = {}) {
  if (setupPending) return void welcome?.show();
  abortSignIns();
  const pending = { later, fromAccounts, deferPreparation: !prepare };
  setupPending = pending;
  device = {
    subscriptions: [],
    providers: new Set(),
    aborts: {},
    rows: {},
    connections: {},
    keys: keyProviders(),
    notice,
  };
  showWelcome("connect", connectView());
  if (!prepare && !managedPointer(devicePaths())) return;
  void (prepare ? prepareDevice() : Promise.resolve(true)).then(async (ready) => {
    if (!ready || setupPending !== pending) return;
    await refreshConnected(pending);
    if (
      row &&
      setupPending === pending &&
      currentView === "connect" &&
      !device.subscriptions.includes(row)
    ) {
      deviceAction("connect-" + row);
    }
  });
}

function abortSignIns() {
  for (const abort of Object.values(device.aborts ?? {})) abort.abort();
  device.aborts = {};
}

/** Copies or updates the packaged engine, keeping its data and any existing custom pointer. */
async function installDeviceEngine() {
  const paths = devicePaths();
  const bundle = bundledEngine();
  const pointer = managedPointer(paths);
  const state = deviceEngineState({ pointer, paths, bundle });
  stage("device engine", { state });
  if (state === "none" || state === "own") return undefined;
  if (state === "install" || state === "upgrade") {
    if (state === "upgrade") await stopEngine(paths);
    await installEngine(bundle, paths, {
      pointerFile: pointerFile(),
      computerEndpoint: deviceComputerEndpoint(),
      macVoice: features.macVoice,
    });
    if (state === "upgrade") {
      const partition = localPartition();
      await partition
        .clearStorageData({ storages: ["serviceworkers", "cachestorage"] })
        .catch(() => {});
      await partition.clearCache().catch(() => {});
    }
  }
  return managedPointer(paths);
}

let devicePreparation;
let deviceRetirement;
function prepareDevice() {
  if (devicePreparation) return devicePreparation;
  devicePreparation = (async () => {
    await deviceRetirement;
    await engineStoppedQueue;
    const pointer = await installDeviceEngine();
    if (!pointer) return false;
    await prepareComputerControl(pointer);
    const gateway = readLocalGateway(pointer.configPath);
    return Boolean(
      gateway && (await ensureLocalGateway(pointer, gateway.origin, { waitMs: 180_000 })),
    );
  })()
    .catch((error) => {
      stage("device setup failed", { code: error?.code });
      return false;
    })
    .finally(() => {
      devicePreparation = undefined;
    });
  return devicePreparation;
}

function connectView() {
  const later = setupPending?.later;
  return {
    kind: "connect",
    title: later ? "Connect another model" : "Connect a model",
    lead: device.notice ?? "Choose a subscription, an API key, or a model running on this Mac.",
    back: later ? "Cancel" : "Back",
    links: [{ label: "Paste an API key", action: "choose-key" }],
    rows: connectRows({
      claudeCode: Boolean(findClaudeCode(app.getPath("home"))),
      subscriptions: device.subscriptions,
      rows: device.rows,
    }),
    localRows: localRows(device.rows),
    start: {
      label: later ? "Done" : "Choose a model",
      enabled: later || device.providers.size > 0,
    },
  };
}

function backToRows() {
  if (setupPending) setView("connect", connectView());
}

function setRow(id, state) {
  device.rows[id] = state;
  if (currentView === "connect") backToRows();
}

async function refreshConnected(pending) {
  const paths = devicePaths();
  const [status, capabilities] = await Promise.allSettled([
    runEngineCommand(paths, commands.status(), JSON_OUTPUT),
    runEngineCommand(paths, commands.capabilities(), JSON_OUTPUT),
  ]);
  if (pending !== setupPending) return;
  if (status.value?.code === 0) {
    const found = connectedFromStatus(status.value.stdout);
    for (const provider of found.providers) device.providers.add(provider);
    for (const row of found.subscriptions) markConnected(row, SUBSCRIPTIONS[row].provider);
    device.defaultModel = found.defaultModel;
  }
  if (capabilities.value?.code === 0) {
    const result = parseEngineJSON(capabilities.value.stdout);
    if (Array.isArray(result?.providerCapabilities))
      device.keys = keyProviders(result.providerCapabilities);
  }
  if (currentView === "connect") backToRows();
  if (currentView === "secret") setView("secret", { ...viewPayload, providers: device.keys });
}

function markConnected(row, provider) {
  if (row && !device.subscriptions.includes(row)) device.subscriptions.push(row);
  device.providers.add(provider);
}

/** Run the engine's offline auth/config writers one at a time, then restore the loopback Gateway. */
let engineStoppedQueue = Promise.resolve();
function withEngineStopped(work, signal) {
  const run = engineStoppedQueue.then(async () => {
    signal?.throwIfAborted();
    const paths = devicePaths();
    await stopEngine(paths);
    try {
      signal?.throwIfAborted();
      return await work(paths);
    } finally {
      const pointer = managedPointer(paths);
      const gateway = pointer && readLocalGateway(pointer.configPath);
      if (gateway) await ensureLocalGateway(pointer, gateway.origin, { waitMs: 120_000 });
    }
  });
  engineStoppedQueue = run.catch(() => {});
  return run;
}

async function runAccountCommand(paths, argv, options) {
  const result = await runEngineCommand(paths, argv, { ...JSON_OUTPUT, ...options });
  if (result.code !== 0) throw new Error("Account or model command failed");
  return result.stdout;
}

async function readAccounts(paths) {
  // Unscoped status reports the shared default that `models set` edits.
  const [auth, modelStatus] = await Promise.all([
    runAccountCommand(paths, commands.capabilities()),
    runAccountCommand(paths, commands.status({ shared: true })).then(parseEngineJSON),
  ]);
  if (!modelStatus) throw new Error("Model status could not be read");
  const config = readEngineConfig(paths);
  const rows = parseAccountRows(auth, modelStatus, config).map((row) => ({ ...row, id: randomUUID() }));
  const connections = {};
  for (const { provider, configProvider = provider } of rows) {
    const connection = config.models?.providers?.[configProvider];
    if (Array.isArray(connection?.models)) connections[provider] = connection;
  }
  const model = modelStatus.resolvedDefault ?? modelStatus.defaultModel;
  const defaultModel =
    rows.length && typeof model === "string" ? { id: model, label: model } : undefined;
  return { rows, connections, defaultModel };
}

function accountsView(state) {
  return {
    kind: "accounts",
    rows: state.snapshot?.rows.map(({ id, name, kind, label, removable }) => ({
      id,
      name,
      kind,
      label,
      removable,
    })),
    defaultModel: state.snapshot?.defaultModel,
    google: googleView(state.google),
    notice: state.notice,
    error: state.error,
    busy: state.busy,
    loading: state.loading,
  };
}

async function refreshAccounts(state) {
  void refreshGoogle(state);
  state.loading = true;
  state.notice = state.error = undefined;
  showWelcome("accounts", accountsView(state));
  try {
    state.snapshot = await readAccounts(devicePaths());
  } catch {
    state.error = "Guild couldn’t load your accounts. Close this window and try again.";
  } finally {
    state.loading = false;
    if (accounts === state) setView("accounts", accountsView(state));
  }
}

function openAccounts() {
  if (openingWorkspace || setupPending || accounts) return void welcome?.show();
  const pointer = readLocalWorkspace(pointerFile());
  const managed = isManagedPointer(pointer, devicePaths());
  if (pointer && !managed) return connectAnother();
  if (!localSetup?.complete || !managed) {
    if (currentView === "ready") return beginConnect({ prepare: false });
    return void welcome?.show();
  }
  accounts = {};
  void refreshAccounts(accounts);
}

function sameAccount(left, right) {
  return (
    left.provider === right.provider &&
    left.profileId === right.profileId &&
    left.source === right.source
  );
}

async function removeAccounts(paths, account) {
  const before = await readAccounts(paths);
  const targets = before.rows.filter(
    (row) => row.removable !== false && (!account || sameAccount(row, account)),
  );
  const confirmed = new Set();
  for (const row of targets) {
    const { provider, profileId } = row;
    if (!profileId) continue;
    const receipt = await runAccountCommand(paths, commands.logout(provider, profileId)).then(
      parseEngineJSON,
      () => undefined,
    );
    if (
      receipt?.provider === provider &&
      Array.isArray(receipt.removedProfiles) &&
      receipt.removedProfiles.includes(profileId)
    ) {
      confirmed.add(row);
    }
  }
  const providerPatch = Object.fromEntries(
    targets.flatMap(({ configProvider, kind }) =>
      configProvider ? [[configProvider, kind === "local" ? null : { apiKey: null }]] : [],
    ),
  );
  if (Object.keys(providerPatch).length) {
    try {
      // Config CLI routes the patch through the running Gateway's config writer.
      await runAccountCommand(paths, commands.configPatch(), {
        input: JSON.stringify({ models: { providers: providerPatch } }),
      });
      for (const row of targets) if (row.configProvider) confirmed.add(row);
    } catch (error) {
      stage("account config removal failed", { code: error?.code });
    }
  }
  let snapshot;
  try {
    snapshot = await readAccounts(paths);
  } catch (error) {
    if (!confirmed.size) throw error;
    // Logout can commit even when the Gateway can no longer publish auth status.
    const rows = before.rows.filter((row) => !confirmed.has(row));
    const connections = Object.fromEntries(
      Object.entries(before.connections).filter(([provider]) =>
        rows.some((row) => row.provider === provider),
      ),
    );
    return {
      snapshot: { rows, connections, defaultModel: rows.length ? before.defaultModel : undefined },
      error: rows.length
        ? "Guild couldn’t refresh the remaining connections. Close this window and try again."
        : undefined,
    };
  }
  const remaining = snapshot.rows;
  const removed = account ? [account] : targets;
  const error = removed.some((target) => remaining.some((row) => sameAccount(row, target)))
    ? account
      ? "Guild couldn’t remove this connection. Try again."
      : "Some accounts are still connected. Try signing out again."
    : undefined;
  if (!remaining.length || !defaultProviderWasRemoved(snapshot.defaultModel?.id, removed, remaining)) {
    return { snapshot, error };
  }
  try {
    const catalog = parseEngineJSON(await runAccountCommand(paths, commands.catalog()));
    const providers = remaining.map(({ provider }) => provider);
    // Same affordable automatic pick as setup; never an Opus-class model (#76).
    const next = pickDefaultModel(modelChoices(catalog, providers, snapshot.connections));
    if (!next) throw new Error("No connected model available");
    await runAccountCommand(paths, commands.model(next.id));
    snapshot.defaultModel = { id: next.id, label: next.label };
    return { snapshot, error, notice: `Guild switched your default model to ${next.label}.` };
  } catch {
    return { snapshot, error: error ?? "Guild couldn’t switch the default model. Choose a model again." };
  }
}

async function confirmAccountRemoval(account) {
  const state = accounts;
  const win = welcome;
  if (state.busy || state.loading || !state.snapshot || account?.removable === false) return;
  const subscription = account?.kind === "subscription";
  const button = account ? (subscription ? "Sign out" : "Remove") : "Sign out of everything";
  const message = !account
    ? "Sign out of everything?"
    : subscription
      ? `Sign out of ${account.name}?`
      : `Remove ${account.name}?`;
  state.busy = true;
  state.notice = state.error = undefined;
  setView("accounts", accountsView(state));
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      message,
      detail: account
        ? "Workers using this connection may need a new connection to continue."
        : "Workers using saved connections may need a new connection to continue. Your workspace, conversations, and workers will stay on this Mac.",
      buttons: ["Cancel", button],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1 || accounts !== state || currentView !== "accounts") return;
    Object.assign(state, await removeAccounts(devicePaths(), account));
    if (!state.snapshot.rows.length) {
      localSetup = setLocalSetupComplete(app.getPath("userData"), localSetup, false);
      accounts = undefined;
      if (workspace && !workspace.isDestroyed()) workspace.destroy();
      if (account) beginConnect({ prepare: false, notice: "Connect a model to use Guild again." });
      else showWelcome("ready");
    }
  } catch {
    state.error = "Guild couldn’t finish signing out. Close this window and try again.";
  } finally {
    state.busy = false;
    if (accounts === state) setView("accounts", accountsView(state));
  }
}

function backToAccounts({ refresh = false } = {}) {
  setupPending = undefined;
  if (!accounts) return;
  if (refresh) void refreshAccounts(accounts);
  else setView("accounts", accountsView(accounts));
}

function accountsAction(action) {
  if (!accounts) return;
  if (action === "accounts-close" && !accounts.busy) {
    closeWelcome();
    return void workspace?.show();
  }
  if (action.startsWith("google-")) return googleAction(action);
  if (accounts.busy || accounts.loading) return;
  if (action === "accounts-connect") return beginConnect({ later: true, fromAccounts: true });
  if (action === "accounts-sign-out-all") return void confirmAccountRemoval();
  if (action === "accounts-change-model" && accounts.snapshot?.rows.length) {
    setupPending = { later: true, fromAccounts: true, changeModel: true };
    device = {
      providers: new Set(accounts.snapshot.rows.map(({ provider }) => provider)),
      connections: accounts.snapshot.connections,
      defaultModel: accounts.snapshot.defaultModel?.id,
    };
    void showModels();
  }
}

// ---- Google (Gmail, Calendar, Drive) through gog; see google-connect.mjs ----

function showGoogle(state) {
  if (accounts === state && currentView === "accounts") setView("accounts", accountsView(state));
}

/** Reads gog's saved accounts and OAuth client. Read-only: never signs in or changes gog. */
async function refreshGoogle(state) {
  const google = (state.google ??= {});
  if (google.working || google.checking) return;
  const gog = findGog();
  google.installed = Boolean(gog);
  if (!gog) {
    google.accounts = [];
    google.clientReady = false;
    return showGoogle(state);
  }
  google.checking = true;
  showGoogle(state);
  const [listed, clients] = await Promise.all([
    runGog(gog, gogCommands.accounts()),
    runGog(gog, gogCommands.clients()),
  ]);
  try {
    google.accounts = parseGogAccounts(listed.stdout);
  } catch {
    google.accounts = [];
    google.error = "Guild couldn’t read gog’s Google accounts. Click Check again.";
  }
  try {
    google.clientReady = parseGogClients(clients.stdout);
  } catch {
    google.clientReady = false;
  }
  stage("google status", { code: listed.code, accounts: google.accounts.length });
  google.checking = false;
  showGoogle(state);
}

function googleAction(action) {
  const state = accounts;
  const google = state?.google;
  if (!google || state.busy) return;
  const url = stepURL(action);
  if (url) return void shell.openExternal(url).catch(() => {});
  if (action === "google-copy-install") {
    clipboard.writeText(INSTALL_COMMAND);
    google.error = undefined;
    google.notice = "Copied. Paste it in Terminal, press Return, then click Check again.";
    return showGoogle(state);
  }
  if (action === "google-reopen" && google.url) {
    return void shell.openExternal(google.url).catch(() => {});
  }
  if (action === "google-cancel") return void google.abort?.abort();
  if (google.working) return;
  if (action === "google-chief") {
    // The Chief does the Google Cloud steps in its own browser; the owner signs in and sends.
    if (!workspace?.openChiefSetup) return;
    workspace.openChiefSetup("connect-google");
    closeWelcome();
    return void workspace.show();
  }
  if (action === "google-check") {
    google.notice = google.error = undefined;
    return void refreshGoogle(state);
  }
  if (action === "google-choose-file") return void chooseGoogleClient(state);
}

/** "Choose the downloaded file…": checks it is a Desktop app client, then gives it to gog. */
async function chooseGoogleClient(state) {
  const google = state.google;
  const gog = findGog();
  if (!gog || google.working) return;
  google.working = "client";
  google.notice = google.error = undefined;
  showGoogle(state);
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(welcome, {
      title: "Choose the downloaded OAuth client",
      buttonLabel: "Use This File",
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    const file = filePaths?.[0];
    if (canceled || typeof file !== "string") return;
    if (path.extname(file).toLowerCase() !== ".json") {
      google.error = "Choose the .json file you downloaded from Google Cloud.";
      return;
    }
    if (statSync(file).size > CLIENT_FILE_MAX_BYTES) {
      google.error = "That file is too large to be a Google OAuth client.";
      return;
    }
    const checked = checkClientFile(readFileSync(file, "utf8"));
    if (checked.error) {
      google.error = checked.error;
      return;
    }
    // The checked text goes to gog on stdin, so gog saves exactly what Guild checked.
    const result = await runGog(gog, gogCommands.saveClient(), { input: checked.text });
    stage("google client saved", { code: result.code });
    if (result.code !== 0) {
      google.error = gogError(result.stderr + "\n" + result.stdout, { kind: "client" });
      return;
    }
    google.clientReady = true;
    google.notice = "OAuth client saved. Now type your Gmail address and sign in.";
  } catch {
    google.error = "Guild couldn’t read that file. Choose it again.";
  } finally {
    google.working = undefined;
    showGoogle(state);
  }
}

const googleStageNotices = {
  starting: "Starting sign-in…",
  browser:
    "Approve Guild in your browser. If Google says it hasn’t verified this app, click Continue: the app is your own project.",
  finishing: "Approved. Finishing…",
};

/** "Sign in with Google": gog opens the browser itself and saves the token in the Keychain. */
async function signInGoogle(state, email) {
  const google = state.google;
  const gog = findGog();
  if (!gog || google.working || !google.clientReady) return;
  const abort = new AbortController();
  google.abort = abort;
  google.working = "sign-in";
  google.error = undefined;
  google.notice = googleStageNotices.starting;
  showGoogle(state);
  let result;
  try {
    result = await startGogSignIn(gog, email, {
      signal: abort.signal,
      onOutput(output) {
        if (abort.signal.aborted) return;
        google.url ??= signInURL(output);
        const notice = googleStageNotices[signInStage(output)];
        if (notice && notice !== google.notice) {
          google.notice = notice;
          showGoogle(state);
        }
      },
    });
  } catch (error) {
    stage("google sign-in failed", { code: error?.code });
  }
  google.abort = google.url = google.working = undefined;
  stage("google sign-in finished", { code: result?.code ?? -1, cancelled: Boolean(result?.cancelled) });
  if (result?.cancelled) {
    google.notice = "Sign-in cancelled.";
  } else if (result?.code === 0) {
    google.notice = `Connected ${email}. Ask your Chief of Staff to summarise your inbox.`;
    app.focus({ steal: true });
  } else {
    google.notice = undefined;
    google.error = result ? gogError(result.output) : "Guild couldn’t start gog. Click Check again.";
  }
  await refreshGoogle(state);
}

async function browserSignIn(row, { run }) {
  const pending = setupPending;
  const abort = new AbortController();
  device.aborts[row]?.abort();
  device.aborts[row] = abort;
  const stale = () => abort.signal.aborted || pending !== setupPending;
  setRow(row, { state: "waiting", text: "Getting sign-in ready…" });
  if (!(await prepareDevice())) {
    if (!stale()) {
      delete device.aborts[row];
      device.rows[row] = {};
      setView("deviceFailed");
    }
    return { stale: true };
  }
  if (stale()) return { stale: true };
  let opened = false;
  const onURL = (url) => {
    if (opened || stale()) return;
    opened = true;
    setRow(row, { ...device.rows[row], state: "waiting", url });
  };
  let result;
  try {
    result = await run({ signal: abort.signal, onURL });
  } catch (error) {
    stage("provider sign-in failed", { row, code: error?.code });
  }
  if (stale()) return { stale: true };
  delete device.aborts[row];
  stage("provider sign-in finished", { row, code: result?.code ?? -1, opened });
  return { result };
}

async function connectSubscription(row) {
  const pending = setupPending;
  const { stale, result } = await browserSignIn(row, {
    run: ({ signal, onURL }) =>
      withEngineStopped(
        (paths) =>
          runEngineCommand(paths, commands.login(row), {
            signal,
            terminal: true,
            timeoutMs: 15 * 60_000,
            onLine(line) {
              if (signal.aborted || pending !== setupPending) return;
              const url = findSignInURL(row, line);
              if (url) onURL(url);
              if (row === "copilot") {
                const code = findDeviceCode(line);
                if (code)
                  setRow(row, {
                    ...device.rows[row],
                    state: "waiting",
                    url: device.rows[row]?.url ?? "https://github.com/login/device",
                    text: "Enter this code on GitHub.",
                    code,
                  });
              }
            },
          }),
        signal,
      ),
  });
  if (stale) return;
  await refreshConnected(pending);
  if (pending !== setupPending) return;
  if (result?.code !== 0 || !device.subscriptions.includes(row)) {
    return setRow(row, { error: "Sign-in didn’t finish. Try again." });
  }
  app.focus({ steal: true });
  device.changed = true;
  setRow(row, { account: signedInAccount(result.output) });
}

/**
 * Runs Claude Code's `claude setup-token` (see claude-code.mjs). Its output holds the token:
 * never logged. While it runs, `device.claudeCode` types a code from the browser into it.
 */
function runClaudeSetupToken(claude, { signal, onURL }) {
  const flow = device;
  return new Promise((resolve, reject) => {
    const { file, args } = setupTokenCommand(claude);
    // Its own process group, so stopping it also stops script(1) and Claude Code.
    const child = spawn(file, args, {
      env: claudeCodeEnv(claude),
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    let refused = false;
    const stop = () => {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
    };
    const timer = setTimeout(stop, 15 * 60_000);
    signal.addEventListener("abort", stop, { once: true });
    flow.claudeCode = (code) => child.stdin.write(code + "\r");
    const take = (chunk) => {
      output = (output + chunk.toString("utf8")).slice(-64 * 1024);
      const url = findApproveURL(output);
      if (url) onURL(url);
      // Done once the token is out; Claude Code may still wait for a key press.
      if (findSetupToken(output)) setTimeout(stop, 500);
      // A code from the browser that Claude Code refused: it would wait for Enter to retry.
      else if (/OAuth\s*error/i.test(plainOutput(output))) {
        refused = true;
        stop();
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      clearTimeout(timer);
      flow.claudeCode = undefined;
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      flow.claudeCode = undefined;
      child.stdin.destroy();
      resolve({
        code,
        token: findSetupToken(output),
        asked: Boolean(findApproveURL(output)),
        refused,
      });
    });
  });
}

/**
 * Claude: Claude Code makes a long-lived token for the person's plan once they approve it in
 * the browser; Guild hands it to the engine with the engine stopped.
 */
async function connectClaude() {
  const claude = findClaudeCode(app.getPath("home"));
  if (!claude) return setRow("claude", {});
  const { stale, result } = await browserSignIn("claude", {
    run: ({ signal, onURL }) => runClaudeSetupToken(claude, { signal, onURL }),
  });
  if (stale) return;
  stage("claude token", {
    found: Boolean(result?.token),
    asked: Boolean(result?.asked),
    refused: Boolean(result?.refused),
  });
  if (result?.token)
    return void (await submitSecret({ form: "claude", provider: "", value: result.token }));
  if (result?.refused) return setRow("claude", { error: "That code didn’t work. Try again." });
  // Approval started but never finished: most often a Claude account without Pro or Max.
  if (result?.asked) return setRow("claude", { error: CLAUDE_NEEDS_PLAN });
  // Claude Code never got as far as the approval page: the token can still be pasted by hand.
  setRow("claude", {
    state: "form",
    error:
      "Guild couldn’t run Claude Code. Run claude setup-token in Terminal and paste the token.",
  });
}

/** "Didn't open? Open sign-in page": that page shows a code for Claude Code instead. */
function typeClaudeCode(raw) {
  const checked = checkApprovalCode(raw);
  if (checked.error)
    return setRow("claude", { ...device.rows.claude, state: "code", error: checked.error });
  if (!device.claudeCode) return setRow("claude", { error: "Approval didn’t finish. Try again." });
  device.claudeCode(checked.value);
  setRow("claude", { state: "waiting", text: "Checking the code…", url: device.rows.claude?.url });
}

const keyForm = (extra = {}) => ({
  kind: "secret",
  form: "key",
  title: "Paste an API key",
  lead: "Your key stays on this Mac.",
  label: "API key",
  providers: device.keys,
  provider: device.keyProvider ?? "openai",
  ...extra,
});

async function submitSecret(form) {
  const pending = setupPending;
  if (!pending || device.busy) return;
  const claude = form.form === "claude";
  const checked = checkSecret(form.form, form.provider, form.value, device.keys);
  const keyDetails = {
    provider: form.provider,
    endpoint: form.endpoint,
    deployment: form.deployment,
    api: form.api,
  };
  const errorView = (error) =>
    claude
      ? setRow("claude", { state: "form", error })
      : setView("secret", keyForm({ ...keyDetails, error }));
  if (checked.error) return errorView(checked.error);
  const azure =
    checked.provider === "microsoft-foundry"
      ? checkAzureDeployment(form.endpoint, form.deployment, form.api)
      : undefined;
  if (azure?.error) return errorView(azure.error);

  abortSignIns();
  resetWaitingRows();
  device.busy = true;
  if (!claude) device.keyProvider = checked.provider;
  if (claude) setRow("claude", { state: "busy", text: "Saving your token…" });
  else setView("connecting", { ...views.connecting, text: "Saving your key…" });
  try {
    if (!(await prepareDevice())) {
      if (pending === setupPending) {
        if (claude) device.rows.claude = {};
        setView("deviceFailed");
      }
      return;
    }
    if (pending !== setupPending) return;
    const argv = claude ? commands.claudeToken() : commands.key(checked.provider);
    const save = (paths) => runEngineCommand(paths, argv, { input: checked.value + "\n" });
    // The running Gateway owns API-key writes. The token CLI needs its offline writer.
    const result = claude ? await withEngineStopped(save) : await save(devicePaths());
    if (result.code !== 0) throw new Error("Credential save failed");
    if (azure) {
      await withEngineStopped((paths) =>
        updateEngineConfig(paths, (config) =>
          configureConnectedProvider(config, checked.provider, azure),
        ),
      );
    }
    if (pending !== setupPending) return;
    device.changed = true;
    if (azure) device.connections[checked.provider] = azure;
    markConnected(claude ? "claude" : undefined, checked.provider);
    if (claude) setRow("claude", {});
    else {
      device.notice =
        keyProviders().find(({ id }) => id === checked.provider)?.label ?? checked.provider;
      device.notice += " connected. Add another provider or choose a model.";
      backToRows();
    }
  } catch (error) {
    stage("provider credential save failed", { provider: checked.provider, code: error?.code });
    if (pending === setupPending) errorView("That didn’t work. Check the details and try again.");
  } finally {
    if (pending === setupPending) device.busy = false;
  }
}

async function connectLocal(row) {
  const pending = setupPending;
  if (device.busy) return;
  device.busy = true;
  setRow(row, { state: "busy" });
  try {
    const connection = await detectLocalProvider(row);
    if (pending !== setupPending) return;
    if (connection.error) return setRow(row, { error: connection.error });
    if (!(await prepareDevice())) {
      if (pending === setupPending)
        setRow(row, { error: "Guild couldn’t start its engine. Try again." });
      return;
    }
    if (pending !== setupPending) return;
    await withEngineStopped((paths) =>
      updateEngineConfig(paths, (config) => configureConnectedProvider(config, row, connection)),
    );
    if (pending !== setupPending) return;
    device.changed = true;
    device.connections[row] = connection;
    markConnected(undefined, row);
    setRow(row, { state: "connected" });
  } catch (error) {
    stage("local model setup failed", { row, code: error?.code });
    if (pending === setupPending)
      setRow(row, { error: "Guild couldn’t save the local connection. Try again." });
  } finally {
    if (pending === setupPending) device.busy = false;
  }
}

function modelView(extra = {}) {
  const models = device.models ?? [];
  return {
    kind: "model",
    title: "Choose your default model",
    lead: "Guild starts new conversations with this model.",
    models,
    selected: models.find(({ id }) => id === device.defaultModel)?.id ?? models[0]?.id,
    ...(setupPending?.changeModel ? { saveLabel: "Save model" } : {}),
    ...extra,
  };
}

const AUTO_PICK_VIEW = {
  title: "Setting up Guild",
  lead: "Guild picks an everyday default model. You can change it any time in Accounts and Models.",
};

async function showModels({ autoPick = false } = {}) {
  const pending = setupPending;
  setView("model", modelView({ loading: true, busy: true, ...(autoPick ? AUTO_PICK_VIEW : {}) }));
  await engineStoppedQueue;
  if (pending !== setupPending || currentView !== "model") return;
  try {
    const result = await runEngineCommand(devicePaths(), commands.catalog(), JSON_OUTPUT);
    if (pending !== setupPending || currentView !== "model") return;
    device.models = modelChoices(
      parseEngineJSON(result.stdout),
      [...device.providers],
      device.connections,
    );
  } catch {
    if (pending !== setupPending || currentView !== "model") return;
    device.models = modelChoices(undefined, [...device.providers], device.connections);
  }
  const best = autoPick ? pickDefaultModel(device.models) : undefined;
  if (best) return void selectModel(best.id, { autoPick: true });
  setView(
    "model",
    modelView({
      error: device.models.length
        ? undefined
        : "Guild couldn’t find a model for the connected providers yet. Go back and try again.",
    }),
  );
}

async function selectModel(ref, { autoPick = false } = {}) {
  const pending = setupPending;
  if (
    !pending ||
    pending.finishing ||
    // The automatic pick runs while its own "Setting up" screen still shows as busy.
    (viewPayload.busy && !autoPick) ||
    !device.models?.some(({ id }) => id === ref)
  )
    return;
  pending.finishing = true;
  setView("model", modelView({ selected: ref, busy: true, ...(autoPick ? AUTO_PICK_VIEW : {}) }));
  try {
    const result = await runEngineCommand(devicePaths(), commands.model(ref));
    if (result.code !== 0) throw new Error("Default model was not saved");
    if (pending.changeModel) {
      if (accounts) {
        const { id, label } = device.models.find(({ id }) => id === ref);
        accounts.snapshot.defaultModel = { id, label };
        accounts.notice = `Your default model is now ${label}.`;
        accounts.error = undefined;
      }
      return backToAccounts();
    }
    useManagedPointer(pointerFile(), devicePaths());
    if (!welcome) {
      setupPending = undefined;
      return;
    }
    pending.finishing = false;
    if (computerOffered) showComputerView();
    else await completeOnboarding();
  } catch (error) {
    pending.finishing = false;
    if (!welcome) setupPending = undefined;
    else
      setView(
        "model",
        modelView({ selected: ref, error: "Guild couldn’t save that model. Try again." }),
      );
    stage("default model save failed", { code: error?.code });
  }
}

async function completeOnboarding() {
  const pending = setupPending;
  if (!pending || pending.finishing) return;
  pending.finishing = true;
  try {
    const pointer = readLocalWorkspace(pointerFile());
    if (!pointer) throw new Error("Missing workspace pointer");
    localSetup = setLocalSetupComplete(app.getPath("userData"), localSetup, true);
    setupPending = undefined;
    setView("localStarting");
    await openWorkspace(pointer, { started: !pending.deferPreparation });
  } catch (error) {
    setupPending = undefined;
    showFailure(error);
  }
}

function connectAnother(row) {
  if (openingWorkspace || accounts) return void welcome?.show();
  if (!workspace) {
    if (!welcome) resume();
    if (!setupPending && currentView === "ready") beginConnect();
    return void welcome?.show();
  }
  if (!isManagedPointer(readLocalWorkspace(pointerFile()), devicePaths())) {
    workspace.openModelSettings?.();
    return void workspace.show();
  }
  beginConnect({ later: true, row });
}

function resetWaitingRows() {
  for (const id of Object.keys(SUBSCRIPTIONS)) {
    if (["waiting", "code"].includes(device.rows[id]?.state)) device.rows[id] = {};
  }
}

function deviceAction(action) {
  const [, verb, row] =
    /^connect-(cancel|reopen)-(chatgpt|claude|copilot|openrouter|google)$/u.exec(action) ?? [];
  if (verb === "cancel") {
    device.aborts[row]?.abort();
    delete device.aborts[row];
    return setRow(row, cancelledRow(row, device.rows[row]));
  }
  if (verb === "reopen") {
    const url = device.rows[row]?.url;
    if (url) void shell.openExternal(url, { activate: true }).catch(() => {});
    if (url && row === "claude") setRow("claude", { state: "code", url });
    return;
  }
  if (action === "connect-get-claude")
    return void shell.openExternal(CLAUDE_CODE_PAGE).catch(() => {});
  if (action === "model-back" && setupPending.changeModel) return backToAccounts();
  if (action === "secret-back" || action === "model-back" || action === "device-retry")
    return backToRows();
  if (action === "setup-back") {
    const { later, fromAccounts } = setupPending;
    abortSignIns();
    if (fromAccounts) return backToAccounts({ refresh: device.changed });
    setupPending = undefined;
    if (!later) return setView("ready");
    closeWelcome();
    return void workspace?.show();
  }
  if (device.busy) return;
  if (action === "connect-start") {
    if (setupPending.later) {
      const { fromAccounts } = setupPending;
      const win = workspace;
      const changed = device.changed;
      abortSignIns();
      if (changed) {
        void engineStoppedQueue.then(() => {
          if (workspace === win) win?.reloadWorkspace?.();
        });
      }
      if (fromAccounts) return backToAccounts({ refresh: changed });
      setupPending = undefined;
      closeWelcome();
      return void win?.show();
    }
    if (!device.providers.size) return;
    abortSignIns();
    resetWaitingRows();
    // No "choose a model" step: Guild starts with an everyday default (changeable in Accounts and Models).
    return void showModels({ autoPick: true });
  }
  if (action === "choose-key") {
    abortSignIns();
    resetWaitingRows();
    return setView("secret", keyForm());
  }
  const id = action.slice("connect-".length);
  if (id === "claude") return void connectClaude();
  if (Object.hasOwn(SUBSCRIPTIONS, id)) return void connectSubscription(id);
  if (id === "ollama" || id === "lmstudio") return void connectLocal(id);
}

// ---- Computer control: the CUA driver as Guild's own child, and the macOS permissions ----
//
// Only for Guild's own engine on this Mac. See computer-control.mjs for why the driver must be
// started from here (and never through open(1) or the engine).

let cuaHost;
let computerOffered = false;
let computerPoll;
let lastComputerPermissions;
const BUNDLE_ID = "com.rivetfields.guild";
const SCREEN_SETTINGS =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
const ACCESSIBILITY_SETTINGS =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

/**
 * Before Guild's engine starts: make sure its launcher carries this app's driver endpoint (and
 * restart a running engine whose launcher changed), then start the driver. The engine needs
 * only the driver's fixed socket path (computer-control.mjs), so it is not held up waiting for
 * the driver to answer. Someone's own setup is left exactly as it is, without a driver.
 */
async function prepareComputerControl(pointer) {
  const paths = devicePaths();
  if (!isManagedPointer(pointer, paths)) {
    await stopComputerControl();
    return;
  }
  const endpoint = deviceComputerEndpoint();
  let changed = false;
  try {
    changed = refreshEngineSetup(paths, { computerEndpoint: endpoint, macVoice: features.macVoice });
  } catch (error) {
    stage("computer control setup failed", { reason: error?.message });
  }
  if (changed) {
    // The engine reads the endpoint when it starts. ensureLocalGateway starts it again.
    stage("engine launcher changed", { computer: Boolean(endpoint) });
    await stopEngine(paths);
  }
  const offered = Boolean(endpoint);
  if (computerOffered !== offered) {
    computerOffered = offered;
    buildMenu();
  }
  if (!endpoint) return;
  if (!cuaHost) {
    const { dir, socketPath } = cuaPaths(paths.root);
    cuaHost = createCuaDriverHost({
      binaryPath: bundledDriver(process.resourcesPath),
      dir,
      socketPath,
      hostBundleId: BUNDLE_ID,
      log: (name, detail) => stage(name, detail),
    });
  }
  void cuaHost.start().then(
    (ready) => {
      lastComputerPermissions ??= computerPermissions();
      stage("computer control", { ready, ...lastComputerPermissions });
    },
    (error) => stage("computer control failed", { reason: error?.message }),
  );
}

async function stopComputerControl() {
  if (computerOffered) {
    computerOffered = false;
    buildMenu();
  }
  const host = cuaHost;
  cuaHost = undefined;
  await host?.stop();
}

function computerPermissions() {
  if (!features.computerControl) return { screen: false, accessibility: false };
  let screen = false;
  let accessibility = false;
  try {
    screen = systemPreferences.getMediaAccessStatus("screen") === "granted";
  } catch {}
  try {
    accessibility = systemPreferences.isTrustedAccessibilityClient(false);
  } catch {}
  return { screen, accessibility };
}

function computerView() {
  const allowed = computerPermissions();
  const row = (id, label, text, on) => ({ id, label, text, allowed: on, action: "allow-" + id });
  return {
    kind: "computer",
    title: "Let Guild use your Mac",
    lead: "Chief of Staff can look at your screen, click and type to get things done. macOS asks you to allow two things.",
    rows: [
      row("screen", "Screen Recording", "So Guild can see what’s on your screen.", allowed.screen),
      row("access", "Accessibility", "So Guild can click and type for you.", allowed.accessibility),
    ],
    done: allowed.screen && allowed.accessibility ? "Continue" : "Done",
    skip: "Skip for now",
    note: "In System Settings, turn on Guild. You can change this any time from the Guild menu.",
  };
}

function showComputerView() {
  if (accounts) return void welcome?.show();
  const view = computerView();
  if (setupPending || !workspace) setView("computer", view);
  else showWelcome("computer", view);
  clearInterval(computerPoll);
  // macOS has no event for these; check while the screen is up and restart the driver when a
  // permission changes, because it reads Screen Recording only when it starts.
  computerPoll = setInterval(() => {
    if (currentView !== "computer" || !welcome) {
      clearInterval(computerPoll);
      computerPoll = undefined;
      return;
    }
    const now = computerPermissions();
    const before = lastComputerPermissions;
    if (before && (before.screen !== now.screen || before.accessibility !== now.accessibility)) {
      stage("computer permissions changed", now);
      void cuaHost?.restart();
    }
    lastComputerPermissions = now;
    const next = computerView();
    if (JSON.stringify(next) !== JSON.stringify(viewPayload)) setView("computer", next);
  }, 1_500);
  computerPoll.unref?.();
}

/** Coming back from System Settings: a changed permission needs a fresh driver. */
function recheckComputerPermissions() {
  if (!cuaHost?.running || !lastComputerPermissions) return;
  const now = computerPermissions();
  if (
    now.screen === lastComputerPermissions.screen &&
    now.accessibility === lastComputerPermissions.accessibility
  )
    return;
  lastComputerPermissions = now;
  stage("computer permissions changed", now);
  void cuaHost.restart();
}

function computerAction(action) {
  if (action === "allow-screen") {
    // Asking for a screen once puts Guild in the Screen Recording list, ready to be turned on.
    void desktopCapturer
      .getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } })
      .catch(() => {});
    void shell.openExternal(SCREEN_SETTINGS);
    return;
  }
  if (action === "allow-access") {
    // Puts Guild in the Accessibility list (macOS may also show its own prompt once).
    try {
      systemPreferences.isTrustedAccessibilityClient(true);
    } catch {}
    void shell.openExternal(ACCESSIBILITY_SETTINGS);
    return;
  }
  clearInterval(computerPoll);
  computerPoll = undefined;
  stage("computer permissions step", { action, ...computerPermissions() });
  if (setupPending) return void completeOnboarding();
  if (workspace) {
    closeWelcome();
    workspace.show();
  }
}

const fromWelcome = (event) =>
  Boolean(
    welcome &&
    event.sender === welcome.webContents &&
    event.senderFrame === welcome.webContents.mainFrame,
  );

ipcMain.on("guild-welcome:ready", (event) => {
  if (fromWelcome(event))
    event.sender.send("guild-welcome:view", viewPayload ?? views[currentView]);
});

function connectActions(view) {
  const rows = [...(view.rows ?? []), ...(view.localRows ?? [])];
  return [
    ...rows.filter((row) => row.state === "idle").map((row) => "connect-" + row.id),
    ...rows
      .filter((row) => ["waiting", "code"].includes(row.state))
      .map((row) => "connect-cancel-" + row.id),
    ...rows.filter((row) => row.reopen).map((row) => "connect-reopen-" + row.id),
    ...(rows.some((row) => row.install) ? ["connect-get-claude"] : []),
    ...(view.start.enabled ? ["connect-start"] : []),
    ...view.links.map((link) => link.action),
    "setup-back",
  ];
}

ipcMain.on("guild-welcome:action", (event, action) => {
  if (!fromWelcome(event) || typeof action !== "string") return;
  if (currentView === "accounts") return accountsAction(action);
  const allowed =
    currentView === "connect"
      ? connectActions(viewPayload)
      : currentView === "secret"
        ? ["secret-back"]
        : currentView === "model" && !setupPending?.finishing
          ? ["model-back"]
          : currentView === "computer"
            ? ["allow-screen", "allow-access", "computer-done", "computer-skip"]
            : [views[currentView]?.primary?.action, views[currentView]?.secondary?.action];
  if (!allowed.includes(action)) return;
  stage("welcome button", { action });
  if (currentView === "computer") return computerAction(action);
  if (action === "retry") return void resume();
  if (action === "start-setup") return beginConnect();
  if (setupPending) deviceAction(action);
});

ipcMain.on("guild-welcome:account-remove", (event, id) => {
  if (!fromWelcome(event) || currentView !== "accounts" || typeof id !== "string") return;
  const account = accounts?.snapshot?.rows.find((row) => row.id === id);
  if (account) void confirmAccountRemoval(account);
});

ipcMain.on("guild-welcome:google-sign-in", (event, raw) => {
  if (!fromWelcome(event) || currentView !== "accounts" || !accounts?.google || accounts.busy) return;
  const email = checkEmail(raw);
  if (!email) {
    accounts.google.notice = undefined;
    accounts.google.error = "Type the Gmail address you want to connect.";
    return showGoogle(accounts);
  }
  void signInGoogle(accounts, email);
});

ipcMain.on("guild-welcome:secret", (event, form) => {
  if (
    !fromWelcome(event) ||
    !setupPending ||
    typeof form?.value !== "string" ||
    typeof form.provider !== "string"
  )
    return;
  const claudeState =
    currentView === "connect" && viewPayload.rows.find(({ id }) => id === "claude")?.state;
  if (form.form === "claude-code" && claudeState === "code") return typeClaudeCode(form.value);
  if (
    (form.form === "key" && currentView === "secret") ||
    (form.form === "claude" && claudeState === "form")
  ) {
    void submitSecret(form);
  }
});

ipcMain.on("guild-welcome:model", (event, ref) => {
  if (fromWelcome(event) && currentView === "model" && typeof ref === "string")
    void selectModel(ref);
});

const { feedUrl, releasesUrl } = readUpdateSettings(
  app.isPackaged ? process.resourcesPath : undefined,
);
let updateState = { state: releasesUrl ? "releases" : "unavailable", version: app.getVersion() };

// Set by Guild > Check for Updates… until that check has an answer; automatic checks stay quiet.
let updateAsked = false;

function setUpdateState(state, extra = {}) {
  updateState = { state, version: app.getVersion(), ...extra };
  if (workspace && !workspace.isDestroyed())
    workspace.webContents.send("guild-app:update", updateState);
  if (updateAsked) answerUpdateCheck();
}

function answerUpdateCheck() {
  const reply = updateCheckReply(updateState);
  if (reply === undefined) return;
  updateAsked = false;
  if (reply) void dialog.showMessageBox(reply);
}

function checkForUpdatesFromMenu() {
  if (updateState.state === "releases") return void shell.openExternal(releasesUrl).catch(() => {});
  if (updateState.state === "unavailable" && !feedUrl) return;
  updateAsked = true;
  if (["idle", "current", "error"].includes(updateState.state)) checkForUpdates();
  else answerUpdateCheck();
}

function checkForUpdates() {
  if (updateState.state === "unavailable" || updateState.state === "ready") return;
  try {
    autoUpdater.checkForUpdates();
  } catch (error) {
    stage("update check failed", { reason: error?.message });
    setUpdateState("error");
  }
}

// The workspace page may ask for the update state, a check, or the restart. Only the Guild
// workspace window, never another page or frame.
const fromWorkspaceWindow = (event) =>
  Boolean(
    workspace &&
    !workspace.isDestroyed() &&
    event.sender === workspace.webContents &&
    event.senderFrame === workspace.webContents.mainFrame,
  );
ipcMain.handle("guild-app:update-state", (event) =>
  fromWorkspaceWindow(event) ? updateState : null,
);
ipcMain.handle(
  "guild-app:models-can-connect",
  (event) =>
    fromWorkspaceWindow(event) &&
    isManagedPointer(readLocalWorkspace(pointerFile()), devicePaths()),
);
ipcMain.on("guild-app:models-connect", (event, provider) => {
  if (!fromWorkspaceWindow(event) || (provider !== "claude" && provider !== "chatgpt")) return;
  void connectAnother(provider);
});
ipcMain.on("guild-app:accounts-open", (event) => {
  if (fromWorkspaceWindow(event)) openAccounts();
});
ipcMain.on("guild-app:update-check", (event) => {
  if (fromWorkspaceWindow(event)) checkForUpdatesFromMenu();
});
ipcMain.on("guild-app:update-restart", (event) => {
  if (fromWorkspaceWindow(event) && updateState.state === "ready") autoUpdater.quitAndInstall();
});

// Settings > Voice: is speech-to-text on this Mac set up, and the opt-in model download.
function speechState() {
  return { ...speechStatus(), download: speechDownloads.state() };
}

/** Guild's own engine starts using whisper.cpp once it and a model are there (tools are hot-reloaded). */
function useLocalSpeech() {
  try {
    const paths = devicePaths();
    if (!isManagedPointer(readLocalWorkspace(pointerFile()), paths)) return;
    if (updateEngineConfig(paths, (config) => withRuntimeDefaults(config)))
      stage("local speech-to-text turned on");
  } catch (error) {
    stage("local speech-to-text setup failed", { code: error?.code });
  }
}

const speechDownloads = createSpeechDownloads({
  download: (options) => {
    stage("speech model download started");
    // Guild's own folder, the one the engine's whisper.cpp setup reads (guildSpeechDir).
    return downloadSpeechModel(options).catch((error) => {
      stage("speech model download stopped", { code: error?.code });
      throw error;
    });
  },
  onChange: () => {
    if (workspace && !workspace.isDestroyed())
      workspace.webContents.send("guild-app:speech", speechState());
  },
  onDone: () => useLocalSpeech(),
});

ipcMain.handle("guild-app:speech-state", (event) => {
  if (!fromWorkspaceWindow(event)) return null;
  const state = speechState();
  // Someone who just ran `brew install whisper-cpp` and pressed "Check again" gets it right away.
  if (state.ready) useLocalSpeech();
  return state;
});
ipcMain.on("guild-app:speech-download", (event) => {
  if (fromWorkspaceWindow(event)) speechDownloads.start();
});
ipcMain.on("guild-app:speech-cancel", (event) => {
  if (fromWorkspaceWindow(event)) speechDownloads.cancel();
});

function setupUpdates() {
  if (!feedUrl || !canInstallUpdates({ appPath: app.getAppPath(), packaged: app.isPackaged })) return;
  try {
    autoUpdater.setFeedURL({ url: feedUrl, serverType: "json" });
  } catch (error) {
    stage("update setup failed", { reason: error?.message });
    return;
  }
  setUpdateState("idle");
  autoUpdater.on("error", (error) => {
    stage("update check failed", { reason: error?.message });
    if (updateState.state !== "ready") setUpdateState("error");
  });
  autoUpdater.on("checking-for-update", () => setUpdateState("checking"));
  autoUpdater.on("update-not-available", () => setUpdateState("current"));
  autoUpdater.on("update-available", () => {
    stage("update downloading");
    setUpdateState("downloading");
  });
  autoUpdater.on("update-downloaded", (_event, _notes, name) => {
    updateReady = typeof name === "string" && /^[0-9.]{1,16}$/.test(name) ? name : "new";
    stage("update ready", { version: updateReady });
    setUpdateState("ready", { next: updateReady });
    buildMenu();
    void dialog
      .showMessageBox({
        message: "A new version of Guild is ready",
        detail: "Restart Guild to finish updating. Your conversations are saved.",
        buttons: ["Restart now", "Later"],
        defaultId: 0,
        cancelId: 1,
      })
      .then((choice) => {
        if (choice.response === 0) autoUpdater.quitAndInstall();
      });
  });
  checkForUpdates();
  setInterval(checkForUpdates, 4 * 60 * 60_000).unref?.();
}

// Scheduled tasks only run while Guild is open (issue #28). Guild opens at login once the
// owner has a schedule, and keeps the Mac from idle-sleeping around due and running jobs.
// Only a packaged app registers itself; a development run would register Electron.
const loginItemSupported = () => app.isPackaged && process.platform === "darwin";
const openAtLogin = () =>
  loginItemSupported() ? app.getLoginItemSettings().openAtLogin === true : undefined;

function setOpenAtLogin(value, { byOwner = true } = {}) {
  if (!loginItemSupported()) return;
  try {
    app.setLoginItemSettings(loginItemSettings(value));
    const saved = readLoginChoice(app.getPath("userData"));
    writeLoginChoice(app.getPath("userData"), {
      choice: byOwner ? (value ? "on" : "off") : saved.choice,
      autoEnabled: saved.autoEnabled || !byOwner,
    });
    stage(byOwner ? "open at login chosen" : "open at login turned on for schedules", {
      on: Boolean(value),
    });
  } catch (error) {
    stage("open at login not changed", { code: error?.code });
  }
  buildMenu();
}

let scheduleKeeper;
function keepSchedulesOnTime() {
  if (scheduleKeeper) return void scheduleKeeper.check();
  scheduleKeeper = createScheduleKeeper({
    readSchedules: async () => {
      const result = await runEngineCommand(devicePaths(), scheduleListCommand(), JSON_OUTPUT);
      return result.code === 0 ? result.stdout : undefined;
    },
    blocker: powerSaveBlocker,
    onSummary: (summary) => {
      if (!loginItemSupported() || openAtLogin()) return;
      if (shouldAutoEnableLogin(readLoginChoice(app.getPath("userData")), summary))
        setOpenAtLogin(true, { byOwner: false });
    },
  });
  powerMonitor.on("resume", () => void scheduleKeeper?.check());
  void scheduleKeeper.check();
}

function buildMenu() {
  // On this Mac: the macOS permissions for computer control.
  const deviceItems = computerOffered
    ? [{ label: "Allow Computer Control…", click: showComputerView }]
    : [];
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Guild",
        submenu: guildMenuItems({
          updateReady,
          checkUpdates: Boolean(feedUrl || releasesUrl),
          deviceItems,
          openAtLogin: openAtLogin(),
          on: {
            setOpenAtLogin: (value) => setOpenAtLogin(value),
            restartToUpdate: () => autoUpdater.quitAndInstall(),
            checkForUpdates: () => checkForUpdatesFromMenu(),
            openAccounts,
          },
        }),
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          {
            label: "Reload",
            accelerator: "CmdOrCtrl+R",
            click: () => workspace?.reloadWorkspace?.(),
          },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { role: "windowMenu" },
      {
        role: "help",
        submenu: helpMenuItems({
          version: app.getVersion(),
          system: systemSummary(),
          on: { openExternal: openOutside },
        }),
      },
    ]),
  );
}

/** For a bug report: "macOS 26.1 (arm64)". No model name, serial or anything personal. */
function systemSummary() {
  const release = process.getSystemVersion?.();
  const name = process.platform === "darwin" ? "macOS" : process.platform;
  return release ? `${name} ${release} (${process.arch})` : `${name} (${process.arch})`;
}

/** Opens a web page in the person's own browser, through the same check as chat links. */
function openOutside(raw) {
  const link = externalLink(raw);
  if (link) void shell.openExternal(link).catch(() => {});
}

/**
 * The CI smoke test (smoke-test.mjs) sets GUILD_SMOKE_RESULT to an absolute file path: Guild
 * starts as usual, waits for its first screen to load, writes what it saw there and quits.
 */
async function reportSmokeTest(file) {
  const loaded = new Promise((resolve) => {
    const contents = welcome?.webContents;
    if (!contents) return resolve(false);
    if (!contents.isLoading()) return resolve(true);
    contents.once("did-finish-load", () => resolve(true));
    contents.once("did-fail-load", () => resolve(false));
  });
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), 60_000).unref?.());
  const welcomeLoaded = await Promise.race([loaded, timeout]);
  const carried = readBundledEngine(
    app.isPackaged ? process.resourcesPath : path.join(import.meta.dirname, "build-engine"),
  );
  const result = {
    ok: welcomeLoaded && currentView !== "failed",
    platform: process.platform,
    arch: process.arch,
    version: app.getVersion(),
    packaged: app.isPackaged,
    view: currentView,
    welcomeLoaded,
    features,
    engine: carried?.version ?? null,
    computerDriver: Boolean(app.isPackaged && bundledDriver(process.resourcesPath)),
  };
  writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  app.exit(result.ok ? 0 : 1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => (workspace ?? welcome)?.show());
  app.on("window-all-closed", () => {
    // On a Mac, stay in the Dock: clicking the icon reopens the workspace. Elsewhere an app
    // with no windows has no way back, so it quits.
    if (!features.stayOpenWithoutWindows) app.quit();
  });
  app.on("before-quit", () => {
    scheduleKeeper?.stop();
    void cuaHost?.stop();
  });
  app.on("browser-window-focus", () => recheckComputerPermissions());
  app.on("activate", () => {
    if (workspace) workspace.show();
    else if (welcome) welcome.show();
    else void resume();
  });
  void app.whenReady().then(() => {
    buildMenu();
    setupUpdates();
    return resume();
  }).then(() => {
    const smokeResult = process.env.GUILD_SMOKE_RESULT;
    if (smokeResult && path.isAbsolute(smokeResult)) return reportSmokeTest(smokeResult);
  });
}
