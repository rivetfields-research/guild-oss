import assert from "node:assert/strict";
import test from "node:test";
import { buildTarget, engineSuffix, nodeDistribution, prebuildFolderPattern } from "./build-target.mjs";

test("with nothing set, the build is for Apple Silicon as before", () => {
  assert.deepEqual(buildTarget({}), { platform: "darwin", arch: "arm64" });
  assert.equal(engineSuffix(buildTarget({})), "mac1");
  const node = nodeDistribution(buildTarget({}), "26.13.1");
  assert.equal(node.file, "node-v26.13.1-darwin-arm64.tar.gz");
  assert.equal(node.sha256, "aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735");
  assert.equal(node.enginePath, "node/bin/node");
});

test("Intel Mac and Windows targets name their own Node.js download and layout", () => {
  const intel = buildTarget({ GUILD_TARGET_ARCH: "x64" });
  assert.deepEqual(intel, { platform: "darwin", arch: "x64" });
  assert.equal(nodeDistribution(intel, "26.13.1").url, "https://nodejs.org/dist/v26.13.1/node-v26.13.1-darwin-x64.tar.gz");
  assert.equal(engineSuffix(intel), "mac-x64-1");

  const windows = buildTarget({ GUILD_TARGET_PLATFORM: "win32", GUILD_TARGET_ARCH: "x64" });
  const node = nodeDistribution(windows, "26.13.1");
  assert.equal(node.file, "node-v26.13.1-win-x64.zip");
  assert.equal(node.node, "node.exe");
  assert.equal(node.npmCli, "node_modules/npm/bin/npm-cli.js");
  assert.equal(node.enginePath, "node/node.exe");
  assert.equal(engineSuffix(windows), "win-x64-1");
});

test("an unknown target stops the build", () => {
  assert.throws(() => buildTarget({ GUILD_TARGET_PLATFORM: "win32" }), /win32-arm64/);
  assert.throws(() => buildTarget({ GUILD_TARGET_PLATFORM: "linux", GUILD_TARGET_ARCH: "x64" }), /Unsupported/);
});

test("prebuild folders are kept for the target's platform and architecture only", () => {
  const keeps = (target, name) => prebuildFolderPattern(target).test(name);
  const arm = { platform: "darwin", arch: "arm64" };
  const intel = { platform: "darwin", arch: "x64" };
  const windows = { platform: "win32", arch: "x64" };
  assert.ok(keeps(arm, "darwin-arm64") && keeps(arm, "darwin-x64+arm64"));
  assert.ok(!keeps(arm, "darwin-x64") && !keeps(arm, "linux-arm64"));
  assert.ok(keeps(intel, "darwin-x64") && keeps(intel, "darwin-x64+arm64"));
  assert.ok(!keeps(intel, "darwin-arm64") && !keeps(intel, "linux-x64"));
  assert.ok(keeps(windows, "win32-x64") && !keeps(windows, "win32-arm64") && !keeps(windows, "win32-ia32"));
  assert.ok(!keeps(windows, "darwin-x64") && !keeps(windows, "linux-x64"));
});
