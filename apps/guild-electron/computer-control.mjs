/**
 * Computer control on this Mac: the CUA driver daemon Guild carries, run as Guild's own child.
 *
 * The same design as OpenClaw.app (apps/macos CuaDriverHostCoordinator.swift):
 *  - Guild.app/Contents/Resources/cua-driver is spawned straight from the app's main process,
 *    never through open(1), LaunchServices or the engine. macOS then treats Guild as the
 *    process responsible for it, so the Screen Recording and Accessibility grants the person
 *    gives Guild are the ones that apply.
 *  - It listens on a socket in a private folder (0700) under Application Support/Guild/cua.
 *  - Its stdin is a pipe from the app (--parent-liveness-stdio): when Guild quits or crashes,
 *    the pipe closes and the daemon exits on its own.
 *  - The engine reaches it through OPENCLAW_CUA_DRIVER_ENDPOINT ({v, socketPath, binaryPath}),
 *    set by the launcher. The socket path is fixed, so a daemon restart needs no engine restart.
 *
 * Only Guild's own engine gets this. Someone's own setup and Guild Cloud never start the daemon.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import net from "node:net";
import path from "node:path";

export const DRIVER_RESOURCE = "cua-driver";
export const ENDPOINT_ENV = "OPENCLAW_CUA_DRIVER_ENDPOINT";
// sockaddr_un.sun_path on macOS is 104 bytes, including the terminating NUL.
const MAX_SOCKET_PATH_BYTES = 103;
// Same schedule as OpenClaw.app: 1s, 2s, 4s, 8s, 10s, then it stays down until asked again.
export const RESTART_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000];
const READY_TIMEOUT_MS = 10_000;

/** The driver this copy of Guild carries, or undefined. Only a plain executable file counts. */
export function bundledDriver(resourcesPath) {
  if (!resourcesPath) return undefined;
  const file = path.join(resourcesPath, DRIVER_RESOURCE);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || (info.mode & 0o111) === 0) return undefined;
  } catch {
    return undefined;
  }
  return file;
}

/** The private folder and socket the daemon uses, under Guild's own Application Support folder. */
export function cuaPaths(guildRoot) {
  const dir = path.join(guildRoot, "cua");
  return { dir, socketPath: path.join(dir, "cua.sock") };
}

/** The value of OPENCLAW_CUA_DRIVER_ENDPOINT, in the shape the cua-computer plugin accepts. */
export function endpointValue({ socketPath, binaryPath }) {
  if (!path.isAbsolute(socketPath) || !path.isAbsolute(binaryPath)) throw new Error("CUA endpoint paths must be absolute");
  return JSON.stringify({ v: 1, socketPath, binaryPath });
}

/** The endpoint for this Mac, or undefined when this copy of Guild carries no driver. */
export function computerEndpoint({ resourcesPath, guildRoot }) {
  const binaryPath = bundledDriver(resourcesPath);
  if (!binaryPath) return undefined;
  const { socketPath } = cuaPaths(guildRoot);
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES) return undefined;
  return endpointValue({ socketPath, binaryPath });
}

/** The exact command OpenClaw.app runs (CuaDriverHostCoordinator.makeProcessLaunch). */
export function driverLaunch({ binaryPath, socketPath, hostBundleId, hostPid = process.pid, baseEnv = process.env }) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.startsWith("CUA_DRIVER_") || key === "CUA_TELEMETRY_ENABLED" || key === ENDPOINT_ENV) continue;
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, {
    CUA_DRIVER_EMBEDDED: "1",
    CUA_DRIVER_HOST_BUNDLE_ID: hostBundleId,
    CUA_DRIVER_PERMISSION_MODE: "unrestricted",
    CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS: "1",
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
    CUA_DRIVER_EMBEDDED_HOST_PID: String(hostPid),
  });
  // Unrestricted, as in OpenClaw.app: the engine's tool policy decides what the agent may do,
  // and the owner-only socket folder is the local trust boundary.
  return {
    command: binaryPath,
    args: [
      "serve",
      "--embedded",
      "--parent-liveness-stdio",
      "--no-permissions-gate",
      "--socket",
      socketPath,
      "--host-bundle-id",
      hostBundleId,
      "--permission-mode",
      "unrestricted",
      "--dangerously-bypass-approvals",
    ],
    env,
  };
}

/**
 * Makes the socket folder private (0700, owned by this user, not a link) and clears a socket
 * left by an earlier run. Anything unexpected at those paths stops here instead of being used.
 */
