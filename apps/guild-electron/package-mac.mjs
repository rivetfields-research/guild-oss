// Builds Guild.app for Apple Silicon into ./out (or for Intel Macs with GUILD_TARGET_ARCH=x64;
// the engine must have been built for the same target). With GUILD_MAC_SIGN_IDENTITY set to a
// "Developer ID Application: ..." identity the app is signed for distribution (hardened
// runtime); without it the app gets a local signature that only runs on this Mac.
//
// The engine for "On your device" (build-engine/engine, made by build-engine.mjs) goes into
// Contents/Resources/engine. Every Mach-O file in it (Node.js, native add-ons, helper tools)
// is signed here first, with the same identity and the hardened runtime; Node.js also gets
// entitlements.engine.plist (JIT). @electron/osx-sign then signs the app itself and seals
// the engine as resources, without touching the engine's files again.
//
// Computer control: the pinned, checksum-verified CUA driver (scripts/stage-cua-driver-macos.sh,
// the same one OpenClaw.app ships) goes into Contents/Resources/cua-driver, thinned to the
// target's architecture.
// It is signed on its own with the hardened runtime and no entitlements.
// The app starts it as its own child at run time (computer-control.mjs).
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { sign } from "@electron/osx-sign";
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { releaseUpdateSettings, UPDATE_SETTINGS_FILE } from "./app-updates.mjs";
import { buildTarget } from "./build-target.mjs";
import { checkEngineTarget, packagedFilesIgnore } from "./package-shared.mjs";

const target = buildTarget();
if (target.platform !== "darwin") throw new Error("package-mac.mjs builds the Mac app; use package-win.mjs for Windows");
const appDirectory = import.meta.dirname;
const engineDirectory = path.join(appDirectory, "build-engine", "engine");
// The published update feed carries the Apple Silicon build only. Other builds point
// Check for Updates… at the releases page and never install an update themselves.
const { feedUrl: _feed, ...releasesOnly } = releaseUpdateSettings();
const updateSettings = target.arch === "arm64" ? releaseUpdateSettings() : releasesOnly;
const updateSettingsPath = path.join(appDirectory, "build-engine", UPDATE_SETTINGS_FILE);
if (!existsSync(path.join(engineDirectory, "version.json")) && process.env.GUILD_ALLOW_NO_ENGINE !== "1") {
  throw new Error("No engine to bundle. Run `node build-engine.mjs` first (or set GUILD_ALLOW_NO_ENGINE=1).");
}
checkEngineTarget(engineDirectory, target);
// Staged outside the app folder's packaged files; the stage script downloads only on a cache miss
// and always checks the pinned SHA-256 and that the binary is universal.
const driverStage = path.join(appDirectory, "build-engine", "cua-driver");
const stagedDriver = path.join(driverStage, "cua-driver");
if (process.env.GUILD_ALLOW_NO_CUA_DRIVER === "1") {
  rmSync(driverStage, { recursive: true, force: true });
} else {
  mkdirSync(driverStage, { recursive: true });
  execFileSync(path.resolve(appDirectory, "..", "..", "scripts", "stage-cua-driver-macos.sh"), [stagedDriver], {
    stdio: "inherit",
    // The stage script reads the pin with `node`; use the one running this build.
    env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + (process.env.PATH ?? "") },
  });
}
mkdirSync(path.dirname(updateSettingsPath), { recursive: true });
writeFileSync(updateSettingsPath, JSON.stringify(updateSettings) + "\n");
const [bundleDirectory] = await packager({
  dir: appDirectory,
  out: path.resolve(appDirectory, "out"),
  overwrite: true,
  name: "Guild",
  executableName: "Guild",
  platform: "darwin",
  arch: target.arch,
  electronVersion: "45.3.4",
  appBundleId: "com.rivetfields.guild",
  appCategoryType: "public.app-category.productivity",
  icon: path.join(appDirectory, "build", "Guild.icns"),
  extendInfo: {
    NSMicrophoneUsageDescription: "Guild uses the microphone when you talk to a worker.",
  },
  asar: true,
  prune: true,
  extraResource: [
    updateSettingsPath,
    ...(existsSync(engineDirectory) ? [engineDirectory] : []),
    ...(existsSync(stagedDriver) ? [stagedDriver] : []),
  ],
  ignore: packagedFilesIgnore,
});
const app = path.join(bundleDirectory, "Guild.app");

