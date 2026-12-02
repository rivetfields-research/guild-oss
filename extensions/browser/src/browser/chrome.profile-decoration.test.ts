import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  chromeProfileDisplayName,
  decorateOpenClawProfile,
  isProfileDecorated,
} from "./chrome.profile-decoration.js";

afterEach(() => vi.unstubAllEnvs());

it("keeps custom profile names and standalone OpenClaw's default", () => {
  vi.stubEnv("GUILD_DESKTOP", undefined);
  expect(chromeProfileDisplayName("openclaw")).toBe("openclaw");
  vi.stubEnv("GUILD_DESKTOP", "1");
  expect(chromeProfileDisplayName("research")).toBe("research");
});

it("changes the existing Guild profile's visible name once and keeps its data on relaunch", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "guild-chrome-profile-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const profile = path.join(directory, "Default");
  mkdirSync(profile);
  const cookies = path.join(profile, "Cookies");
  writeFileSync(cookies, "existing user data");
  const color = "#FF4500";
  decorateOpenClawProfile(directory, { name: "openclaw", color, mockKeychain: true });

  vi.stubEnv("GUILD_DESKTOP", "1");
  const name = chromeProfileDisplayName("openclaw");
  expect(name).toBe("Guild");
  expect(isProfileDecorated(directory, name, color)).toBe(false);
  decorateOpenClawProfile(directory, { name, color });
  expect(isProfileDecorated(directory, name, color)).toBe(true);
  const info = JSON.parse(readFileSync(path.join(directory, "Local State"), "utf8"));
  expect(info.profile.info_cache.Default).toMatchObject({
    name: "Guild",
    shortcut_name: "Guild",
    user_name: "Guild",
    openclaw_mock_keychain: true,
  });
  const preferences = JSON.parse(readFileSync(path.join(profile, "Preferences"), "utf8"));
  expect(preferences.profile.name).toBe("Guild");
  expect(readFileSync(cookies, "utf8")).toBe("existing user data");
});
