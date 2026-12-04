import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  copyEngine,
  deviceConfigDefaults,
  deviceEngineState,
  engineEnv,
  engineProcesses,
  findFreePort,
  initialConfig,
  installEngine,
  isManagedPointer,
  launcherScript,
  managedPaths,
  managedPointer,
  ownPointerBackup,
  readBundledEngine,
  readInstalledEngine,
  refreshEngineSetup,
  runEngineCommand,
  stopEngine,
  updateEngineConfig,
  useManagedPointer,
  agentWorkspaceDir,
  identityText,
  refreshAgentIdentities,
  withIdentityBlock,
  withRuntimeDefaults,
  localTranscription,
  VOICE_DEFAULTS,
  CHIEF_AVATAR,
  writePointerOnce,
} from "./engine-setup.mjs";
import { commands, connectedFromStatus } from "./device-connect.mjs";
import { readLocalGateway, readLocalWorkspace } from "./local-workspace.mjs";

const scratch = () => mkdtempSync(path.join(os.tmpdir(), "guild-engine-"));
const copy = (from, to) => cpSync(from, to, { recursive: true });

/** A stand-in for Guild.app/Contents/Resources with an engine of the given version. */
function resources(version) {
  const dir = scratch();
  const engine = path.join(dir, "engine");
  mkdirSync(path.join(engine, "node", "bin"), { recursive: true });
  mkdirSync(path.join(engine, "app", "node_modules", "openclaw"), { recursive: true });
  writeFileSync(path.join(engine, "node", "bin", "node"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(path.join(engine, "app", "node_modules", "openclaw", "openclaw.mjs"), "// engine " + version + "\n");
  writeFileSync(
    path.join(engine, "version.json"),
    JSON.stringify({ version, entry: "app/node_modules/openclaw/openclaw.mjs", nodePath: "node/bin/node" }),
  );
  return dir;
}

const fixedPort = async () => 19420;

test("everything lives in a private Guild folder in Application Support", () => {
  const paths = managedPaths("/Users/x/Library/Application Support");
  assert.equal(paths.root, "/Users/x/Library/Application Support/Guild");
  assert.equal(paths.configPath, "/Users/x/Library/Application Support/Guild/state/openclaw.json");
  assert.equal(paths.launcher, "/Users/x/Library/Application Support/Guild/start.sh");
  assert.equal(paths.engines, "/Users/x/Library/Application Support/Guild/engine");
});

test("the bundled engine is read from Resources/engine, and a run without one has none", () => {
  const dir = resources("2026.11.3-abc");
  assert.deepEqual(
    { ...readBundledEngine(dir), dir: undefined },
    { dir: undefined, version: "2026.11.3-abc", entry: "app/node_modules/openclaw/openclaw.mjs", nodePath: "node/bin/node" },
  );
  assert.equal(readBundledEngine(scratch()), undefined);
  writeFileSync(path.join(dir, "engine", "version.json"), JSON.stringify({ version: "../../evil", entry: "x", nodePath: "y" }));
  assert.equal(readBundledEngine(dir), undefined);
});

test("first setup copies the engine, writes a private config, launcher and pointer", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  const pointerFile = path.join(appData, "guild-desktop", "local-workspace.json");
  const bundle = readBundledEngine(resources("1.0.0-a"));
  assert.equal(deviceEngineState({ pointer: undefined, paths, bundle }), "install");

  const { engineDir, port } = await installEngine(bundle, paths, { pointerFile, copy, findPort: fixedPort });
  assert.equal(engineDir, path.join(paths.engines, "1.0.0-a"));
  assert.equal(port, 19420);
  assert.ok(existsSync(path.join(engineDir, "app", "node_modules", "openclaw", "openclaw.mjs")));
  assert.equal(statSync(paths.state).mode & 0o777, 0o700);
  assert.equal(statSync(paths.root).mode & 0o777, 0o700);
  assert.equal(statSync(paths.configPath).mode & 0o777, 0o600);
  assert.equal(statSync(paths.launcher).mode & 0o777, 0o700);

  // The app's own readers accept what setup wrote.
  const pointer = readLocalWorkspace(pointerFile);
  assert.equal(pointer.configPath, paths.configPath);
  assert.equal(pointer.start, paths.launcher);
  assert.equal(pointer.ownerUserId, undefined);
  assert.ok(isManagedPointer(pointer, paths));
  const gateway = readLocalGateway(paths.configPath);
  assert.equal(gateway.origin, "http://127.0.0.1:19420");
  assert.match(gateway.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(deviceEngineState({ pointer, paths, bundle }), "ready");
});

test("the config listens on this Mac only, with a token and one Chief of Staff", () => {
  const config = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  assert.deepEqual(config.gateway, {
    mode: "local",
    bind: "loopback",
    port: 19420,
    tailscale: { mode: "off" },
    auth: { mode: "token", token: "t".repeat(43) },
  });
  assert.deepEqual(Object.keys(config.agents.entries), ["main"]);
  assert.equal(config.agents.entries.main.name, "Chief of Staff");
  assert.equal(config.agents.entries.main.workspace, "/w");
  assert.equal(config.agents.defaults.systemAgent.agentId, "main");
  assert.match(config.agents.entries.main.identity.avatar, /^data:image\/svg\+xml;base64,/);
  assert.equal(JSON.stringify(config).includes("apiKey"), false);
  // ChatGPT and OpenAI models run on the engine's own runtime, not the Codex harness.
  assert.deepEqual(config.models.providers.openai, { agentRuntime: { id: "openclaw" } });
  // Computer control: the Gateway uses its own desktop only when the plugin is enabled here.
  assert.deepEqual(config.plugins, { entries: { "cua-computer": { enabled: true } } });
});

test("voice works on a new engine with nothing to install: macOS speech, OpenAI dictation", () => {
  const config = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  const say = config.tts.providers["tts-local-cli"];
  assert.equal(config.tts.provider, "tts-local-cli");
  assert.equal(say.command, "/usr/bin/say");
  assert.equal(say.outputFormat, "wav");
  assert.ok(say.args.includes("{{OutputPath}}") && say.args.includes("{{Text}}"));
  assert.deepEqual(config.talk, {
    provider: "tts-local-cli",
    providers: { "tts-local-cli": say },
    realtime: { mode: "stt-tts" },
  });
  assert.deepEqual(config.tools.media.models[0], { provider: "openai", model: "gpt-4o-transcribe", capabilities: ["audio"] });
  assert.ok(config.tools.media.models.some(({ provider }) => provider === "groq"));
  assert.ok(config.tools.media.models.some(({ provider }) => provider === "mistral"));
});

test("an older engine config gets voice; voice someone already set up is kept", () => {
  const old = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  delete old.tts;
  delete old.talk;
  delete old.tools;
  const updated = withRuntimeDefaults(old);
  assert.equal(updated.tts.provider, "tts-local-cli");
  assert.equal(updated.talk.provider, "tts-local-cli");
  assert.equal(updated.tools.media.models[0].provider, "openai");
  const theirs = { ...old, tts: { provider: "elevenlabs" }, talk: { provider: "openai" }, tools: { media: { models: [] }, web: {} } };
  assert.equal(withRuntimeDefaults(theirs), undefined);
  // Other tool settings stay when media is added.
  assert.deepEqual(withRuntimeDefaults({ ...old, tools: { web: { search: {} } } }).tools.web, { search: {} });
});

test("an older engine config gets computer control; someone's own plugin choice is kept", () => {
  const old = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  delete old.plugins;
  const updated = withRuntimeDefaults(old);
  assert.deepEqual(updated.plugins, { entries: { "cua-computer": { enabled: true } } });
  assert.equal(updated.tts, old.tts);
  assert.deepEqual({ ...updated, plugins: undefined }, { ...old, plugins: undefined });
  // Other plugin entries stay as they are.
  assert.deepEqual(withRuntimeDefaults({ ...old, plugins: { entries: { browser: { enabled: false } } } }).plugins, {
    entries: { browser: { enabled: false }, "cua-computer": { enabled: true } },
  });
  // Turned off by the owner, or plugins off altogether: left alone.
  assert.equal(withRuntimeDefaults({ ...old, plugins: { entries: { "cua-computer": { enabled: false } } } }), undefined);
  assert.equal(withRuntimeDefaults({ ...old, plugins: { enabled: false } }), undefined);
});

test("an older engine config gets the OpenAI runtime; a choice already made is kept", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  const old = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  delete old.models;
  mkdirSync(paths.state, { recursive: true });
  writeFileSync(paths.configPath, JSON.stringify(old), { mode: 0o600 });
  await installEngine(readBundledEngine(resources("1.2.0-c")), paths, { copy, findPort: async () => assert.fail("port must be kept") });
  const updated = JSON.parse(readFileSync(paths.configPath, "utf8"));
  assert.deepEqual(updated.models, { providers: { openai: { agentRuntime: { id: "openclaw" } } } });
  assert.deepEqual({ ...updated, models: undefined }, { ...old, models: undefined });
  assert.equal(statSync(paths.configPath).mode & 0o777, 0o600);

  const own = {
    models: { mode: "merge", providers: { openai: { agentRuntime: { id: "codex" } } } },
    plugins: { entries: { "cua-computer": { enabled: false } } },
    tts: { provider: "elevenlabs" },
    talk: {},
    tools: { media: { audio: { enabled: false } } },
    ui: { prefs: { simpleModelPicker: false } },
  };
  assert.equal(withRuntimeDefaults(own), undefined);
  assert.deepEqual(withRuntimeDefaults({ models: { mode: "merge", providers: { openai: { baseUrl: "https://x" } } } }).models, {
    mode: "merge",
    providers: { openai: { baseUrl: "https://x", agentRuntime: { id: "openclaw" } } },
  });
});

test("an existing pointer is never overwritten (someone's own setup)", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  const pointerFile = path.join(appData, "guild-desktop", "local-workspace.json");
  mkdirSync(path.dirname(pointerFile), { recursive: true });
  const own = JSON.stringify({ configPath: "/Users/x/own/openclaw.json", start: "/Users/x/own/start.sh", ownerUserId: "u1" });
  writeFileSync(pointerFile, own, { mode: 0o600 });

  assert.equal(writePointerOnce(pointerFile, paths), false);
  assert.equal(readFileSync(pointerFile, "utf8"), own);
  const pointer = readLocalWorkspace(pointerFile);
  assert.equal(isManagedPointer(pointer, paths), false);
  // The app never sets up or updates anything for someone's own setup.
  assert.equal(deviceEngineState({ pointer, paths, bundle: readBundledEngine(resources("9.9.9")) }), "own");
  assert.equal(existsSync(paths.root), false);
});

