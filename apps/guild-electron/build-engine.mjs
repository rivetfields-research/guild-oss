import { execFileSync } from "node:child_process";
// Builds the engine that Guild carries, for "On your device":
//   build-engine/engine/node/bin/node        an official Node.js runtime for the target
//                                            (node/node.exe for Windows)
//   build-engine/engine/app/node_modules/... a production install of the `openclaw` package
//   build-engine/engine/version.json         which engine this is
//   build-engine/engine/google-plan-client.json  Guild's Google client (GUILD_GOOGLE_PLAN_CLIENT_FILE)
//
// Node.js is downloaded here, at build time, from nodejs.org and checked against both the
// SHA-256 pinned below and the official SHASUMS256.txt. Nothing is downloaded on a person's
// Mac. The openclaw package is packed from a built checkout (default: ~/guild-worktrees/
// guild-release, with `dist/` built) and installed without dev dependencies. Set
// GUILD_ENGINE_COMMIT to insist on the commit the build was made from.
//
//   node build-engine.mjs [--source <built openclaw checkout> | --tarball <packed openclaw .tgz>]
//
// The target is Apple Silicon unless GUILD_TARGET_PLATFORM / GUILD_TARGET_ARCH say otherwise
// (build-target.mjs: darwin-arm64, darwin-x64, win32-x64). Build on the target's own OS: npm
// picks platform-specific optional packages for the computer it runs on.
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
import {
  buildTarget,
  DEFAULT_TARGET,
  engineSuffix,
  NODE_SHA256,
  nodeDistribution,
  prebuildFolderPattern,
} from "./build-target.mjs";
import { initialConfig } from "./engine-setup.mjs";

export const NODE_VERSION = "26.13.1";
export const NODE_DARWIN_ARM64_SHA256 = NODE_SHA256["darwin-arm64"];

const here = import.meta.dirname;
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};
const source = path.resolve(
  flag("--source", path.join(os.homedir(), "guild-worktrees", "guild-release")),
);
const prebuiltTarball = flag("--tarball") && path.resolve(flag("--tarball"));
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
async function nodeRuntime(target) {
  mkdirSync(cache, { recursive: true });
  const dist = nodeDistribution(target, NODE_VERSION);
  const archive = path.join(cache, dist.file);
  if (!existsSync(archive)) await download(dist.url, archive);
  const sums = await (
    await fetch(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`)
  ).text();
  const official = sums
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, file]) => file === dist.file)?.[0];
  const actual = await sha256(archive);
  if (official !== dist.sha256 || actual !== dist.sha256) {
    rmSync(archive, { force: true });
    throw new Error(
      `Node.js ${NODE_VERSION} checksum mismatch (official ${official}, pinned ${dist.sha256}, file ${actual})`,
    );
  }
  console.log(`Node.js ${NODE_VERSION} for ${target.platform}-${target.arch} verified (${actual})`);
  const unpacked = path.join(cache, dist.name);
  rmSync(unpacked, { recursive: true, force: true });
  // Windows' own bsdtar (System32) reads .zip; a Git for Windows tar earlier on PATH does not.
  const tar =
    process.platform === "win32"
      ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "/usr/bin/tar";
  run(tar, [dist.file.endsWith(".zip") ? "-xf" : "-xzf", archive, "-C", cache]);
  return { dir: unpacked, node: path.join(unpacked, dist.node), npmCli: path.join(unpacked, dist.npmCli), dist };
}

/** Packs the openclaw package from a built checkout, the way the release tarball is made. */
function packOpenclaw() {
  if (prebuiltTarball) {
    if (!existsSync(prebuiltTarball)) throw new Error(`${prebuiltTarball} does not exist`);
    return { tarball: prebuiltTarball };
  }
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
      env: { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}` },
    },
  );
  const tarball = path.join(packs, "openclaw-guild.tgz");
  if (!existsSync(tarball)) throw new Error("Packing produced no tarball");
  return { tarball };
}

/** The version and build commit of the installed openclaw package. */
function installedOpenclaw(packageRoot) {
  const { version } = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
  const built = JSON.parse(readFileSync(path.join(packageRoot, "dist", "build-info.json"), "utf8"));
  const head = built.commit;
  if (!/^[0-9a-f]{40}$/.test(head ?? "")) throw new Error("The openclaw package has no build commit");
  if (process.env.GUILD_ENGINE_COMMIT && process.env.GUILD_ENGINE_COMMIT !== head) {
    throw new Error(`The openclaw package was built from ${head}, not ${process.env.GUILD_ENGINE_COMMIT}`);
  }
  return { version, head };
}

