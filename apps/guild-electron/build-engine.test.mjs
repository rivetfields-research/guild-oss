import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  engineCommandEnv,
  pruneGuildEngine,
  removeBinFolders,
  symlinksIn,
  writeGooglePlanClient,
} from "./build-engine.mjs";
import { initialConfig } from "./engine-setup.mjs";

function packageFixture(t, files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "guild-engine-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  return root;
}

test("the Mac engine retains runtime assets and removes development and duplicate payloads", (t) => {
  const keep = [
    "openclaw/openclaw.mjs",
    "openclaw/docs/reference/templates/AGENTS.md",
    "openclaw/skills/browser/SKILL.md",
    "openclaw/dist/control-ui/assets/desktop.js",
    "openclaw/dist/control-ui/assets/standalone.gz",
    "openclaw/dist/worker-artifacts/worker.tar.gz",
    "@openclaw/fs-safe/prebuilds/darwin-arm64/fs-safe.node",
    "addon/prebuilds/darwin-x64+arm64/addon.node",
    "playwright-core/LICENSE",
    "playwright-core/lib/index.js",
    "@trycua/cua-driver/package.json",
  ];
  const drop = [
    "openclaw/docs/docs.json",
    "openclaw/docs/reference/cli.md",
    "openclaw/dist/plugin-sdk/browser.d.ts",
    "openclaw/dist/control-ui/assets/desktop.js.br",
    "openclaw/dist/control-ui/assets/desktop.js.gz",
    "@openclaw/fs-safe/prebuilds/darwin-x64/fs-safe.node",
    "@openclaw/fs-safe/prebuilds/linux-arm64/fs-safe.node",
    "playwright-core/lib/index.js.map",
    "playwright-core/README.md",
    "playwright-core/tests/fixture.js",
    "@trycua/cua-driver-darwin-arm64/libcua_driver_sdk.dylib",
  ];
  const keptDist = "dist/control-ui/assets/desktop.js";
  const droppedDist = "dist/control-ui/assets/desktop.js.gz";
  const contentEntry = { path: keptDist, size: 0, sha256: "a".repeat(64), mode: 0o644 };
  const root = packageFixture(t, {
    ...Object.fromEntries([...keep, ...drop].map((name) => [name, ""])),
    "openclaw/dist/postinstall-inventory.json": JSON.stringify([keptDist, droppedDist]),
    "openclaw/dist/postinstall-content-inventory.json": JSON.stringify([
      contentEntry,
      { ...contentEntry, path: droppedDist },
    ]),
  });

  pruneGuildEngine(root);

  for (const name of keep) assert.ok(existsSync(path.join(root, name)), name);
  for (const name of drop) assert.ok(!existsSync(path.join(root, name)), name);
  const readInventory = (name) =>
    JSON.parse(readFileSync(path.join(root, "openclaw", "dist", name), "utf8"));
  assert.deepEqual(readInventory("postinstall-inventory.json"), [keptDist]);
  assert.deepEqual(readInventory("postinstall-content-inventory.json"), [contentEntry]);
});

test("the Mac engine preserves optional integrations configured by an existing workspace", (t) => {
  const files = ["imap", "telegram", "device-pair", "future-integration"].flatMap((name) =>
    ["openclaw.plugin.json", "index.js"].map((file) => `openclaw/dist/extensions/${name}/${file}`),
  );
  const root = packageFixture(t, Object.fromEntries(files.map((name) => [name, "content"])));
  pruneGuildEngine(root);
  for (const name of files) assert.equal(readFileSync(path.join(root, name), "utf8"), "content", name);
});

test("the Mac engine keeps personal model and voice plugins and removes the hosted customer workspace", (t) => {
  const personal = ["openai", "anthropic", "microsoft", "ollama", "tts-local-cli", "elevenlabs"];
  const keep = personal.map((name) => `openclaw/dist/extensions/${name}/openclaw.plugin.json`);
  const drop = [
    "openclaw/dist/extensions/guild-customer/openclaw.plugin.json",
    "openclaw/dist/extensions/guild-customer/index.js",
    "openclaw/dist-runtime/extensions/guild-customer/index.js",
    "openclaw/extensions/guild-customer/openclaw.plugin.json",
    "@guild/account-service/package.json",
  ];
  const inventory = "openclaw/dist/postinstall-inventory.json";
  const root = packageFixture(t, {
    ...Object.fromEntries([...keep, ...drop].map((name) => [name, ""])),
    [inventory]: JSON.stringify([...keep, ...drop].filter((name) => name.startsWith("openclaw/dist/")).map((name) => name.slice(9))),
  });
  pruneGuildEngine(root);
  for (const name of keep) assert.ok(existsSync(path.join(root, name)), name);
  for (const name of drop) assert.ok(!existsSync(path.join(root, name)), name);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, inventory), "utf8")), keep.map((name) => name.slice(9)));
});