test("a newer app's engine replaces the old one and keeps config, sign-ins and the pointer", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  const pointerFile = path.join(appData, "guild-desktop", "local-workspace.json");
  const first = readBundledEngine(resources("1.0.0-a"));
  await installEngine(first, paths, { pointerFile, copy, findPort: fixedPort });
  const config = readFileSync(paths.configPath, "utf8");
  mkdirSync(path.join(paths.state, "agents", "main", "agent"), { recursive: true });
  writeFileSync(path.join(paths.state, "agents", "main", "agent", "auth-profiles.json"), "{}", { mode: 0o600 });
  // The first account to open it claims it, as for any local workspace.
  const claimed = JSON.stringify({ configPath: paths.configPath, start: paths.launcher, ownerUserId: "u1" });
  writeFileSync(pointerFile, claimed, { mode: 0o600 });

  const second = readBundledEngine(resources("1.1.0-b"));
  const pointer = readLocalWorkspace(pointerFile);
  assert.equal(deviceEngineState({ pointer, paths, bundle: second }), "upgrade");
  await installEngine(second, paths, { pointerFile, copy, findPort: async () => assert.fail("port must be kept") });

  assert.equal(readInstalledEngine(paths).version, "1.1.0-b");
  assert.equal(existsSync(path.join(paths.engines, "1.0.0-a")), false);
  assert.ok(existsSync(path.join(paths.engines, "1.1.0-b", ".complete")));
  assert.equal(readFileSync(paths.configPath, "utf8"), config);
  assert.ok(existsSync(path.join(paths.state, "agents", "main", "agent", "auth-profiles.json")));
  assert.equal(readFileSync(pointerFile, "utf8"), claimed);
  assert.match(readFileSync(paths.launcher, "utf8"), /engine\/1\.1\.0-b\/node\/bin\/node/);
  assert.equal(deviceEngineState({ pointer, paths, bundle: second }), "ready");
});

