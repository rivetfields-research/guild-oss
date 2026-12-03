// Smoke test for a packaged Guild (CI: .github/workflows/build-platforms.yml). Run it on the
// computer the build is for, after packaging:
//
//   node smoke-test.mjs [path to Guild.app or the Guild-win32-x64 folder]
//
// 1. The engine Guild carries: its Node.js runs, the engine prints its version, and a gateway
//    started from it on a free loopback port answers /healthz.
// 2. The app itself: it starts with a fresh data folder, loads its first screen, reports what it
//    found (GUILD_SMOKE_RESULT, desktop-main.mjs) and quits.
//
// Nothing here signs in or talks to a model.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { buildTarget } from "./build-target.mjs";
import { engineCommandEnv } from "./build-engine.mjs";
import { initialConfig } from "./engine-setup.mjs";
import { platformFeatures } from "./platform.mjs";

const target = buildTarget();
const windows = target.platform === "win32";
const out = path.join(import.meta.dirname, "out");
const bundle = path.resolve(
  process.argv[2] ??
    path.join(out, `Guild-${target.platform}-${target.arch}`, windows ? "" : "Guild.app"),
);
const executable = windows ? path.join(bundle, "Guild.exe") : path.join(bundle, "Contents", "MacOS", "Guild");
const resources = windows ? path.join(bundle, "resources") : path.join(bundle, "Contents", "Resources");
const scratch = mkdtempSync(path.join(os.tmpdir(), "guild-smoke-"));

const step = (text) => console.log(`\n== ${text}`);
const fail = (text) => {
  throw new Error(text);
};

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const healthy = (port) =>
  new Promise((resolve) => {
    const request = http.get(`http://127.0.0.1:${port}/healthz`, { timeout: 2_000 }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on("error", () => resolve(false));
    request.on("timeout", () => request.destroy());
  });

function stopTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (windows) {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {}
  } else {
    child.kill("SIGTERM");
  }
}

async function checkEngine() {
  step("Engine");
  const info = JSON.parse(readFileSync(path.join(resources, "engine", "version.json"), "utf8"));
  console.log(`engine ${info.version} (${info.platform ?? "darwin"}-${info.arch ?? "arm64"})`);
  if ((info.platform ?? "darwin") !== target.platform || (info.arch ?? "arm64") !== target.arch) {
    fail(`The packaged engine is not for ${target.platform}-${target.arch}`);
  }
  const node = path.join(resources, "engine", ...info.nodePath.split("/"));
  const entry = path.join(resources, "engine", ...info.entry.split("/"));
  const home = path.join(scratch, "engine-home");
  const env = {
    ...engineCommandEnv(node, home),
    OPENCLAW_WORKSPACE_DIR: path.join(home, "workspace"),
    OPENCLAW_NO_AUTO_UPDATE: "1",
    OPENCLAW_DISABLE_BONJOUR: "1",
    NODE_ENV: "production",
  };
  const nodeVersion = execFileSync(node, ["--version"], { encoding: "utf8" }).trim();
  console.log(`node ${nodeVersion} (${execFileSync(node, ["-p", "process.arch"], { encoding: "utf8" }).trim()})`);
  if (nodeVersion !== `v${info.node}`) fail(`Expected Node.js v${info.node}, got ${nodeVersion}`);

  mkdirSync(env.OPENCLAW_WORKSPACE_DIR, { recursive: true });
  const engineVersion = execFileSync(node, [entry, "--version"], {
    cwd: home,
    encoding: "utf8",
    env,
    timeout: 120_000,
  }).trim();
  console.log(`openclaw --version: ${engineVersion}`);
  if (!engineVersion.includes(info.openclaw)) fail(`The engine reported ${engineVersion}, expected ${info.openclaw}`);

  const port = await freePort();
  const config = initialConfig({
    port,
    token: "guild-smoke-test",
    workspace: env.OPENCLAW_WORKSPACE_DIR,
    macVoice: platformFeatures(target.platform, target.arch).macVoice,
  });
  writeFileSync(env.OPENCLAW_CONFIG_PATH, JSON.stringify(config, null, 2), { mode: 0o600 });
  const logFile = path.join(scratch, "gateway.log");
  const log = openSync(logFile, "a");
  const gateway = spawn(node, [entry, "gateway", "run", "--port", String(port), "--bind", "loopback"], {
    cwd: home,
    env,
    stdio: ["ignore", log, log],
  });
  try {
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      if (gateway.exitCode !== null) fail(`The gateway exited early (${gateway.exitCode})`);
      if (await healthy(port)) {
        console.log(`gateway on 127.0.0.1:${port} answered /healthz after ${Math.round((240_000 - (deadline - Date.now())) / 1000)} s`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    fail("The gateway did not answer /healthz within 240 s");
  } catch (error) {
    console.log("--- gateway log (last 80 lines) ---");
    console.log(readFileSync(logFile, "utf8").split("\n").slice(-80).join("\n"));
    throw error;
  } finally {
    stopTree(gateway);
  }
}

async function checkApp() {
  step("App");
  if (!existsSync(executable)) fail(`No app at ${executable}`);
  const resultFile = path.join(scratch, "smoke-result.json");
  const dataRoot = path.join(scratch, "app-data");
  const app = spawn(executable, [], {
    env: {
      ...process.env,
      GUILD_DESKTOP_DATA_ROOT: dataRoot,
      GUILD_SMOKE_RESULT: resultFile,
      GUILD_LOCAL_TRANSCRIPTION: "off",
      ELECTRON_ENABLE_LOGGING: "1",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const exited = new Promise((resolve) => app.once("exit", (code, signal) => resolve({ code, signal })));
  const timer = setTimeout(() => stopTree(app), 150_000);
  const { code, signal } = await exited;
  clearTimeout(timer);
  console.log(`app exited (code ${code}, signal ${signal})`);
  if (!existsSync(resultFile)) {
    const stages = path.join(dataRoot, "guild-desktop", "sign-in-stages.log");
    if (existsSync(stages)) console.log(readFileSync(stages, "utf8"));
    fail("The app quit (or was stopped) without reporting its first screen");
  }
  const result = JSON.parse(readFileSync(resultFile, "utf8"));
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) fail(`The app's first screen did not load (view ${result.view})`);
  if (result.platform !== target.platform || result.arch !== target.arch) fail("The app runs as the wrong platform");
  const expected = platformFeatures(target.platform, target.arch);
  for (const [name, on] of Object.entries(expected)) {
    if (result.features[name] !== on) fail(`Feature ${name} is ${result.features[name]}, expected ${on}`);
  }
  if (!result.engine) fail("The app does not see the engine it carries");
  if (windows && result.computerDriver) fail("The Windows app carries the macOS computer-control driver");
}

try {
  console.log(`Smoke test for ${target.platform}-${target.arch}: ${bundle}`);
  await checkEngine();
  await checkApp();
  console.log("\nSmoke test passed");
} finally {
  try {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 1_000 });
  } catch {
    // A process that is still exiting can hold a file on Windows; the runner is discarded anyway.
  }
}
