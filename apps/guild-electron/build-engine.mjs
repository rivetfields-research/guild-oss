import { execFileSync } from "node:child_process";
// Builds the engine that Guild for Mac carries, for "On your device":
//   build-engine/engine/node/bin/node        an official Node.js runtime for darwin-arm64
//   build-engine/engine/app/node_modules/... a production install of the `openclaw` package
//   build-engine/engine/version.json         which engine this is
//
// Node.js is downloaded here, at build time, from nodejs.org and checked against both the
// SHA-256 pinned below and the official SHASUMS256.txt. Nothing is downloaded on a person's
// Mac. The openclaw package is packed from a built checkout (default: ~/guild-worktrees/
// guild-release, with `dist/` built) and installed without dev dependencies. Set
// GUILD_ENGINE_COMMIT to insist on the commit the build was made from.
//
//   node build-engine.mjs [--source <built openclaw checkout>]
//
// package-mac.mjs then copies build-engine/engine into Guild.app/Contents/Resources/engine
// and signs every Mach-O file in it.
import { createHash } from "node:crypto";
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { initialConfig } from "./engine-setup.mjs";

export const NODE_VERSION = "26.13.1";
// From https://nodejs.org/dist/v26.13.1/SHASUMS256.txt
export const NODE_DARWIN_ARM64_SHA256 =
  "aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735";

const here = import.meta.dirname;
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};
const source = path.resolve(
  flag("--source", path.join(os.homedir(), "guild-worktrees", "guild-release")),
);
const out = path.join(here, "build-engine");
const cache = path.join(out, "cache");
const engine = path.join(out, "engine");

const run = (command, argv, options = {}) =>
  execFileSync(command, argv, { stdio: ["ignore", "inherit", "inherit"], ...options });
const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });

async function download(url, file) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

/** Downloads (or reuses) the pinned Node.js archive and proves it is the official one. */
async function nodeRuntime() {
  mkdirSync(cache, { recursive: true });
  const name = `node-v${NODE_VERSION}-darwin-arm64`;
  const archive = path.join(cache, `${name}.tar.gz`);
  if (!existsSync(archive))
    await download(`https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.gz`, archive);
  const sums = await (
    await fetch(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`)
  ).text();
  const official = sums
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, file]) => file === `${name}.tar.gz`)?.[0];
  const actual = await sha256(archive);
  if (official !== NODE_DARWIN_ARM64_SHA256 || actual !== NODE_DARWIN_ARM64_SHA256) {
    rmSync(archive, { force: true });
    throw new Error(
      `Node.js ${NODE_VERSION} checksum mismatch (official ${official}, pinned ${NODE_DARWIN_ARM64_SHA256}, file ${actual})`,
    );
  }
  console.log(`Node.js ${NODE_VERSION} verified (${actual})`);
  const unpacked = path.join(cache, name);
  rmSync(unpacked, { recursive: true, force: true });
  run("/usr/bin/tar", ["-xzf", archive, "-C", cache]);
  return unpacked;
}

/** Packs the openclaw package from a built checkout, the way the release tarball is made. */
function packOpenclaw() {
  for (const required of ["dist/entry.js", "dist/control-ui/index.html", "openclaw.mjs"]) {
    if (!existsSync(path.join(source, required)))
      throw new Error(`${source} is not built (${required} missing)`);
  }
  // The build records the commit it was made from; the engine is named after it.
  const built = JSON.parse(readFileSync(path.join(source, "dist", "build-info.json"), "utf8"));
  const head = built.commit;
  if (!/^[0-9a-f]{40}$/.test(head ?? "")) throw new Error(`dist in ${source} has no build commit`);
  if (process.env.GUILD_ENGINE_COMMIT && process.env.GUILD_ENGINE_COMMIT !== head) {
    throw new Error(
      `dist in ${source} was built from ${head}, not ${process.env.GUILD_ENGINE_COMMIT}`,
    );
  }
  const packs = path.join(out, "pack");
  rmSync(packs, { recursive: true, force: true });
  mkdirSync(packs, { recursive: true });
  run(
    process.execPath,
    [
      "scripts/package-openclaw-for-docker.mjs",
      "--allow-unreleased-changelog",
      "--skip-build",
      "--output-dir",
      packs,
      "--output-name",
      "openclaw-guild.tgz",
    ],
    {
      cwd: source,
      env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` },
    },
  );
  const tarball = path.join(packs, "openclaw-guild.tgz");
  if (!existsSync(tarball)) throw new Error("Packing produced no tarball");
  const version = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8")).version;
  return { tarball, version, head };
}