test("an unfinished copy is redone, a finished one is reused", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  const bundle = readBundledEngine(resources("2.0.0"));
  mkdirSync(path.join(paths.engines, "2.0.0"), { recursive: true });
  writeFileSync(path.join(paths.engines, "2.0.0", "leftover"), "x");
  let copies = 0;
  const counting = (from, to) => {
    copies++;
    copy(from, to);
  };
  await copyEngine(bundle, paths, { copy: counting });
  assert.equal(existsSync(path.join(paths.engines, "2.0.0", "leftover")), false);
  await copyEngine(bundle, paths, { copy: counting });
  assert.equal(copies, 1);
});

test("the launcher runs only the engine, on loopback, with its own state", () => {
  const paths = managedPaths("/Users/x/Library/Application Support");
  const script = launcherScript({ engineDir: "/E/1.0", nodePath: "node/bin/node", entry: "app/openclaw.mjs", paths, port: 19420 });
  assert.match(script, /^#!\/bin\/sh\n/);
  assert.match(script, /exec '\/E\/1\.0\/node\/bin\/node'(?: --memory-saver-mode)? '\/E\/1\.0\/app\/openclaw\.mjs' gateway run --port 19420 --bind loopback/);
  assert.match(script, /export OPENCLAW_STATE_DIR='\/Users\/x\/Library\/Application Support\/Guild\/state'/);
  assert.match(script, /^export GUILD_DESKTOP=1$/m);
  assert.match(script, /unset NODE_OPTIONS/);
  assert.match(script, /umask 077/);
  const env = engineEnv(paths, { HOME: "/Users/x", PATH: "/evil", NODE_OPTIONS: "--require=/evil.js" });
  assert.equal(env.GUILD_DESKTOP, "1");
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
  assert.equal(env.OPENCLAW_CONFIG_PATH, paths.configPath);
  // Without a driver, an inherited endpoint can never reach the engine.
  assert.match(script, /\nunset OPENCLAW_CUA_DRIVER_ENDPOINT\n/);
});

test("the managed gateway uses V8 memory saver on Macs through 16 GiB", (t) => {
  const directory = scratch();
  const paths = managedPaths(directory);
  const probe = path.join(directory, "probe.mjs");
  writeFileSync(probe, "console.log(JSON.stringify(process.execArgv))");
  const node = "node";
  writeFileSync(path.join(directory, node), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o700 });
  const options = { engineDir: directory, nodePath: node, entry: "probe.mjs", paths, port: 19420 };
  const memory = t.mock.method(os, "totalmem");
  for (const [gib, expected] of [[8, true], [16, true], [24, false]]) {
    memory.mock.mockImplementation(() => gib * 1024 ** 3);
    const script = launcherScript(options);
    execFileSync("/bin/sh", ["-c", script]);
    const lastLine = readFileSync(path.join(paths.logDir, "gateway.out.log"), "utf8").trim().split("\n").at(-1);
    assert.deepEqual(JSON.parse(lastLine), expected ? ["--memory-saver-mode"] : []);
  }
});

test("an existing launcher picks up the memory policy at its next start", async (t) => {
  const paths = managedPaths(scratch());
  const memory = t.mock.method(os, "totalmem", () => 32 * 1024 ** 3);
  await installEngine(readBundledEngine(resources("1.3.0")), paths, { copy, findPort: fixedPort });
  memory.mock.mockImplementation(() => 8 * 1024 ** 3);
  assert.equal(refreshEngineSetup(paths), false);
  assert.match(readFileSync(paths.launcher, "utf8"), /--memory-saver-mode/);
});

test("the launcher hands the engine the computer control endpoint, quoted for the shell", () => {
  const paths = managedPaths("/Users/o'neil/Library/Application Support");
  const endpoint = JSON.stringify({ v: 1, socketPath: paths.root + "/cua/cua.sock", binaryPath: "/Applications/Guild.app/Contents/Resources/cua-driver" });
  const script = launcherScript({ engineDir: "/E/1.0", nodePath: "node/bin/node", entry: "app/openclaw.mjs", paths, port: 19420, computerEndpoint: endpoint });
  const line = script.split("\n").find((entry) => entry.startsWith("export OPENCLAW_CUA_DRIVER_ENDPOINT="));
  assert.ok(line);
  assert.ok(!script.includes("unset OPENCLAW_CUA_DRIVER_ENDPOINT"));
  // The shell gives the engine exactly the JSON, apostrophe and all.
  const printed = execFileSync("/bin/sh", ["-c", line + '; printf %s "$OPENCLAW_CUA_DRIVER_ENDPOINT"'], { encoding: "utf8" });
  assert.equal(printed, endpoint);
});