export function prepareSocketDir({ dir, socketPath }, { uid = process.getuid() } = {}) {
  mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== uid) throw new Error("The CUA socket folder is not a private folder");
  if ((info.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  let leaf;
  try {
    leaf = lstatSync(socketPath);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (!leaf.isSocket() || leaf.uid !== uid) throw new Error("Something other than Guild's socket is in the CUA folder");
  unlinkSync(socketPath);
}

export function socketAccepts(socketPath, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs the daemon while computer control is wanted: start() waits until its socket answers;
 * an unexpected exit restarts it with backoff; stop() closes its liveness pipe, then SIGTERM,
 * then SIGKILL. Everything with side effects can be swapped out for tests.
 */
export function createCuaDriverHost({
  binaryPath,
  dir,
  socketPath,
  hostBundleId,
  spawn = nodeSpawn,
  probe = socketAccepts,
  sleep = wait,
  prepare = prepareSocketDir,
  log = () => {},
  readyTimeoutMs = READY_TIMEOUT_MS,
  restartDelaysMs = RESTART_DELAYS_MS,
  baseEnv = process.env,
} = {}) {
  let wanted = false;
  let child;
  let ready = false;
  let starting;
  let restartTimer;
  let restartAttempt = 0;
  let generation = 0;

  const scheduleRestart = () => {
    if (!wanted || restartTimer || restartAttempt >= restartDelaysMs.length) {
      if (wanted && restartAttempt >= restartDelaysMs.length) log("cua driver gave up restarting");
      return;
    }
    const delay = restartDelaysMs[restartAttempt++];
    log("cua driver restart scheduled", { delayMs: delay, attempt: restartAttempt });
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      if (wanted) void launch();
    }, delay);
    restartTimer.unref?.();
  };

  const launch = () =>
    (starting ??= (async () => {
      // Settle the shared promise before any early return, so `starting` is never left stale.
      await null;
      try {
        if (child) return ready;
        prepare({ dir, socketPath });
        const spec = driverLaunch({ binaryPath, socketPath, hostBundleId, baseEnv });
        const mine = ++generation;
        const proc = spawn(spec.command, spec.args, { env: spec.env, stdio: ["pipe", "ignore", "pipe"], detached: false });
        child = proc;
        ready = false;
        proc.stdin?.on?.("error", () => {});
        proc.stderr?.on?.("data", (chunk) => log("cua driver stderr", { text: String(chunk).slice(0, 200) }));
        proc.once("error", (error) => log("cua driver failed to start", { reason: error?.message }));
        proc.once("exit", (code, signal) => {
          if (generation !== mine) return;
          child = undefined;
          ready = false;
          if (!wanted) return;
          log("cua driver exited unexpectedly", { code: code ?? -1, signal: signal ?? "" });
          scheduleRestart();
        });
        const deadline = Date.now() + readyTimeoutMs;
        while (Date.now() < deadline) {
          if (child !== proc || !wanted) return false;
          if (await probe(socketPath)) {
            if (child !== proc) return false;
            ready = true;
            restartAttempt = 0;
            try {
              chmodSync(socketPath, 0o600);
            } catch {}
            log("cua driver ready");
            return true;
          }
          await sleep(50);
        }
        log("cua driver startup timed out");
        await terminate(proc);
        if (wanted) scheduleRestart();
        return false;
      } catch (error) {
        log("cua driver could not start", { reason: error?.message });
        if (wanted) scheduleRestart();
        return false;
      } finally {
        starting = undefined;
      }
    })());

  const exited = (proc) => proc.exitCode !== null || proc.signalCode !== null;
  const waitExit = async (proc, ms) => {
    const deadline = Date.now() + ms;
    while (!exited(proc) && Date.now() < deadline) await sleep(25);
    return exited(proc);
  };
  const terminate = async (proc) => {
    if (child === proc) {
      child = undefined;
      ready = false;
      generation++;
    }
    if (exited(proc)) return;
    // Closing stdin is the polite stop: the daemon sees its parent go away and exits.
    try {
      proc.stdin?.end?.();
    } catch {}
    if (await waitExit(proc, 2_000)) return;
    proc.kill("SIGTERM");
    if (await waitExit(proc, 1_000)) return;
    proc.kill("SIGKILL");
  };

  return {
    /** Starts the daemon (if not running) and resolves true once its socket answers. */
    async start() {
      wanted = true;
      if (child && ready) return true;
      return launch();
    },
    /** Stops it and keeps it stopped until start() is called again. */
    async stop() {
      wanted = false;
      clearTimeout(restartTimer);
      restartTimer = undefined;
      restartAttempt = 0;
      await starting?.catch(() => {});
      if (child) await terminate(child);
    },
    /** A fresh daemon, e.g. after the person allows Screen Recording (macOS reads it at start). */
    async restart() {
      if (!wanted) return false;
      await starting?.catch(() => {});
      if (child) await terminate(child);
      restartAttempt = 0;
      return launch();
    },
    get running() {
      return Boolean(child) && ready;
    },
    get pid() {
      return child?.pid;
    },
  };
}
