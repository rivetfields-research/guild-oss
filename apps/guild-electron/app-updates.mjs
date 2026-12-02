import { readFileSync } from "node:fs";
import path from "node:path";

export const UPDATE_SETTINGS_FILE = "guild-updates.json";

function updateURL(value) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
}

export function buildUpdateSettings(env = process.env) {
  const settings = {};
  for (const [variable, key] of [["GUILD_UPDATE_FEED", "feedUrl"], ["GUILD_RELEASES_URL", "releasesUrl"]]) {
    const value = env[variable]?.trim();
    if (!value) continue;
    const url = updateURL(value);
    if (!url) throw new Error(`${variable} must be an HTTPS URL without embedded credentials`);
    settings[key] = url;
  }
  return settings;
}

/** A packaged copy uses the update URLs sealed into its own resources at build time. */
export function readUpdateSettings(resourcesPath) {
  if (!resourcesPath) return {};
  try {
    const { feedUrl, releasesUrl } = JSON.parse(readFileSync(path.join(resourcesPath, UPDATE_SETTINGS_FILE), "utf8"));
    const feed = updateURL(feedUrl);
    const releases = updateURL(releasesUrl);
    return { ...(feed ? { feedUrl: feed } : {}), ...(releases ? { releasesUrl: releases } : {}) };
  } catch {
    return {};
  }
}

/**
 * What Guild > Check for Updates… says once the check it started has a result. Automatic
 * checks (at launch and every four hours) and the workspace's own Check button stay quiet.
 *
 * The lines are Settings → Updates' wording (describeAppUpdate in
 * ui/src/features/guild-updates/app-updates.ts, the owner). The packaged app can only load its
 * own files, so app-updates.test.mjs checks each line matches that owner exactly.
 */
export const UPDATE_LINES = {
  current: "You're on the latest version.",
  downloading: "Downloading the new version…",
  error: "Couldn't check just now. Try again in a bit.",
  unavailable: "Automatic updates are off.",
};

/**
 * The answer for an update state: a message box, `null` when the "ready to restart" dialog
 * answers it, or `undefined` while the check is still running.
 */
export function updateCheckReply(update) {
  if (update?.state === "ready") return null;
  const message = UPDATE_LINES[update?.state];
  return message ? { message, detail: `Guild ${update.version}` } : undefined;
}