test("an installed engine's launcher is refreshed for this app's endpoint, and only when it changed", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  await installEngine(readBundledEngine(resources("1.3.0")), paths, { copy, findPort: fixedPort });
  const config = JSON.parse(readFileSync(paths.configPath, "utf8"));
  delete config.plugins;
  writeFileSync(paths.configPath, JSON.stringify(config), { mode: 0o600 });
  const endpoint = JSON.stringify({ v: 1, socketPath: paths.root + "/cua/cua.sock", binaryPath: "/A/Guild.app/Contents/Resources/cua-driver" });

  assert.equal(refreshEngineSetup(paths, { computerEndpoint: endpoint }), true);
  assert.match(readFileSync(paths.launcher, "utf8"), /export OPENCLAW_CUA_DRIVER_ENDPOINT=/);
  assert.match(readFileSync(paths.launcher, "utf8"), /--port 19420 /);
  assert.equal(statSync(paths.launcher).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(paths.configPath, "utf8")).plugins, { entries: { "cua-computer": { enabled: true } } });
  assert.equal(refreshEngineSetup(paths, { computerEndpoint: endpoint }), false);
  // Guild.app moved: a new driver path, so the engine must restart with it.
  assert.equal(refreshEngineSetup(paths, { computerEndpoint: endpoint.replace("/A/", "/B/") }), true);
  assert.equal(refreshEngineSetup(paths, {}), true);
  assert.match(readFileSync(paths.launcher, "utf8"), /unset OPENCLAW_CUA_DRIVER_ENDPOINT/);
  // Nothing installed: nothing to refresh.
  assert.equal(refreshEngineSetup(managedPaths(scratch()), { computerEndpoint: endpoint }), false);
});

test("the port range must be free", async () => {
  const busy = new Set([19400, 19421]);
  assert.equal(await findFreePort({ isFree: async (port) => !busy.has(port) }), 19440);
});

test("only Guild's own engine process is stopped, whatever it calls itself", { skip: process.platform !== "darwin" && "macOS behaviour (BSD script, process names)" }, async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  mkdirSync(path.join(paths.engines, "1.0", "node", "bin"), { recursive: true });
  mkdirSync(paths.state, { recursive: true });
  const program = path.join(paths.engines, "1.0", "node", "bin", "node");
  // A copy of Node.js (cloned, so it is instant), as the engine runs it; the other process is
  // the same program from somewhere else.
  copyFileSync(process.execPath, program, constants.COPYFILE_FICLONE);
  // Homebrew's runtime loads libnode through a path relative to the executable.
  const runtimeLib = path.resolve(path.dirname(process.execPath), "..", "lib");
  if (existsSync(runtimeLib)) symlinkSync(runtimeLib, path.resolve(path.dirname(program), "..", "lib"), "dir");
  const wait = ["-e", "setTimeout(() => {}, 30000)"];
  const ours = spawn(program, wait, { stdio: "ignore" });
  const other = spawn(process.execPath, wait, { stdio: "ignore" });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  try {
    writeFileSync(paths.pidFile, String(other.pid));
    assert.equal(await stopEngine(paths), false);
    assert.equal(other.exitCode, null);
    writeFileSync(paths.pidFile, String(ours.pid));
    assert.equal(await stopEngine(paths), true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.notEqual(ours.signalCode ?? ours.exitCode, null);
  } finally {
    ours.kill("SIGKILL");
    other.kill("SIGKILL");
  }
});

test("Guild's engine can be set up beside someone's own setup, which is kept aside once a model connects", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  const pointerFile = path.join(appData, "guild-desktop", "local-workspace.json");
  mkdirSync(path.dirname(pointerFile), { recursive: true });
  const own = JSON.stringify({ configPath: "/Users/x/own/openclaw.json", start: "/Users/x/own/start.sh", ownerUserId: "u1" });
  writeFileSync(pointerFile, own, { mode: 0o600 });

  // Installing (in the background, while the person signs in) leaves the own pointer alone.
  assert.equal(managedPointer(paths), undefined);
  const bundle = readBundledEngine(resources("1.0.0"));
  assert.equal(deviceEngineState({ pointer: managedPointer(paths), paths, bundle }), "install");
  await installEngine(bundle, paths, { pointerFile, copy, findPort: fixedPort, token: "t" });
  assert.equal(readFileSync(pointerFile, "utf8"), own);
  assert.deepEqual(managedPointer(paths), { configPath: paths.configPath, start: paths.launcher });
  assert.equal(deviceEngineState({ pointer: managedPointer(paths), paths, bundle }), "ready");

  // After a model connects, Guild's engine becomes the workspace; the own pointer is kept aside.
  assert.equal(useManagedPointer(pointerFile, paths), "switched");
  assert.equal(isManagedPointer(readLocalWorkspace(pointerFile), paths), true);
  assert.equal(readLocalWorkspace(pointerFile).ownerUserId, undefined);
  assert.equal(readFileSync(ownPointerBackup(pointerFile), "utf8"), own);
  assert.equal(useManagedPointer(pointerFile, paths), "kept");

});

