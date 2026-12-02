import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  claimLocalWorkspace,
  ensureLocalGateway,
  isLocalGatewayUp,
  isLocalWorkspaceURL,
  readLocalGateway,
  readLocalWorkspace,
} from "./local-workspace.mjs";

function folder() {
  return mkdtempSync(path.join(tmpdir(), "guild-local-"));
}
function write(file, value, mode = 0o600) {
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { mode });
  chmodSync(file, mode);
  return file;
}

test("no pointer file means no local workspace", () => {
  assert.equal(readLocalWorkspace(path.join(folder(), "local-workspace.json")), undefined);
});

test("a pointer others can change, a symlink, or a relative path is ignored", () => {
  const dir = folder();
  const loose = write(path.join(dir, "loose.json"), { configPath: "/tmp/openclaw.json" }, 0o666);
  assert.equal(readLocalWorkspace(loose), undefined);
  const real = write(path.join(dir, "real.json"), { configPath: "/tmp/openclaw.json" });
  symlinkSync(real, path.join(dir, "link.json"));
  assert.equal(readLocalWorkspace(path.join(dir, "link.json")), undefined);
  const relative = write(path.join(dir, "relative.json"), { configPath: "openclaw.json" });
  assert.equal(readLocalWorkspace(relative), undefined);
  assert.deepEqual(readLocalWorkspace(real), {
    pointerFile: real,
    configPath: "/tmp/openclaw.json",
    start: undefined,
    ownerUserId: undefined,
  });
});

test("only a loopback Gateway is accepted, and the token comes from the owner's config", () => {
  const dir = folder();
  const good = write(path.join(dir, "good.json"), {
    gateway: { port: 19091, bind: "loopback", auth: { mode: "token", token: "t".repeat(64) } },
  });
  assert.deepEqual(readLocalGateway(good), {
    origin: "http://127.0.0.1:19091",
    token: "t".repeat(64),
  });
  const lan = write(path.join(dir, "lan.json"), { gateway: { port: 19091, bind: "lan" } });
  assert.equal(readLocalGateway(lan), undefined);
  const badPort = write(path.join(dir, "port.json"), { gateway: { port: "19091" } });
  assert.equal(readLocalGateway(badPort), undefined);
  const noToken = write(path.join(dir, "none.json"), {
    gateway: { port: 19091, auth: { mode: "none" } },
  });
  assert.deepEqual(readLocalGateway(noToken), {
    origin: "http://127.0.0.1:19091",
    token: undefined,
  });
});

test("a legacy workspace pointer changes only its owner ID", () => {
  const dir = folder();
  const file = write(path.join(dir, "local-workspace.json"), {
    configPath: "/tmp/openclaw.json",
    start: "/tmp/start.sh",
    ownerUserId: "legacy-id",
  });
  claimLocalWorkspace(readLocalWorkspace(file), "local-fixture");
  assert.deepEqual(readLocalWorkspace(file), {
    pointerFile: file,
    configPath: "/tmp/openclaw.json",
    start: "/tmp/start.sh",
    ownerUserId: "local-fixture",
  });
});

test("workspace addresses must be exactly the local origin", () => {
  const origin = "http://127.0.0.1:19091";
  assert.equal(isLocalWorkspaceURL("http://127.0.0.1:19091/chat/main", origin), true);
  assert.equal(isLocalWorkspaceURL("http://127.0.0.1:19092/chat", origin), false);
  assert.equal(isLocalWorkspaceURL("http://user@127.0.0.1:19091/chat", origin), false);
  assert.equal(isLocalWorkspaceURL("https://guild.rivetfields.com/app", origin), false);
  assert.equal(isLocalWorkspaceURL("not a url", origin), false);
});

test("a running Gateway is found; a stopped one with no launcher is reported as down", async () => {
  const server = http.createServer((request, response) => {
    response.statusCode = request.url === "/healthz" ? 200 : 404;
    response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  assert.equal(await isLocalGatewayUp(origin), true);
  assert.equal(await ensureLocalGateway({ start: undefined }, origin), true);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await isLocalGatewayUp(origin, 500), false);
  assert.equal(await ensureLocalGateway({ start: undefined }, origin), false);
});

test("a started Gateway is noticed within moments, not on a 1.5 s beat", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "guild-launch-"));
  const start = path.join(directory, "start.sh");
  writeFileSync(start, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const server = http.createServer((request, response) => {
    response.statusCode = request.url === "/healthz" ? 200 : 404;
    response.end();
  });
  // Reserve a port, then answer on it 300 ms after the launcher runs, like an engine starting.
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const began = Date.now();
  try {
    const up = ensureLocalGateway({ start }, origin, {
      onStarting: () => setTimeout(() => server.listen(port, "127.0.0.1"), 300),
    });
    assert.equal(await up, true);
    // The old poll could not answer before 1.5 s.
    assert.ok(Date.now() - began < 1_400, `took ${Date.now() - began} ms`);
  } finally {
    await new Promise((resolve) => (server.listening ? server.close(resolve) : resolve()));
  }
});

function launcherFixture(t, script, statuses) {
  const directory = folder();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const start = write(path.join(directory, "start.sh"), script, 0o700);
  let probes = 0;
  t.mock.method(http, "get", (url, _options, reply) => {
    assert.equal(url, "http://127.0.0.1:19091/healthz");
    const statusCode = statuses[Math.min(probes++, statuses.length - 1)];
    queueMicrotask(() => reply({ statusCode, destroy() {} }));
    return new EventEmitter();
  });
  return (waitMs = 4_000) => ensureLocalGateway({ start }, "http://127.0.0.1:19091", { waitMs });
}

for (const [label, script] of [
  ["missing interpreter", "#!/guild-no-such-interpreter\n"],
  ["nonzero exit", "#!/bin/sh\nexit 72\n"],
  ["signal", "#!/bin/sh\nkill -TERM $$\n"],
]) {
  test(`a failed launcher returns promptly after a negative health check (${label})`, async (t) => {
    const launch = launcherFixture(t, script, [503]);
    const began = performance.now();
    assert.equal(await launch(), false);
    assert.ok(performance.now() - began < 2_000);
  });
}

test("a successful handoff waits for the background gateway to become healthy", async (t) => {
  const launch = launcherFixture(t, "#!/bin/sh\nexit 0\n", [503, 503, 200]);
  assert.equal(await launch(), true);
});

test("a healthy gateway wins even when our launcher exits unsuccessfully", async (t) => {
  const launch = launcherFixture(t, "#!/bin/sh\nexit 72\n", [503, 200]);
  assert.equal(await launch(), true);
});

test("a successful handoff stops waiting at the deadline if the gateway stays unhealthy", async (t) => {
  const launch = launcherFixture(t, "#!/bin/sh\nexit 0\n", [503]);
  const began = performance.now();
  assert.equal(await launch(80), false);
  assert.ok(performance.now() - began < 1_000);
});