const buildMetadata = /\.(map|d\.ts|d\.mts|d\.cts|tsbuildinfo)$/i;
const thirdPartyDocs = /^(README|CHANGELOG|HISTORY)(\.[a-z]+)?$/i;
const prunableDir = new Set(["__tests__", "test", "tests", ".github", "example", "examples"]);

function prune(dir, preserveMarkdown = false, prebuilds = prebuildFolderPattern(DEFAULT_TARGET)) {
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
        (path.basename(dir) === "prebuilds" && !prebuilds.test(entry.name))
      ) {
        rmSync(full, { recursive: true, force: true });
        removed++;
        continue;
      }
      removed += prune(full, keepDocs, prebuilds);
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
export function pruneGuildEngine(packageTree, target = DEFAULT_TARGET) {
  const root = path.join(packageTree, "openclaw");
  const docs = path.join(root, "docs");
  const dist = path.join(root, "dist");
  const assets = path.join(dist, "control-ui", "assets");
  // Keep personal providers and integrations configured on existing Macs.
  let removed = prune(packageTree, false, prebuildFolderPattern(target));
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

/** The environment the engine's own commands get during the build: a private home and Node on PATH. */
export function engineCommandEnv(node, home, platform = process.platform, base = process.env) {
  const env = {
    HOME: home,
    PATH: [path.dirname(node), ...(platform === "win32" ? [] : ["/usr/bin", "/bin"])].join(
      platform === "win32" ? ";" : ":",
    ),
    OPENCLAW_STATE_DIR: home,
    OPENCLAW_CONFIG_PATH: path.join(home, "openclaw.json"),
    GUILD_DESKTOP: "1",
  };
  if (platform === "win32") {
    // Windows programs need these to start at all; the profile folders point at the private home.
    Object.assign(env, {
      USERPROFILE: home,
      APPDATA: path.join(home, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(home, "AppData", "Local"),
      TEMP: base.TEMP,
      TMP: base.TMP,
      SystemRoot: base.SystemRoot,
      ComSpec: base.ComSpec,
      PATHEXT: base.PATHEXT,
    });
    env.PATH += ";" + path.join(base.SystemRoot ?? "C:\\Windows", "System32");
  }
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env;
}

/** Validate onboarding's first config with this package's own config reader. */
export function verifyPackagedWorkspaceConfig(node, entry) {
  const home = mkdtempSync(path.join(os.tmpdir(), "guild-workspace-check-"));
  try {
    const env = engineCommandEnv(node, home);
    const config = initialConfig({ port: 18789, token: "guild-package-check", workspace: path.join(home, "workspace") });
    writeFileSync(env.OPENCLAW_CONFIG_PATH, JSON.stringify(config), { mode: 0o600 });
    const report = execFileSync(node, [entry, "config", "validate", "--json"], {
      cwd: home,
      encoding: "utf8",
      timeout: 90_000,
      env,
    });
    if (JSON.parse(report).valid !== true) throw new Error("Packaged engine rejected Guild's local workspace config");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Every path under `dir` (depth first), without following links. */
function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    yield { full, entry };
    if (entry.isDirectory()) yield* walk(full);
  }
}

/**
 * node_modules/.bin holds links for package scripts, everywhere in the tree. The engine never
 * runs its own, and codesign refuses symlinks like these inside an app bundle.
 */
/**
 * Google AI sign-in needs Guild's Google `Desktop app` client. Its ID and secret stay out of the
 * public source: the build reads Google's downloaded client JSON from GUILD_GOOGLE_PLAN_CLIENT_FILE
 * and writes engine/google-plan-client.json, which the engine reads at sign-in. Without it the
 * build still works and the Google AI sign-in says it isn't set up.
 */
export function writeGooglePlanClient(engine, env = process.env) {
  const source = env.GUILD_GOOGLE_PLAN_CLIENT_FILE?.trim();
  if (!source) {
    console.warn("GUILD_GOOGLE_PLAN_CLIENT_FILE is not set: Google AI sign-in won't be available in this build.");
    return false;
  }
  const raw = JSON.parse(readFileSync(source, "utf8"));
  const record = raw?.installed ?? raw;
  if (typeof record?.client_id !== "string" || !record.client_id.trim()) {
    throw new Error(`${source} has no installed.client_id (expected Google's Desktop app client JSON).`);
  }
  const client = { client_id: record.client_id.trim() };
  if (typeof record.client_secret === "string" && record.client_secret.trim()) {
    client.client_secret = record.client_secret.trim();
  }
  writeFileSync(path.join(engine, "google-plan-client.json"), JSON.stringify(client) + "\n", { mode: 0o644 });
  return true;
}

export function removeBinFolders(dir) {
  const found = [];
  for (const { full, entry } of walk(dir)) {
    if (entry.isDirectory() && entry.name === ".bin" && path.basename(path.dirname(full)) === "node_modules") {
      found.push(full);
    }
  }
  for (const folder of found) rmSync(folder, { recursive: true, force: true });
  return found.length;
}

export function symlinksIn(dir) {
  return [...walk(dir)].filter(({ entry }) => entry.isSymbolicLink()).map(({ full }) => full);
}

function sizeOf(dir) {
  let bytes = 0;
  for (const { full, entry } of walk(dir)) if (entry.isFile()) bytes += statSync(full).size;
  return bytes;
}

async function main() {
  const target = buildTarget();
  if (target.platform !== process.platform) {
    throw new Error(`Build the ${target.platform} engine on ${target.platform} (this is ${process.platform})`);
  }
  const runtime = await nodeRuntime(target);
  const { tarball } = packOpenclaw();

  rmSync(engine, { recursive: true, force: true });
  const engineNode = path.join(engine, ...runtime.dist.enginePath.split("/"));
  mkdirSync(path.dirname(engineNode), { recursive: true });
  cpSync(runtime.node, engineNode);
  cpSync(path.join(runtime.dir, "LICENSE"), path.join(engine, "node", "LICENSE"));

  // A production install with the shipped runtime's own npm, so native addons match its ABI.
  const app = path.join(engine, "app");
  mkdirSync(app, { recursive: true });
  writeFileSync(
    path.join(app, "package.json"),
    JSON.stringify({ name: "guild-engine", private: true }, null, 2) + "\n",
  );
  const nodeBin = path.dirname(runtime.node);
  const buildPath =
    process.platform === "win32"
      ? `${nodeBin};${process.env.PATH}`
      : `${nodeBin}:/usr/bin:/bin:/usr/sbin:/sbin`;
  run(
    runtime.node,
    [
      runtime.npmCli,
      "install",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      "--install-strategy=hoisted",
      // Native parts come prebuilt for the target. Run only OpenClaw's own
      // package finalizer below.
      "--ignore-scripts",
      tarball,
    ],
    {
      cwd: app,
      env: {
        ...process.env,
        PATH: buildPath,
        npm_config_update_notifier: "false",
      },
    },
  );
  const entry = path.join(app, "node_modules", "openclaw", "openclaw.mjs");
  if (!existsSync(entry)) throw new Error("openclaw did not install");
  const packageRoot = path.dirname(entry);
  const { version, head } = installedOpenclaw(packageRoot);
  if (existsSync(path.join(packageRoot, ".openclaw-lifecycle-pending"))) {
    // Complete the trusted package's own postinstall before changing its inventory
    // or signing the app. Dependency lifecycle scripts stay disabled.
    run(runtime.node, [path.join(packageRoot, "scripts", "postinstall-bundled-plugins.mjs")], {
      cwd: packageRoot,
      env: { ...process.env, PATH: buildPath },
    });
  }
  rmSync(path.join(app, "package.json"));
  removeBinFolders(app);
  const removed = pruneGuildEngine(path.join(app, "node_modules"), target);
  verifyPackagedWorkspaceConfig(engineNode, entry);
  const links = symlinksIn(engine);
  if (links.length) throw new Error("Symlinks left in the engine (codesign refuses them):\n" + links.join("\n"));

  // Guild replaces the installed engine by version, including packaging-only changes.
  const engineVersion = `${version}-${head.slice(0, 10)}-${engineSuffix(target)}`;
  writeFileSync(
    path.join(engine, "version.json"),
    JSON.stringify(
      {
        version: engineVersion,
        openclaw: version,
        commit: head,
        node: NODE_VERSION,
        platform: target.platform,
        arch: target.arch,
        entry: "app/node_modules/openclaw/openclaw.mjs",
        nodePath: runtime.dist.enginePath,
      },
      null,
      2,
    ) + "\n",
  );
  writeGooglePlanClient(engine);
  console.log(
    `Engine ${engineVersion}: ${(sizeOf(engine) / 1e6).toFixed(0)} MB (${removed} unused files and folders pruned)`,
  );
  console.log(
    `  node ${(statSync(engineNode).size / 1e6).toFixed(0)} MB, packages ${(sizeOf(path.join(app, "node_modules")) / 1e6).toFixed(0)} MB`,
  );
}

if (import.meta.main) {
  await main();
}