const buildMetadata = /\.(map|d\.ts|d\.mts|d\.cts|tsbuildinfo)$/i;
const thirdPartyDocs = /^(README|CHANGELOG|HISTORY)(\.[a-z]+)?$/i;
const prunableDir = new Set(["__tests__", "test", "tests", ".github", "example", "examples"]);

function prune(dir, preserveMarkdown = false) {
  let removed = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const isPackageRoot = path.basename(dir) === "node_modules";
      const keepDocs = isPackageRoot
        ? entry.name === "openclaw" || entry.name === "@openclaw"
        : preserveMarkdown;
      if (
        (!keepDocs && prunableDir.has(entry.name)) ||
        (path.basename(dir) === "prebuilds" &&
          !/^darwin-(?:[a-z0-9]+\+)*arm64(?:\+[a-z0-9]+)*$/u.test(entry.name))
      ) {
        rmSync(full, { recursive: true, force: true });
        removed++;
        continue;
      }
      removed += prune(full, keepDocs);
    } else if (
      buildMetadata.test(entry.name) ||
      (!preserveMarkdown && thirdPartyDocs.test(entry.name))
    ) {
      rmSync(full, { force: true });
      removed++;
    }
  }
  return removed;
}

function pruneDirectory(dir, shouldRemove) {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!shouldRemove(entry)) continue;
    rmSync(path.join(dir, entry.name), { recursive: entry.isDirectory(), force: true });
    removed++;
  }
  return removed;
}

function trimDistInventories(packageRoot) {
  for (const name of ["postinstall-inventory.json", "postinstall-content-inventory.json"]) {
    const file = path.join(packageRoot, "dist", name);
    if (!existsSync(file)) continue;
    const inventory = JSON.parse(readFileSync(file, "utf8"));
    const retained = inventory.filter((entry) =>
      existsSync(path.join(packageRoot, typeof entry === "string" ? entry : entry.path)),
    );
    if (retained.length !== inventory.length) {
      writeFileSync(file, JSON.stringify(retained, null, 2) + "\n");
    }
  }
}

/** Trim the private production install after OpenClaw's package lifecycle has completed. */
export function pruneGuildEngine(packageTree) {
  const root = path.join(packageTree, "openclaw");
  const docs = path.join(root, "docs");
  const dist = path.join(root, "dist");
  const assets = path.join(dist, "control-ui", "assets");
  // Keep personal providers and integrations configured on existing Macs.
  let removed = prune(packageTree);
  for (const extensions of [path.join(dist, "extensions"), path.join(root, "dist-runtime", "extensions"), path.join(root, "extensions")]) {
    removed += pruneDirectory(extensions, (entry) => entry.name === "guild-customer");
  }
  removed += pruneDirectory(path.join(packageTree, "@guild"), (entry) => entry.name === "account-service");
  // Keep the templates used to create agent workspaces. The engine can fall back
  // to its online reference when the local documentation index is absent.
  removed += pruneDirectory(docs, (entry) => entry.name !== "reference");
  removed += pruneDirectory(path.join(docs, "reference"), (entry) => entry.name !== "templates");
  // The local HTTP server serves the original when precompressed copies are absent.
  removed += pruneDirectory(
    assets,
    (entry) =>
      entry.isFile() &&
      /\.(?:br|gz)$/u.test(entry.name) &&
      existsSync(path.join(assets, entry.name.slice(0, -3))),
  );
  // On macOS the plugin connects to the app's CUA daemon over its socket.
  // The SDK's separate native binary serves a different launch path.
  removed += pruneDirectory(
    path.join(packageTree, "@trycua"),
    (entry) => entry.name === "cua-driver-darwin-arm64",
  );
  trimDistInventories(root);
  return removed;
}

