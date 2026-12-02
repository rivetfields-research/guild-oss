import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildUpdateSettings, readUpdateSettings, UPDATE_LINES, UPDATE_SETTINGS_FILE, updateCheckReply } from "./app-updates.mjs";

test("update URLs are optional and come from the packaged build", (t) => {
  const resources = mkdtempSync(path.join(os.tmpdir(), "guild-update-settings-"));
  t.after(() => rmSync(resources, { recursive: true, force: true }));
  assert.deepEqual(buildUpdateSettings({}), {});
  assert.deepEqual(readUpdateSettings(), {});
  assert.deepEqual(readUpdateSettings(resources), {});
  const options = buildUpdateSettings({
    GUILD_UPDATE_FEED: " https://updates.example/mac.json ",
    GUILD_RELEASES_URL: "https://github.com/example/guild/releases",
  });
  const file = path.join(resources, UPDATE_SETTINGS_FILE);
  writeFileSync(file, "{}");
  assert.deepEqual(readUpdateSettings(resources), {});
  writeFileSync(file, JSON.stringify(options));
  assert.deepEqual(readUpdateSettings(resources), {
    feedUrl: "https://updates.example/mac.json",
    releasesUrl: "https://github.com/example/guild/releases",
  });
  writeFileSync(file, JSON.stringify({ releasesUrl: options.releasesUrl }));
  assert.equal(readUpdateSettings(resources).feedUrl, undefined);
  assert.equal(readUpdateSettings(resources).releasesUrl, options.releasesUrl);
});

test("only HTTPS update addresses without embedded credentials are packaged", () => {
  assert.throws(() => buildUpdateSettings({ GUILD_UPDATE_FEED: "http://updates.example/mac.json" }), /GUILD_UPDATE_FEED/);
  assert.throws(() => buildUpdateSettings({ GUILD_RELEASES_URL: "https://name:password@example.com/releases" }), /GUILD_RELEASES_URL/);
});

test("Check for Updates… answers once the check has a result", () => {
  const reply = (state) => updateCheckReply({ state, version: "0.6.3" });
  assert.deepEqual(reply("current"), { message: "You're on the latest version.", detail: "Guild 0.6.3" });
  assert.deepEqual(reply("downloading"), { message: "Downloading the new version…", detail: "Guild 0.6.3" });
  assert.deepEqual(reply("error"), { message: "Couldn't check just now. Try again in a bit.", detail: "Guild 0.6.3" });
  assert.deepEqual(reply("unavailable"), { message: "Automatic updates are off.", detail: "Guild 0.6.3" });
  // The "ready to restart" dialog answers a downloaded update.
  assert.equal(reply("ready"), null);
  // Still working: the answer comes with the next state.
  assert.equal(reply("idle"), undefined);
  assert.equal(reply("checking"), undefined);
});

test("the answers are Settings → Updates' own lines, word for word", () => {
  const owner = readFileSync(new URL("../../ui/src/features/guild-updates/app-updates.ts", import.meta.url), "utf8");
  for (const [state, line] of Object.entries(UPDATE_LINES)) {
    const owned = new RegExp(`case "${state}":\\s*return "([^"]+)";`).exec(owner)?.[1];
    assert.equal(line, owned, state);
  }
});
