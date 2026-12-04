// Builds Guild for Windows (x64) into ./out/Guild-win32-x64 and zips that folder as
// ./out/Guild-<version>-win32-x64.zip. Run it on Windows after
// `GUILD_TARGET_PLATFORM=win32 GUILD_TARGET_ARCH=x64 node build-engine.mjs ...`.
//
// Unsigned, with no installer and no automatic updates: a build for trying Guild on a PC.
// Computer control (the CUA driver) is macOS-only and is not included.
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { releaseUpdateSettings, UPDATE_SETTINGS_FILE } from "./app-updates.mjs";
import { buildTarget } from "./build-target.mjs";
import { checkEngineTarget, packagedFilesIgnore } from "./package-shared.mjs";

const target = buildTarget({ GUILD_TARGET_PLATFORM: "win32", ...process.env });
if (target.platform !== "win32") throw new Error("package-win.mjs builds the Windows app; use package-mac.mjs for macOS");
if (process.platform !== "win32") throw new Error("Package the Windows app on Windows");

const appDirectory = import.meta.dirname;
const engineDirectory = path.join(appDirectory, "build-engine", "engine");
if (!existsSync(path.join(engineDirectory, "version.json")) && process.env.GUILD_ALLOW_NO_ENGINE !== "1") {
  throw new Error("No engine to bundle. Run `node build-engine.mjs` first (or set GUILD_ALLOW_NO_ENGINE=1).");
}
checkEngineTarget(engineDirectory, target);

// Updates: the releases page only. The published feed is for the Mac.
const { feedUrl: _feed, ...updateSettings } = releaseUpdateSettings();
const updateSettingsPath = path.join(appDirectory, "build-engine", UPDATE_SETTINGS_FILE);
mkdirSync(path.dirname(updateSettingsPath), { recursive: true });
writeFileSync(updateSettingsPath, JSON.stringify(updateSettings) + "\n");

const [bundleDirectory] = await packager({
  dir: appDirectory,
  out: path.resolve(appDirectory, "out"),
  overwrite: true,
  name: "Guild",
  executableName: "Guild",
  platform: "win32",
  arch: target.arch,
  electronVersion: "45.3.4",
  win32metadata: { CompanyName: "Rivetfields", ProductName: "Guild", FileDescription: "Guild" },
  asar: true,
  prune: true,
  extraResource: [updateSettingsPath, ...(existsSync(engineDirectory) ? [engineDirectory] : [])],
  ignore: packagedFilesIgnore,
});

// The same fuses as the Mac app: only the app's own sealed code runs.
await flipFuses(path.join(bundleDirectory, "Guild.exe"), {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
});

const { version } = JSON.parse(readFileSync(path.join(appDirectory, "package.json"), "utf8"));
const zip = path.resolve(appDirectory, "out", `Guild-${version}-win32-${target.arch}.zip`);
rmSync(zip, { force: true });
// Windows' own bsdtar writes .zip files (-a picks the format from the name).
const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
execFileSync(tar, ["-a", "-c", "-f", zip, "-C", path.dirname(bundleDirectory), path.basename(bundleDirectory)], {
  stdio: "inherit",
});
console.log(bundleDirectory);
console.log(zip);