test("a second switch to Guild's engine keeps both own pointers", () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  const pointerFile = path.join(appData, "guild-desktop", "local-workspace.json");
  mkdirSync(path.dirname(pointerFile), { recursive: true });
  writeFileSync(ownPointerBackup(pointerFile), JSON.stringify({ configPath: "/a/openclaw.json" }), { mode: 0o600 });
  const second = JSON.stringify({ configPath: "/b/openclaw.json" });
  writeFileSync(pointerFile, second, { mode: 0o600 });
  assert.equal(useManagedPointer(pointerFile, paths), "switched");
  const kept = readdirSync(path.dirname(pointerFile)).filter((name) => name.startsWith("local-workspace.own"));
  assert.equal(kept.length, 2);
  assert.equal(useManagedPointer(path.join(scratch(), "local-workspace.json"), paths), "written");
});

test("the engine config is changed in place, privately, only when something changes", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  await installEngine(readBundledEngine(resources("1.0.0")), paths, { copy, findPort: fixedPort, token: "t" });
  const before = readFileSync(paths.configPath, "utf8");
  assert.equal(updateEngineConfig(paths, () => undefined), false);
  assert.equal(readFileSync(paths.configPath, "utf8"), before);
  assert.equal(updateEngineConfig(paths, (config) => ({ ...config, extra: 1 })), true);
  assert.equal(JSON.parse(readFileSync(paths.configPath, "utf8")).extra, 1);
  assert.equal(statSync(paths.configPath).mode & 0o777, 0o600);
});

test("a terminal command runs in a wide pseudo-terminal, with arguments passed as they are", { skip: process.platform !== "darwin" && "macOS behaviour (BSD script, process names)" }, async () => {
  const { terminalCommand } = await import("./engine-setup.mjs");
  const { file, args } = terminalCommand(["/bin/sh", "-c", "IFS= read -r value; test \"$value\" = fixture-code || exit 1; stty size; printf '\\033[1mOpen:\\033[22m https://x.test/a?b=1 \"q\"\\n'; exit 3"]);
  const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], detached: true });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stdin.write("fixture-code\n");
  // The command ends when the program does, though the input is still open.
  const code = await new Promise((resolve) => child.on("close", resolve));
  child.stdin.destroy();
  const { plainOutput } = await import("./engine-setup.mjs");
  const text = plainOutput(out);
  assert.equal(code, 3);
  assert.match(text, /50 1000/);
  assert.match(text, /Open: https:\/\/x\.test\/a\?b=1 "q"/);
});

test("engine sign-ins can run in a terminal: the command is wrapped and its output is plain", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  await installEngine(readBundledEngine(resources("1.0.0")), paths, { copy, findPort: fixedPort, token: "t" });
  let seen;
  const fake = (file, args, options) => {
    seen = { file, args, options };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end() {} });
    child.pid = 999999;
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit("data", Buffer.from("\u001b[2m│\u001b[22m Open: https://auth.openai.com/oauth/authorize?x=1\r\n"));
      child.emit("close", 0);
    });
    return child;
  };
  const lines = [];
  const result = await runEngineCommand(paths, ["models", "auth", "login"], { terminal: true, spawnImpl: fake, onLine: (line) => lines.push(line) });
  assert.equal(seen.file, "/bin/bash");
  assert.equal(seen.options.detached, true);
  assert.deepEqual(seen.args.slice(-3), ["models", "auth", "login"]);
  assert.equal(seen.options.env.COLUMNS, "1000");
  assert.equal(result.code, 0);
  assert.ok(lines.includes("│ Open: https://auth.openai.com/oauth/authorize?x=1"));
});

// The engine prints Plugin SDK deprecation warnings on stderr before and after its JSON answer
// (seen with the 0.6.2 engine). Reading the answer from the merged output found no model, so a
// returning "On your device" user was sent back to Connect a model after every update.
test("a large engine --json reply is captured whole on stdout, apart from stderr warnings", async () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  await installEngine(readBundledEngine(resources("1.0.0")), paths, { copy, findPort: fixedPort, token: "t" });
  const warning = "(node:1) [DEP_PLUGIN_SDK] DeprecationWarning: Plugin SDK: ensureAuthProfileStore is deprecated\n";
  const answer = JSON.stringify({
    auth: { providers: [{ provider: "anthropic", profiles: { oauth: 0, token: 1 } }] },
    modelCatalog: "a".repeat(70 * 1024),
  }) + "\n";
  const fake = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end() {} });
    child.kill = () => {};
    setImmediate(() => {
      child.stderr.emit("data", Buffer.from(warning));
      child.stdout.emit("data", Buffer.from(answer));
      child.stderr.emit("data", Buffer.from(warning));
      child.emit("close", 0);
    });
    return child;
  };
  const result = await runEngineCommand(paths, commands.status(), { spawnImpl: fake, stdoutLimit: 4 * 1024 * 1024 });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, answer);
  assert.equal(result.output, (warning + answer + warning).slice(-64 * 1024));
  assert.deepEqual(connectedFromStatus(result.stdout).subscriptions, ["claude"]);
});