/** Validate Mac onboarding's first config with this package's own config reader. */
export function verifyPackagedWorkspaceConfig(node, entry) {
  const home = mkdtempSync(path.join(os.tmpdir(), "guild-workspace-check-"));
  try {
    const file = path.join(home, "openclaw.json");
    const config = initialConfig({ port: 18789, token: "guild-package-check", workspace: path.join(home, "workspace") });
    writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
    const report = execFileSync(node, [entry, "config", "validate", "--json"], {
      cwd: home,
      encoding: "utf8",
      timeout: 90_000,
      env: {
        HOME: home,
        PATH: path.dirname(node) + ":/usr/bin:/bin",
        OPENCLAW_STATE_DIR: home,
        OPENCLAW_CONFIG_PATH: file,
        GUILD_DESKTOP: "1",
      },
    });
    if (JSON.parse(report).valid !== true) throw new Error("Packaged engine rejected Guild's local workspace config");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function sizeOf(dir) {
  return (
    Number(execFileSync("/usr/bin/du", ["-sk", dir], { encoding: "utf8" }).split(/\s+/)[0]) * 1024
  );
}

async function main() {
  const nodeDir = await nodeRuntime();
  const { tarball, version, head } = packOpenclaw();

  rmSync(engine, { recursive: true, force: true });
  mkdirSync(path.join(engine, "node", "bin"), { recursive: true });
  cpSync(path.join(nodeDir, "bin", "node"), path.join(engine, "node", "bin", "node"));
  cpSync(path.join(nodeDir, "LICENSE"), path.join(engine, "node", "LICENSE"));

  // A production install with the shipped runtime's own npm, so native addons match its ABI.
  const app = path.join(engine, "app");
  mkdirSync(app, { recursive: true });
  writeFileSync(
    path.join(app, "package.json"),
    JSON.stringify({ name: "guild-engine", private: true }, null, 2) + "\n",
  );
  const nodeBin = path.join(nodeDir, "bin");
  run(
    path.join(nodeBin, "node"),
    [
      path.join(nodeDir, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
      "install",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      "--install-strategy=hoisted",
      // Native parts come prebuilt for darwin-arm64. Run only OpenClaw's own
      // package finalizer below.
      "--ignore-scripts",
      tarball,
    ],
    {
      cwd: app,
      env: {
        ...process.env,
        PATH: `${nodeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        npm_config_update_notifier: "false",
      },
    },
  );
  const entry = path.join(app, "node_modules", "openclaw", "openclaw.mjs");
  if (!existsSync(entry)) throw new Error("openclaw did not install");
  const packageRoot = path.dirname(entry);
  if (existsSync(path.join(packageRoot, ".openclaw-lifecycle-pending"))) {
    // Complete the trusted package's own postinstall before changing its inventory
    // or signing the app. Dependency lifecycle scripts stay disabled.
    run(
      path.join(nodeBin, "node"),
      [path.join(packageRoot, "scripts", "postinstall-bundled-plugins.mjs")],
      {
        cwd: packageRoot,
        env: { ...process.env, PATH: `${nodeBin}:/usr/bin:/bin:/usr/sbin:/sbin` },
      },
    );
  }
  rmSync(path.join(app, "package.json"));
  // node_modules/.bin holds symlinks for package scripts, everywhere in the tree. The engine
  // never runs its own, and codesign refuses symlinks like these inside an app bundle.
  execFileSync("/usr/bin/find", [
    app,
    "-type",
    "d",
    "-name",
    ".bin",
    "-path",
    "*/node_modules/.bin",
    "-prune",
    "-exec",
    "rm",
    "-rf",
    "{}",
    "+",
  ]);
  const removed = pruneGuildEngine(path.join(app, "node_modules"));
  verifyPackagedWorkspaceConfig(path.join(engine, "node", "bin", "node"), entry);
  const links = execFileSync("/usr/bin/find", [engine, "-type", "l"], { encoding: "utf8" }).trim();
  if (links) throw new Error("Symlinks left in the engine (codesign refuses them):\n" + links);

  // Guild replaces the installed engine by version, including packaging-only changes.
  const engineVersion = `${version}-${head.slice(0, 10)}-mac1`;
  writeFileSync(
    path.join(engine, "version.json"),
    JSON.stringify(
      {
        version: engineVersion,
        openclaw: version,
        commit: head,
        node: NODE_VERSION,
        entry: "app/node_modules/openclaw/openclaw.mjs",
        nodePath: "node/bin/node",
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    `Engine ${engineVersion}: ${(sizeOf(engine) / 1e6).toFixed(0)} MB (${removed} unused files and folders pruned)`,
  );
  console.log(
    `  node ${(statSync(path.join(engine, "node", "bin", "node")).size / 1e6).toFixed(0)} MB, packages ${(sizeOf(path.join(app, "node_modules")) / 1e6).toFixed(0)} MB`,
  );
}

if (import.meta.main) {
  await main();
}