// The packaged app only runs its own sealed code: no "run as Node", no Node options from the
// environment, no inspector flags, and nothing loaded from outside the app archive.
await flipFuses(app, {
  version: FuseVersion.V1,
  resetAdHocDarwinSignature: false,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
});

const MACHO_MAGIC = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);
function isMachO(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(8);
    if (readSync(fd, head, 0, 8, 0) < 8) return false;
    const magic = head.readUInt32BE(0);
    if (!MACHO_MAGIC.has(magic)) return false;
    // 0xcafebabe is also a Java class file; a fat Mach-O has only a few architectures.
    if (magic === 0xcafebabe || magic === 0xbebafeca) {
      const count = magic === 0xcafebabe ? head.readUInt32BE(4) : head.readUInt32LE(4);
      return count > 0 && count < 20;
    }
    return true;
  } finally {
    closeSync(fd);
  }
}
function machOFiles(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) machOFiles(full, found);
    else if (entry.isFile() && statSync(full).size >= 4096 && isMachO(full)) found.push(full);
  }
  return found;
}

const identity = process.env.GUILD_MAC_SIGN_IDENTITY;
const bundledEngine = path.join(app, "Contents", "Resources", "engine");
if (existsSync(bundledEngine)) {
  const node = path.join(bundledEngine, "node", "bin", "node");
  // Keep exported symbols used by native add-ons. Strip the bundled copy only,
  // before the existing signing pass replaces its signature.
  execFileSync("/usr/bin/strip", ["-x", node]);
  const files = machOFiles(bundledEngine);
  // Libraries first, the Node.js executable last.
  files.sort((a, b) => Number(a === node) - Number(b === node));
  for (const file of files) {
    const argv = ["--force", "--sign", identity ?? "-"];
    if (identity) argv.push("--timestamp", "--options", "runtime");
    if (file === node) argv.push("--entitlements", path.join(appDirectory, "entitlements.engine.plist"));
    execFileSync("/usr/bin/codesign", [...argv, file]);
  }
  console.log(`Signed ${files.length} Mach-O files in the engine`);
}

const bundledDriver = path.join(app, "Contents", "Resources", "cua-driver");
if (existsSync(bundledDriver)) {
  const info = lstatSync(bundledDriver);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Resources/cua-driver must be a plain file");
  // The staging script verified the upstream universal archive. Guild ships one architecture.
  const lipoArch = target.arch === "x64" ? "x86_64" : target.arch;
  execFileSync("/usr/bin/lipo", [bundledDriver, "-thin", lipoArch, "-output", bundledDriver]);
  const argv = ["--force", "--sign", identity ?? "-"];
  if (identity) argv.push("--timestamp", "--options", "runtime");
  execFileSync("/usr/bin/codesign", [...argv, bundledDriver]);
  console.log("Signed the CUA driver");
}

if (identity) {
  const entitlements = path.join(appDirectory, "entitlements.mac.plist");
  await sign({
    app,
    platform: "darwin",
    identity,
    strictVerify: true,
    // The engine's files are signed above; the app's signature seals them as resources.
    ignore: (file) => file.startsWith(bundledEngine + path.sep) || file === bundledDriver,
    optionsForFile: () => ({ hardenedRuntime: true, entitlements }),
  });
} else {
  execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app]);
}
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
for (const file of existsSync(bundledEngine) ? machOFiles(bundledEngine) : []) {
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", file]);
}
if (existsSync(bundledDriver)) {
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", bundledDriver]);
  execFileSync(bundledDriver, ["--version"], { stdio: "inherit" });
}
console.log(app);