test("a managed workspace restores personal providers and voice when the Guild routes are retired", async () => {
  const paths = managedPaths(scratch());
  const bundle = readBundledEngine(resources("1.3.0"));
  const extensions = path.join(path.dirname(path.join(bundle.dir, bundle.entry)), "dist", "extensions");
  mkdirSync(path.join(extensions, "xai"), { recursive: true });
  writeFileSync(path.join(extensions, "xai", "openclaw.plugin.json"), JSON.stringify({
    id: "xai", contracts: { realtimeVoiceProviders: ["xai"] },
  }));
  await installEngine(bundle, paths, { copy, findPort: fixedPort });
  const config = JSON.parse(readFileSync(paths.configPath, "utf8"));
  const metered = "guild-metered-provider/chief";
  const ownModel = "microsoft-foundry/my-model";
  config.agents.defaults.model = { primary: metered, fallbacks: [metered, ownModel] };
  config.agents.defaults.models = { [metered]: {}, [ownModel]: {} };
  config.agents.defaults.utilityModel = metered;
  config.agents.defaults.voiceModel = "guild-voice/azure-speech";
  config.agents.entries.main.model = metered;
  config.models.providers["guild-metered-provider"] = { baseUrl: "https://guild.invalid/v1/model-gateway" };
  config.models.providers["microsoft-foundry"] = { baseUrl: "https://my-account.example" };
  config.auth = { order: { "microsoft-foundry": ["microsoft-foundry:my-key"] } };
  config.talk = { provider: "guild-voice", agentId: "main" };
  config.tts = { provider: "guild-voice", auto: "off" };
  config.tools.media = {
    models: [
      { provider: "guild-voice", model: "azure-speech", capabilities: ["audio"] },
      { provider: "openai", model: "gpt-4o-transcribe", capabilities: ["audio"] },
    ],
    audio: { models: [], preferredModel: "guild-voice/azure-speech" },
  };
  config.plugins = {
    allow: ["guild-customer", "cua-computer"],
    deny: ["openai", "tts-local-cli", "microsoft", "xai", "browser"],
    entries: { "guild-customer": { enabled: true, config: { voice: {} } }, "cua-computer": { enabled: true } },
  };
  writeFileSync(paths.configPath, JSON.stringify(config), { mode: 0o600 });
  const secrets = path.join(paths.state, "secrets.json");
  writeFileSync(secrets, '{"owner":"kept"}', { mode: 0o600 });

  assert.equal(refreshEngineSetup(paths), true);
  const cleaned = JSON.parse(readFileSync(paths.configPath, "utf8"));
  assert.doesNotMatch(JSON.stringify(cleaned), /guild-metered-provider|guild-customer|guild-voice|azure-speech/);
  assert.deepEqual(cleaned.agents.defaults.model, { fallbacks: [ownModel] });
  assert.deepEqual(cleaned.agents.defaults.models, { [ownModel]: {} });
  assert.equal(cleaned.agents.entries.main.model, undefined);
  assert.deepEqual(cleaned.auth, config.auth);
  assert.deepEqual(cleaned.models.providers["microsoft-foundry"], config.models.providers["microsoft-foundry"]);
  assert.deepEqual(cleaned.talk.realtime, { mode: "stt-tts" });
  assert.equal(cleaned.talk.agentId, "main");
  assert.equal(cleaned.tts.provider, "tts-local-cli");
  assert.equal(cleaned.tts.auto, "off");
  assert.equal(cleaned.tools.media.models.filter(({ provider }) => provider === "openai").length, 1);
  assert.equal(cleaned.tools.media.audio.models, undefined);
  assert.equal(cleaned.plugins.allow, undefined);
  assert.deepEqual(cleaned.plugins.deny, ["browser"]);
  assert.equal(readFileSync(secrets, "utf8"), '{"owner":"kept"}');
  assert.equal(refreshEngineSetup(paths), false);
});

test("a BYO config keeps personal voice settings and Microsoft Foundry auth", () => {
  const config = initialConfig({ port: 1, token: "t", workspace: "/w" });
  config.models.providers["microsoft-foundry"] = { baseUrl: "https://my-account.example" };
  config.agents.defaults.model = "microsoft-foundry/my-model";
  config.auth = { order: { "microsoft-foundry": ["microsoft-foundry:my-key"] } };
  config.talk = { provider: "elevenlabs", providers: { elevenlabs: { voice: "my-voice" } } };
  assert.equal(deviceConfigDefaults(config), undefined);
});

test("a device workspace uses the short model picker; someone's choice is kept", () => {
  const config = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  assert.deepEqual(config.ui, { prefs: { simpleModelPicker: true } });
  const old = { ...config };
  delete old.ui;
  assert.deepEqual(withRuntimeDefaults(old).ui, { prefs: { simpleModelPicker: true } });
  const themed = { ...config, ui: { prefs: { theme: "tide" } } };
  assert.deepEqual(withRuntimeDefaults(themed).ui, { prefs: { theme: "tide", simpleModelPicker: true } });
  assert.equal(withRuntimeDefaults({ ...config, ui: { prefs: { simpleModelPicker: false } } }), undefined);
});

