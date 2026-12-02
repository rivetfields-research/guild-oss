import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../helpers/temp-dir.js";

const tempDirs = useAutoCleanupTempDirTracker(afterEach);
const script = "scripts/lib/guild-mac-release-preflight.py";
const upstreamKey = "AGCY8w5vHirVfGGDGc8Szc5iuOqupZSh9pMj/Qs67XI=";
const settings = {
  GUILD_MAC_RELEASE: "1",
  BUILD_CONFIG: "release",
  BUNDLE_ID: "ai.openclaw.mac",
  EXPECTED_DEVELOPER_TEAM_ID: "TESTTEAM01",
  SIGN_IDENTITY: "Developer ID Application: Fixture (TESTTEAM01)",
  SPARKLE_FEED_URL: "https://updates.example.invalid/guild/appcast.xml",
  SPARKLE_PUBLIC_ED_KEY: Buffer.alloc(32, 7).toString("base64"),
  SPARKLE_DOWNLOAD_URL_PREFIX: "https://downloads.example.invalid/guild/",
};

function environment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin",
    TMPDIR: process.env.TMPDIR,
    DEVELOPER_DIR: process.env.DEVELOPER_DIR,
    ...settings,
    ...overrides,
  };
}

function run(overrides: NodeJS.ProcessEnv = {}, args: string[] = []) {
  return spawnSync("/usr/bin/python3", [script, ...args], {
    encoding: "utf8",
    env: environment(overrides),
  });
}

describe.skipIf(process.platform === "win32")("Guild macOS distribution preflight", () => {
  it.each([settings.SIGN_IDENTITY, "a".repeat(40)])(
    "accepts explicit public settings and certificate selector %s without credentials",
    (identity) => {
      const result = run({ SIGN_IDENTITY: identity });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("validated offline");
    },
  );

  it.each(Object.keys(settings))("requires explicit %s", (name) => {
    const result = run({ [name]: "" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(name);
  });

  it.each([
    ["GUILD_MAC_RELEASE", "true"],
    ["BUILD_CONFIG", "debug"],
    ["BUNDLE_ID", "ai.openclaw.mac.debug"],
    ["EXPECTED_DEVELOPER_TEAM_ID", "short"],
    ["SIGN_IDENTITY", "-"],
    ["SIGN_IDENTITY", "Apple Development: Fixture (TESTTEAM01)"],
    ["SIGN_IDENTITY", "Developer ID Application: Fixture (OTHERTEAM1)"],
    ["SPARKLE_FEED_URL", "http://updates.example.invalid/appcast.xml"],
    ["SPARKLE_FEED_URL", "https://raw.githubusercontent.com/openclaw/openclaw/main/appcast.xml"],
    [
      "SPARKLE_FEED_URL",
      "https://RAW.GITHUBUSERCONTENT.COM./OpenClaw/%6fpenclaw/release/appcast-arm64.xml",
    ],
    ["SPARKLE_FEED_URL", "https://github.com/openclaw/openclaw/raw/main/appcast.xml"],
    ["SPARKLE_FEED_URL", "https://api.github.com/repos/openclaw/openclaw/contents/appcast.xml"],
    ["SPARKLE_PUBLIC_ED_KEY", upstreamKey],
    ["SPARKLE_PUBLIC_ED_KEY", "not-a-public-key"],
    ["SPARKLE_PUBLIC_ED_KEY", Buffer.alloc(16, 7).toString("base64")],
    [
      "SPARKLE_DOWNLOAD_URL_PREFIX",
      "https://github.com/openclaw/openclaw/releases/download/v2026.11.3/",
    ],
    ["SPARKLE_DOWNLOAD_URL_PREFIX", "https://downloads.example.invalid/no-final-slash"],
    ["ALLOW_ADHOC_SIGNING", "1"],
    ["SKIP_NOTARIZE", "1"],
    ["SKIP_TEAM_ID_CHECK", "1"],
    ["DISABLE_LIBRARY_VALIDATION", "1"],
    ["OPENCLAW_MAC_CLOUD_WORKER_HOST", "1"],
    ["OPENCLAW_MAC_SIGNING_VARIANT", "elevation-host"],
    ["CODESIGN_TIMESTAMP", "off"],
  ])("rejects unsafe %s=%s", (name, value) => {
    const result = run({ [name]: value });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Guild macOS release preflight:");
    expect(result.stderr).toContain(
      name === "OPENCLAW_MAC_SIGNING_VARIANT" ? "standard app signing variant" : name,
    );
  });

  it.each(["package-mac-app.sh", "package-mac-dist.sh", "make_appcast.sh"])(
    "%s rejects incomplete Guild settings at its real entrypoint",
    (entrypoint) => {
      const root = tempDirs.make("guild-mac-preflight-entry-");
      mkdirSync(path.join(root, "scripts/lib"), { recursive: true });
      copyFileSync(script, path.join(root, script));
      copyFileSync(path.join("scripts", entrypoint), path.join(root, "scripts", entrypoint));
      const result = spawnSync(
        "/bin/bash",
        [path.join(root, "scripts", entrypoint), "fixture.zip"],
        {
          encoding: "utf8",
          env: environment({ BUNDLE_ID: "" }),
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("BUNDLE_ID must be explicitly set");
    },
  );

  it("checks the actual appcast feed argument before reading a private-key path", () => {
    const wrong = spawnSync("/bin/bash", ["scripts/make_appcast.sh", "fixture.zip"], {
      encoding: "utf8",
      env: environment(),
    });
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("appcast feed argument must match SPARKLE_FEED_URL");
    const matching = spawnSync(
      "/bin/bash",
      ["scripts/make_appcast.sh", "fixture.zip", settings.SPARKLE_FEED_URL],
      {
        encoding: "utf8",
        env: environment(),
      },
    );
    expect(matching.status).toBe(1);
    expect(matching.stderr).toContain("Set SPARKLE_PRIVATE_KEY_FILE");
  });

  it.each(["matching", "bundle", "feed", "key", "upstream key"])(
    "validates %s metadata from a staged or retained real plist",
    (scenario) => {
      const root = tempDirs.make("guild-mac-preflight-app-");
      const app = path.join(root, "OpenClaw.app");
      mkdirSync(path.join(app, "Contents"), { recursive: true });
      const metadata = {
        CFBundleIdentifier:
          scenario === "bundle" ? "com.example.fixture.other" : settings.BUNDLE_ID,
        SUFeedURL:
          scenario === "feed"
            ? "https://other.example.invalid/appcast.xml"
            : settings.SPARKLE_FEED_URL,
        SUPublicEDKey:
          scenario === "upstream key"
            ? upstreamKey
            : scenario === "key"
              ? Buffer.alloc(32, 8).toString("base64")
              : settings.SPARKLE_PUBLIC_ED_KEY,
      };
      const written = spawnSync("/usr/bin/python3", [
        "-c",
        "import json,plistlib,sys;plistlib.dump(json.loads(sys.argv[1]),open(sys.argv[2],'wb'))",
        JSON.stringify(metadata),
        path.join(app, "Contents/Info.plist"),
      ]);
      expect(written.status, written.stderr.toString()).toBe(0);
      const result = run({}, ["--app", app]);
      expect(result.status, result.stderr).toBe(scenario === "matching" ? 0 : 1);
      if (scenario !== "matching") {
        expect(result.stderr).toContain("Guild macOS release preflight:");
      }
    },
  );
});