test("the Mac engine keeps every plugin a new Guild workspace turns on", (t) => {
  const config = initialConfig({ port: 18789, token: "guild-package-check", workspace: "/tmp/guild-workspace" });
  const configured = Object.keys(config.plugins?.entries ?? {});
  assert.ok(configured.length > 0);
  const files = configured.flatMap((name) =>
    ["openclaw.plugin.json", "index.js"].map((file) => `openclaw/dist/extensions/${name}/${file}`),
  );
  const root = packageFixture(t, Object.fromEntries(files.map((name) => [name, "content"])));
  pruneGuildEngine(root);
  for (const name of files) assert.ok(existsSync(path.join(root, name)), name);
});

test("a Windows engine keeps Windows prebuilds and drops the Mac ones", (t) => {
  const root = packageFixture(t, {
    "addon/prebuilds/win32-x64/addon.node": "",
    "addon/prebuilds/darwin-arm64/addon.node": "",
    "addon/prebuilds/darwin-x64+arm64/addon.node": "",
  });
  pruneGuildEngine(root, { platform: "win32", arch: "x64" });
  assert.ok(existsSync(path.join(root, "addon/prebuilds/win32-x64/addon.node")));
  assert.ok(!existsSync(path.join(root, "addon/prebuilds/darwin-arm64")));
  assert.ok(!existsSync(path.join(root, "addon/prebuilds/darwin-x64+arm64")));
});

test("node_modules/.bin folders are removed and no links are left", (t) => {
  const root = packageFixture(t, {
    "node_modules/.bin/tool": "",
    "node_modules/a/node_modules/.bin/tool": "",
    "node_modules/a/bin/keep": "",
    "node_modules/a/.bin/keep": "",
  });
  assert.equal(removeBinFolders(root), 2);
  assert.ok(!existsSync(path.join(root, "node_modules/.bin")));
  assert.ok(!existsSync(path.join(root, "node_modules/a/node_modules/.bin")));
  assert.ok(existsSync(path.join(root, "node_modules/a/bin/keep")));
  assert.ok(existsSync(path.join(root, "node_modules/a/.bin/keep")));
  assert.deepEqual(symlinksIn(root), []);
});

test("engine commands on Windows get the variables Windows programs need", () => {
  const env = engineCommandEnv("C:\\e\\node\\node.exe", "C:\\t\\home", "win32", {
    SystemRoot: "C:\\Windows",
    TEMP: "C:\\t",
    TMP: "C:\\t",
  });
  assert.equal(env.USERPROFILE, "C:\\t\\home");
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.ok(env.PATH.includes(";"));
  assert.ok(!env.PATH.includes("/usr/bin"));
  const mac = engineCommandEnv("/e/node/bin/node", "/t/home", "darwin", {});
  assert.equal(mac.PATH, "/e/node/bin:/usr/bin:/bin");
  assert.equal(mac.USERPROFILE, undefined);
});

test("the build writes Guild's Google client beside the engine, only from a private file", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "guild-google-client-"));
  const engine = path.join(dir, "engine");
  mkdirSync(engine);
  const downloaded = path.join(dir, "client_secret_fixture.json");
  writeFileSync(
    downloaded,
    JSON.stringify({ installed: { client_id: " id.apps.googleusercontent.com ", client_secret: "s", project_id: "p" } }),
  );
  try {
    assert.equal(writeGooglePlanClient(engine, {}), false);
    assert.equal(existsSync(path.join(engine, "google-plan-client.json")), false);

    assert.equal(writeGooglePlanClient(engine, { GUILD_GOOGLE_PLAN_CLIENT_FILE: downloaded }), true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(engine, "google-plan-client.json"), "utf8")), {
      client_id: "id.apps.googleusercontent.com",
      client_secret: "s",
    });

    writeFileSync(downloaded, JSON.stringify({ web: { client_id: "x" } }));
    assert.throws(() => writeGooglePlanClient(engine, { GUILD_GOOGLE_PLAN_CLIENT_FILE: downloaded }), /installed\.client_id/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