test("the Chief and every worker get a Guild identity; the owner's own words stay", () => {
  const appData = scratch();
  const paths = managedPaths(appData);
  mkdirSync(paths.state, { recursive: true });
  const config = initialConfig({ port: 19420, token: "t".repeat(43), workspace: path.join(appData, "Guild", "workspace") });
  config.agents.entries.stoney = { name: "Stoney", description: "Keeps the books" };
  config.agents.entries.ivy = { identity: { name: "Ivy" } };
  writeFileSync(paths.configPath, JSON.stringify(config), { mode: 0o600 });
  // The owner already wrote something in the Chief's SOUL.md.
  const chiefDir = path.join(appData, "Guild", "workspace");
  mkdirSync(chiefDir, { recursive: true });
  writeFileSync(path.join(chiefDir, "SOUL.md"), "Be brief.\n");

  assert.equal(refreshAgentIdentities(paths), 3);
  const chief = readFileSync(path.join(chiefDir, "SOUL.md"), "utf8");
  assert.match(chief, /^<!-- guild:identity -->\nYou are the Chief of Staff in Guild/);
  assert.match(chief, /You lead the owner's workers \(Stoney and Ivy\)/);
  assert.match(chief, /never introduce yourself as ChatGPT, Claude/i);
  assert.match(chief, /<!-- \/guild:identity -->\n\nBe brief\.\n$/);
  // Workers live in the default workspace's subfolder, named by id; the file is created.
  const stoney = readFileSync(path.join(chiefDir, "stoney", "SOUL.md"), "utf8");
  assert.match(stoney, /You are Stoney, a worker in Guild/);
  assert.match(stoney, /The Chief of Staff coordinates you\. Keeps the books\./);
  assert.match(readFileSync(path.join(chiefDir, "ivy", "SOUL.md"), "utf8"), /You are Ivy, a worker/);
  assert.equal(statSync(path.join(chiefDir, "stoney", "SOUL.md")).mode & 0o777, 0o600);

  // Idempotent; a new worker updates the Chief's list and nothing else.
  assert.equal(refreshAgentIdentities(paths), 0);
  config.agents.entries.rowan = { name: "Rowan" };
  writeFileSync(paths.configPath, JSON.stringify(config), { mode: 0o600 });
  assert.equal(refreshAgentIdentities(paths), 2);
  const updated = readFileSync(path.join(chiefDir, "SOUL.md"), "utf8");
  assert.match(updated, /\(Stoney, Ivy and Rowan\)/);
  assert.equal(updated.split("<!-- guild:identity -->").length, 2);
  assert.match(updated, /Be brief\.\n$/);
});

test("only the marked block is replaced, wherever the owner put it", () => {
  const before = "# Mine\n\n<!-- guild:identity -->\nold\n<!-- /guild:identity -->\n\nAfter.\n";
  assert.equal(withIdentityBlock(before, "new"), "# Mine\n\n<!-- guild:identity -->\nnew\n<!-- /guild:identity -->\n\nAfter.\n");
  assert.equal(withIdentityBlock(undefined, "x"), "<!-- guild:identity -->\nx\n<!-- /guild:identity -->\n");
  const config = { agents: { entries: { main: {} }, defaults: { workspace: "/w" } } };
  assert.match(identityText(config, "main"), /^You are the Chief of Staff in Guild, the owner's private workspace on their Mac\. You can create new workers/);
  assert.equal(agentWorkspaceDir({ agents: { entries: { a: { workspace: "~/x" } } } }, "a", { state: "/s" }, "/Users/o"), "/Users/o/x");
  assert.equal(agentWorkspaceDir({}, "a", { state: "/s" }), "/s/workspace-a");
});

test("Ultra is hidden for the OpenAI and Anthropic models the config uses, idempotently", async () => {
  const { withUltraHidden } = await import("./engine-setup.mjs");
  const config = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  config.agents.defaults.model = { primary: "openai/gpt-6-astra", fallbacks: ["anthropic/claude-opus-5-5", "xai/grok-5"] };
  config.models.providers.anthropic = { models: [{ id: "claude-opus-5-5", name: "Claude Opus 5.5", thinkingLevelMap: { max: "max" } }] };
  const next = withUltraHidden(config);
  assert.deepEqual(next.models.providers.openai.models, [{ id: "gpt-6-astra", name: "GPT-6 Astra", thinkingLevelMap: { ultra: null } }]);
  assert.deepEqual(next.models.providers.anthropic.models[0].thinkingLevelMap, { max: "max", ultra: null });
  assert.equal(next.models.providers.xai, undefined);
  assert.deepEqual(next.models.providers.openai.agentRuntime, { id: "openclaw" });
  assert.equal(withUltraHidden(next), undefined);
  // A model nobody uses is not added; an owner's own Ultra choice is kept.
  assert.equal(withUltraHidden(initialConfig({ port: 1, token: "t", workspace: "/w" })), undefined);
  const theirs = {
    ...next,
    models: {
      providers: {
        ...next.models.providers,
        openai: { models: [{ id: "gpt-6-astra", name: "x", thinkingLevelMap: { ultra: "ultra" } }] },
      },
    },
  };
  assert.equal(withUltraHidden(theirs), undefined);
});

test("a previous device-key process is retired even after its config was migrated", async () => {
  const paths = managedPaths(scratch());
  await installEngine(readBundledEngine(resources("1.3.0")), paths, { copy, findPort: fixedPort });
  const marker = path.join(paths.state, "gateway.model-key");
  writeFileSync(marker, "old-fingerprint");
  assert.equal(refreshEngineSetup(paths), true);
  assert.equal(existsSync(marker), true);
  assert.equal(await stopEngine(paths, { listeners: () => [] }), false);
  assert.equal(existsSync(marker), false);
  assert.equal(refreshEngineSetup(paths), false);
  assert.equal(engineEnv({ ...paths, modelKey: "old-key" }, { GUILD_DEVICE_MODEL_KEY: "old-key" }).GUILD_DEVICE_MODEL_KEY, undefined);
});

test("a stale pid file still finds the engine by its port, and stops its top process", () => {
  const paths = managedPaths(scratch());
  mkdirSync(paths.state, { recursive: true });
  // 4100 is the engine the launcher started; it restarted its worker 4200, which listens.
  // 4300 is the launch that lost to the running engine and exited, but left its pid.
  const engines = new Set([4100, 4200]);
  const parents = new Map([[4200, 4100], [4100, 700]]);
  const find = { isEngine: (pid) => engines.has(pid), parent: (pid) => parents.get(pid), listeners: () => [4200] };
  writeFileSync(paths.pidFile, "4300");
  assert.deepEqual(engineProcesses(paths, find), [4100]);
  writeFileSync(paths.pidFile, "4100");
  assert.deepEqual(engineProcesses(paths, find), [4100]);
  // Something else on the port is never stopped.
  writeFileSync(paths.pidFile, "4300");
  assert.deepEqual(engineProcesses(paths, { ...find, listeners: () => [5000] }), []);
});

test("the Chief wears its captain's cap, on new workspaces and on ones made before", () => {
  const fresh = initialConfig({ port: 19400, token: "t", workspace: "/tmp/w" });
  assert.equal(fresh.agents.entries.main.identity.avatar, CHIEF_AVATAR);
  assert.match(Buffer.from(CHIEF_AVATAR.split(",")[1], "base64").toString(), /translate\(0 -8\)/);
  const plain = "data:image/svg+xml;base64," + readFileSync(new URL("./engine-setup.mjs", import.meta.url), "utf8").match(/PLAIN_CHIEF_AVATAR =\n  "data:image\/svg\+xml;base64,([^"]+)"/)[1];
  const old = { ...fresh, agents: { ...fresh.agents, entries: { main: { ...fresh.agents.entries.main, identity: { name: "Chief of Staff", avatar: plain } } } } };
  assert.equal(withRuntimeDefaults(old).agents.entries.main.identity.avatar, CHIEF_AVATAR);
  const custom = { ...fresh, agents: { ...fresh.agents, entries: { main: { ...fresh.agents.entries.main, identity: { name: "Boss", avatar: "data:image/png;base64,AAAA" } } } } };
  assert.equal(withRuntimeDefaults(custom)?.agents?.entries?.main?.identity?.avatar ?? "data:image/png;base64,AAAA", "data:image/png;base64,AAAA");
});

test("Guild listens on this Mac when whisper.cpp and a model are installed", () => {
  const files = new Set(["/opt/homebrew/bin/whisper-cli"]);
  const local = localTranscription({
    env: {},
    platform: "darwin",
    exists: (file) => files.has(file),
    list: (dir) => (dir === "/opt/homebrew/share/whisper-cpp" ? ["ggml-tiny.en.bin", "ggml-small.en.bin", "notes.txt"] : []),
  });
  assert.deepEqual(local, {
    type: "cli",
    command: "/opt/homebrew/bin/whisper-cli",
    args: ["-m", "/opt/homebrew/share/whisper-cpp/ggml-small.en.bin", "-otxt", "-of", "{{OutputBase}}", "-nt", "{{AttachmentPath}}"],
    capabilities: ["audio"],
  });
  assert.equal(localTranscription({ env: { GUILD_LOCAL_TRANSCRIPTION: "off" }, exists: () => true, list: () => ["ggml-small.en.bin"] }), undefined);
  assert.equal(localTranscription({ env: {}, exists: () => false, list: () => [] }), undefined);
  // whisper.cpp from Homebrew is looked for on macOS only.
  assert.equal(localTranscription({ env: {}, platform: "win32", exists: () => true, list: () => ["ggml-small.en.bin"] }), undefined);

  // Guild's cloud default becomes local; someone's own list stays.
  const cloud = { tools: { media: { models: VOICE_DEFAULTS.tools.media.models } } };
  assert.deepEqual(withRuntimeDefaults(cloud, { local }).tools.media.models, [local]);
  const theirs = [{ provider: "deepgram", capabilities: ["audio"] }];
  assert.deepEqual(withRuntimeDefaults({ tools: { media: { models: theirs } } }, { local }).tools.media.models, theirs);
  // Uninstalling whisper.cpp puts the cloud default back.
  assert.deepEqual(
    withRuntimeDefaults({ tools: { media: { models: [local] } } }, { local: undefined }).tools.media.models,
    VOICE_DEFAULTS.tools.media.models,
  );
});

test("a browser profile saved under the old 'openclaw' name moves to 'guild'", () => {
  const old = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w" });
  const attach = { cdpUrl: "http://127.0.0.1:19222", attachOnly: true };
  const brave = { cdpUrl: "http://127.0.0.1:19222", attachOnly: false };
  const updated = withRuntimeDefaults({
    ...old,
    browser: { enabled: true, defaultProfile: "openclaw", profiles: { brave, openclaw: attach } },
  });
  assert.deepEqual(updated.browser, { enabled: true, defaultProfile: "guild", profiles: { brave, guild: attach } });
  // Someone's own default stays.
  const theirs = withRuntimeDefaults({ ...old, browser: { defaultProfile: "brave", profiles: { brave, openclaw: attach } } });
  assert.deepEqual(theirs.browser, { defaultProfile: "brave", profiles: { brave, guild: attach } });
  // Both names already set up: nothing to move.
  assert.equal(withRuntimeDefaults({ ...old, browser: { profiles: { openclaw: attach, guild: brave } } }), undefined);
  // No old profile: left alone.
  assert.equal(withRuntimeDefaults({ ...old, browser: { defaultProfile: "brave", profiles: { brave } } }), undefined);
});

test("without the Mac voice, new and upgraded configs leave Read aloud and Talk to the engine", () => {
  const config = initialConfig({ port: 19420, token: "t".repeat(43), workspace: "/w", macVoice: false });
  assert.equal(config.tts, undefined);
  assert.equal(config.talk, undefined);
  assert.deepEqual(config.tools.media.models, VOICE_DEFAULTS.tools.media.models);
  assert.ok(!JSON.stringify(config).includes("/usr/bin/say"));
  assert.equal(withRuntimeDefaults(config, { local: undefined, macVoice: false }), undefined);
  // The Mac keeps its voice.
  assert.equal(initialConfig({ port: 19420, token: "t", workspace: "/w" }).tts.providers["tts-local-cli"].command, "/usr/bin/say");
});
