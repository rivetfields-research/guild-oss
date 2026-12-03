// The managed browser profile is "guild"; installs from before keep working under "openclaw".
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveOpenClawUserDataDir } from "./chrome.js";
import { resolveBrowserConfig, resolveProfile } from "./config.js";

const roots: string[] = [];

function tempConfigDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guild-browser-profile-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("managed browser profile name", () => {
  it("is guild for a new install", () => {
    const resolved = resolveBrowserConfig(undefined);
    expect(resolved.defaultProfile).toBe("guild");
    expect(Object.keys(resolved.profiles)).toContain("guild");
    expect(Object.keys(resolved.profiles)).not.toContain("openclaw");
    expect(resolveProfile(resolved, "guild")?.driver).toBe("openclaw");
  });

  it("answers to the old name", () => {
    const resolved = resolveBrowserConfig(undefined);
    const profile = resolveProfile(resolved, "openclaw");
    expect(profile?.name).toBe("guild");
    expect(profile?.cdpPort).toBe(resolveProfile(resolved, "guild")?.cdpPort);
  });

  it("moves a saved default under the old name to the new one", () => {
    expect(resolveBrowserConfig({ defaultProfile: "openclaw" }).defaultProfile).toBe("guild");
  });

  it("keeps a profile someone configured under the old name", () => {
    const resolved = resolveBrowserConfig({
      defaultProfile: "openclaw",
      profiles: { openclaw: { cdpUrl: "http://127.0.0.1:19222", attachOnly: true } },
    });
    expect(resolved.defaultProfile).toBe("openclaw");
    expect(Object.keys(resolved.profiles)).not.toContain("guild");
    expect(resolveProfile(resolved, "openclaw")?.name).toBe("openclaw");
    // The new name reaches the same profile.
    expect(resolveProfile(resolved, "guild")?.name).toBe("openclaw");
  });

  it("keeps both profiles when both names are configured", () => {
    const resolved = resolveBrowserConfig({
      defaultProfile: "openclaw",
      profiles: {
        openclaw: { cdpUrl: "http://127.0.0.1:19222", attachOnly: true },
        guild: { cdpPort: 18800 },
      },
    });
    expect(resolved.defaultProfile).toBe("openclaw");
    expect(resolveProfile(resolved, "openclaw")?.name).toBe("openclaw");
    expect(resolveProfile(resolved, "guild")?.name).toBe("guild");
  });
});

describe("managed browser user data", () => {
  it("uses the old profile's folder when an install from before the rename has one", () => {
    const configDir = tempConfigDir();
    const legacy = path.join(configDir, "browser", "openclaw", "user-data");
    fs.mkdirSync(legacy, { recursive: true });
    expect(resolveOpenClawUserDataDir("guild", configDir)).toBe(legacy);
  });

  it("uses the guild folder once it exists, and for new installs", () => {
    const configDir = tempConfigDir();
    const current = path.join(configDir, "browser", "guild", "user-data");
    expect(resolveOpenClawUserDataDir("guild", configDir)).toBe(current);
    fs.mkdirSync(path.join(configDir, "browser", "openclaw", "user-data"), { recursive: true });
    fs.mkdirSync(current, { recursive: true });
    expect(resolveOpenClawUserDataDir("guild", configDir)).toBe(current);
  });

  it("leaves other profiles' folders alone", () => {
    const configDir = tempConfigDir();
    expect(resolveOpenClawUserDataDir("work", configDir)).toBe(
      path.join(configDir, "browser", "work", "user-data"),
    );
  });
});
