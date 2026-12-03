#!/usr/bin/env node
// Makes the two files a release needs for automatic updates, next to the DMG:
//   Guild-<version>-arm64-mac.zip   the signed, notarized app (what the updater downloads)
//   guild-update-mac-arm64.json     the feed that tells installed copies about it
// Usage: node make-update-feed.mjs <path/to/Guild.app> <out-dir> [notes]
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { UPDATE_FEED_FILE, updateArchiveName, updateFeed } from "./app-updates.mjs";

const [appPath, outDir, notes = ""] = process.argv.slice(2);
if (!appPath || !outDir) {
  console.error("Usage: node make-update-feed.mjs <path/to/Guild.app> <out-dir> [notes]");
  process.exit(2);
}
const info = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(appPath, "Contents", "Info.plist")]);
const version = JSON.parse(info).CFBundleShortVersionString;
// The updater only installs a build signed like the running one; refuse to package anything else.
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
execFileSync("/usr/bin/xcrun", ["stapler", "validate", appPath], { stdio: "inherit" });
mkdirSync(outDir, { recursive: true });
const archive = path.join(outDir, updateArchiveName(version));
execFileSync("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", appPath, archive], { stdio: "inherit" });
const feed = path.join(outDir, UPDATE_FEED_FILE);
writeFileSync(feed, JSON.stringify(updateFeed({ version, notes }), null, 2) + "\n");
console.log(`${archive}\n${feed}\nAttach both to the v${version} GitHub release, with the DMG.`);
