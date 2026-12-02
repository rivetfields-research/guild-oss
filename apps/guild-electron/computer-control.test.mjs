import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  bundledDriver,
  computerEndpoint,
  createCuaDriverHost,
  cuaPaths,
  driverLaunch,
  endpointValue,
  prepareSocketDir,
} from "./computer-control.mjs";

const scratch = () => mkdtempSync(path.join(os.tmpdir(), "gcu-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(25);
  }
  return false;
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * A stand-in for cua-driver: records how it was started, listens on --socket and exits when its
 * stdin closes (--parent-liveness-stdio). FAKE_MODE=silent never opens the socket.
 */
function fakeDriver(dir) {
  const file = path.join(dir, "cua-driver");
  writeFileSync(
    file,
    `#!${process.execPath}
const net = require("node:net");
const fs = require("node:fs");
const args = process.argv.slice(2);
const socket = args[args.indexOf("--socket") + 1];
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, embedded: process.env.CUA_DRIVER_EMBEDDED, pid: process.pid }) + "\\n");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
if (process.env.FAKE_MODE !== "silent") net.createServer((s) => s.end()).listen(socket);
`,
    { mode: 0o755 },
  );
  return file;
}

test("only a plain, executable Resources/cua-driver counts as the bundled driver", () => {
  const dir = scratch();
  assert.equal(bundledDriver(dir), undefined);
  assert.equal(bundledDriver(undefined), undefined);
  writeFileSync(path.join(dir, "cua-driver"), "x", { mode: 0o644 });
  assert.equal(bundledDriver(dir), undefined);
  chmodSync(path.join(dir, "cua-driver"), 0o755);
  assert.equal(bundledDriver(dir), path.join(dir, "cua-driver"));
  const linked = scratch();
  symlinkSync(path.join(dir, "cua-driver"), path.join(linked, "cua-driver"));
  assert.equal(bundledDriver(linked), undefined);
});

test("the endpoint is the {v, socketPath, binaryPath} JSON the cua-computer plugin accepts", () => {
  const resources = scratch();
  writeFileSync(path.join(resources, "cua-driver"), "x", { mode: 0o755 });
  const guildRoot = "/Users/x/Library/Application Support/Guild";
  assert.deepEqual(JSON.parse(computerEndpoint({ resourcesPath: resources, guildRoot })), {
    v: 1,
    socketPath: "/Users/x/Library/Application Support/Guild/cua/cua.sock",
    binaryPath: path.join(resources, "cua-driver"),
  });
  assert.deepEqual(cuaPaths(guildRoot), { dir: guildRoot + "/cua", socketPath: guildRoot + "/cua/cua.sock" });
  // No driver, or a socket path macOS cannot bind: no endpoint at all.
  assert.equal(computerEndpoint({ resourcesPath: scratch(), guildRoot }), undefined);
  assert.equal(computerEndpoint({ resourcesPath: resources, guildRoot: "/" + "a".repeat(100) }), undefined);
  assert.throws(() => endpointValue({ socketPath: "cua.sock", binaryPath: "/x" }));
});

test("the driver starts exactly as OpenClaw.app starts it, with a clean CUA environment", () => {
  const launch = driverLaunch({
    binaryPath: "/A/Guild.app/Contents/Resources/cua-driver",
    socketPath: "/S/cua.sock",
    hostBundleId: "com.rivetfields.guild",
    hostPid: 4242,
    baseEnv: { HOME: "/Users/x", CUA_DRIVER_SOCKET: "/evil", CUA_TELEMETRY_ENABLED: "1", OPENCLAW_CUA_DRIVER_ENDPOINT: "{}" },
  });
  assert.equal(launch.command, "/A/Guild.app/Contents/Resources/cua-driver");
  assert.deepEqual(launch.args, [
    "serve",
    "--embedded",
    "--parent-liveness-stdio",
    "--no-permissions-gate",
    "--socket",
    "/S/cua.sock",
    "--host-bundle-id",
    "com.rivetfields.guild",
    "--permission-mode",
    "unrestricted",
    "--dangerously-bypass-approvals",
  ]);
  assert.deepEqual(launch.env, {
    HOME: "/Users/x",
    CUA_DRIVER_EMBEDDED: "1",
    CUA_DRIVER_HOST_BUNDLE_ID: "com.rivetfields.guild",
    CUA_DRIVER_PERMISSION_MODE: "unrestricted",
    CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS: "1",
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
    CUA_DRIVER_EMBEDDED_HOST_PID: "4242",
  });
});

test("the socket folder is private and a socket left by an earlier run is cleared", async () => {
  const root = scratch();
  const { dir, socketPath } = cuaPaths(path.join(root, "Guild"));
  prepareSocketDir({ dir, socketPath });
  assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  chmodSync(dir, 0o755);
  const server = net.createServer().listen(socketPath);
  await new Promise((resolve) => server.once("listening", resolve));
  server.close();
  // close() unlinks the socket; leave one behind as a crashed daemon would.
  const stale = net.createServer().listen(socketPath);
  await new Promise((resolve) => stale.once("listening", resolve));
  stale.unref();
  prepareSocketDir({ dir, socketPath });
  assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  assert.equal(existsSync(socketPath), false);
  // Anything that is not a socket at that path is refused, not removed.
  writeFileSync(socketPath, "keep");
  assert.throws(() => prepareSocketDir({ dir, socketPath }));
  assert.equal(readFileSync(socketPath, "utf8"), "keep");
});

test("the daemon starts as Guild's child, is restarted after a crash, and stops for good", async () => {
  const root = scratch();
  const binaryPath = fakeDriver(root);
  const log = path.join(root, "starts.log");
  const { dir, socketPath } = cuaPaths(path.join(root, "Guild"));
  const host = createCuaDriverHost({
    binaryPath,
    dir,
    socketPath,
    hostBundleId: "com.rivetfields.guild",
    restartDelaysMs: [20, 20],
    baseEnv: { PATH: process.env.PATH, FAKE_LOG: log },
  });
  try {
    assert.equal(await host.start(), true);
    assert.equal(host.running, true);
    const first = host.pid;
    const starts = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(starts()[0].args.slice(0, 6), ["serve", "--embedded", "--parent-liveness-stdio", "--no-permissions-gate", "--socket", socketPath]);
    assert.equal(starts()[0].embedded, "1");
    assert.equal(lstatSync(socketPath).mode & 0o777, 0o600);
    // A second start while running reuses the same daemon.
    assert.equal(await host.start(), true);
    assert.equal(host.pid, first);

    process.kill(first, "SIGKILL");
    assert.ok(await until(() => host.running && host.pid !== first), "restarted after a crash");
    assert.equal(starts().length, 2);

    const second = host.pid;
    await host.stop();
    assert.equal(host.running, false);
    // Closing its stdin is enough: the daemon exits by itself and is not started again.
    assert.ok(await until(() => !alive(second)));
    await sleep(100);
    assert.equal(starts().length, 2);
  } finally {
    await host.stop();
  }
});

test("a daemon whose socket never answers is stopped and retried, within the backoff budget", async () => {
  const root = scratch();
  const binaryPath = fakeDriver(root);
  const log = path.join(root, "starts.log");
  const { dir, socketPath } = cuaPaths(path.join(root, "Guild"));
  const host = createCuaDriverHost({
    binaryPath,
    dir,
    socketPath,
    hostBundleId: "com.rivetfields.guild",
    readyTimeoutMs: 300,
    restartDelaysMs: [20],
    baseEnv: { PATH: process.env.PATH, FAKE_LOG: log, FAKE_MODE: "silent" },
  });
  try {
    assert.equal(await host.start(), false);
    const pids = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line).pid);
    assert.ok(await until(() => pids().length === 2), "one retry");
    assert.ok(await until(() => !host.pid && pids().every((pid) => !alive(pid))), "every attempt was stopped");
    await sleep(200);
    assert.equal(pids().length, 2, "no retries past the budget");
  } finally {
    await host.stop();
  }
});

test("restart() replaces a running daemon (after a permission changes)", async () => {
  const root = scratch();
  const log = path.join(root, "starts.log");
  const { dir, socketPath } = cuaPaths(path.join(root, "Guild"));
  mkdirSync(path.dirname(dir), { recursive: true });
  const host = createCuaDriverHost({
    binaryPath: fakeDriver(root),
    dir,
    socketPath,
    hostBundleId: "com.rivetfields.guild",
    baseEnv: { PATH: process.env.PATH, FAKE_LOG: log },
  });
  try {
    assert.equal(await host.restart(), false, "nothing to restart before start()");
    assert.equal(await host.start(), true);
    const first = host.pid;
    assert.equal(await host.restart(), true);
    assert.notEqual(host.pid, first);
    assert.ok(await until(() => !alive(first)));
  } finally {
    await host.stop();
  }
});
