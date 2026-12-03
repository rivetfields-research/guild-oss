import assert from "node:assert/strict";
import { lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { canInstallUpdates, isPrivateFile, platformFeatures } from "./platform.mjs";

test("an Apple Silicon Mac has every feature", () => {
  assert.deepEqual(platformFeatures("darwin", "arm64"), {
    computerControl: true,
    deviceEngine: true,
    macVoice: true,
    localWhisper: true,
    appUpdates: true,
    stayOpenWithoutWindows: true,
  });
});

test("an Intel Mac has everything except installing updates (the feed is Apple Silicon)", () => {
  const intel = platformFeatures("darwin", "x64");
  assert.equal(intel.appUpdates, false);
  assert.equal(intel.computerControl, true);
  assert.equal(intel.deviceEngine, true);
  assert.equal(intel.macVoice, true);
});

test("Windows and Linux turn every macOS-only feature off", () => {
  for (const platform of ["win32", "linux"]) {
    const features = platformFeatures(platform, "x64");
    for (const [name, on] of Object.entries(features)) assert.equal(on, false, `${platform} ${name}`);
  }
});

test("only a packaged Apple Silicon copy in /Applications installs updates", () => {
  const mac = { platform: "darwin", arch: "arm64", packaged: true };
  assert.equal(canInstallUpdates({ ...mac, appPath: "/Applications/Guild.app/Contents/Resources/app.asar" }), true);
  assert.equal(canInstallUpdates({ ...mac, appPath: "/Users/me/Downloads/Guild.app/Contents/Resources/app.asar" }), false);
  assert.equal(canInstallUpdates({ ...mac, packaged: false, appPath: "/Applications/Guild.app" }), false);
  assert.equal(canInstallUpdates({ ...mac, arch: "x64", appPath: "/Applications/Guild.app" }), false);
  assert.equal(
    canInstallUpdates({ platform: "win32", arch: "x64", packaged: true, appPath: "C:\\Program Files\\Guild\\resources\\app.asar" }),
    false,
  );
});

test("a private file: owner and mode on POSIX, a plain file on Windows", (t) => {
  const file = (overrides) => ({
    isFile: () => true,
    isSymbolicLink: () => false,
    uid: 501,
    mode: 0o100600,
    ...overrides,
  });
  assert.equal(isPrivateFile(file(), { platform: "darwin", uid: 501 }), true);
  assert.equal(isPrivateFile(file({ uid: 0 }), { platform: "darwin", uid: 501 }), false);
  assert.equal(isPrivateFile(file({ mode: 0o100622 }), { platform: "darwin", uid: 501 }), false);
  // Windows reports uid 0 and loose mode bits for every file; neither means anything there.
  assert.equal(isPrivateFile(file({ uid: 0, mode: 0o100666 }), { platform: "win32", uid: undefined }), true);
  assert.equal(isPrivateFile(file({ isFile: () => false }), { platform: "win32" }), false);

  const dir = mkdtempSync(path.join(os.tmpdir(), "guild-platform-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const real = path.join(dir, "real.json");
  writeFileSync(real, "{}", { mode: 0o600 });
  const link = path.join(dir, "link.json");
  symlinkSync(real, link);
  assert.equal(isPrivateFile(lstatSync(link), { platform: "win32" }), false);
  assert.equal(isPrivateFile(lstatSync(real)), process.platform === "win32" || (lstatSync(real).mode & 0o022) === 0);
});
