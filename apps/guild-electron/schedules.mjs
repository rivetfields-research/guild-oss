/**
 * Keeping scheduled tasks on time (issue #28).
 *
 * The engine only runs while Guild is open, so an 8 AM briefing on a Mac where Guild was quit
 * or asleep runs whenever Guild next starts. Two things help:
 *  - Guild opens at login. It is turned on once, automatically, the first time the owner has a
 *    schedule, unless they have already chosen for themselves in the Guild menu.
 *  - While a scheduled run is due or in progress, Guild asks macOS not to idle-sleep
 *    (an Electron power-save blocker). macOS gives an app without admin rights no way to wake
 *    a sleeping Mac, so a Mac that is already asleep (or has its lid closed) still runs the
 *    job late, and the run says so.
 *
 * Everything here is plain logic; desktop-main.mjs wires it to Electron.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Keep the Mac awake from this long before a scheduled run. */
export const WAKE_LEAD_MS = 5 * 60_000;
/** A job this far past due that has not started is stuck, not about to start. */
const STALE_DUE_MS = 30 * 60_000;
const IDLE_CHECK_MS = 10 * 60_000;
const BUSY_CHECK_MS = 60_000;
const MIN_CHECK_MS = 30_000;

/** The engine command that lists enabled jobs with their next and current run times. */
export function scheduleListCommand() {
  return [
    "gateway",
    "call",
    "cron.list",
    "--params",
    JSON.stringify({ compact: true, includeDisabled: false, limit: 200 }),
    "--timeout",
    "30000",
    "--json",
  ];
}

function parseJSONOutput(text) {
  const raw = String(text ?? "").trim();
  try {
    return JSON.parse(raw);
  } catch {
    // Tolerate a stray line before the JSON body.
    const start = raw.indexOf("{");
    if (start <= 0) return undefined;
    try {
      return JSON.parse(raw.slice(start));
    } catch {
      return undefined;
    }
  }
}

const timestamp = (value) => (Number.isFinite(value) && value > 0 ? value : undefined);

/**
 * What the app needs from `cron.list`: how many schedules the owner made (Guild's own
 * built-in jobs carry a declaration key and do not count), the soonest next run, and whether
 * any job is running now. Undefined when the output cannot be read.
 */
export function summarizeSchedules(output) {
  const parsed = typeof output === "string" ? parseJSONOutput(output) : output;
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.jobs)) return undefined;
  let userJobs = 0;
  let nextRunAtMs;
  let running = false;
  for (const job of parsed.jobs) {
    if (!job || typeof job !== "object" || job.enabled === false) continue;
    if (!job.declarationKey) userJobs += 1;
    if (timestamp(job.runningAtMs)) running = true;
    const next = timestamp(job.nextRunAtMs);
    if (next !== undefined && (nextRunAtMs === undefined || next < nextRunAtMs)) nextRunAtMs = next;
  }
  return { userJobs, nextRunAtMs, running };
}

/** Whether to hold the Mac awake now, and when to look again. */
export function powerPlan(summary, now, { lead = WAKE_LEAD_MS } = {}) {
  if (!summary) return { keepAwake: false, checkInMs: IDLE_CHECK_MS };
  if (summary.running) return { keepAwake: true, checkInMs: BUSY_CHECK_MS };
  const next = summary.nextRunAtMs;
  if (next === undefined) return { keepAwake: false, checkInMs: IDLE_CHECK_MS };
  const until = next - now;
  if (until <= lead && until > -STALE_DUE_MS) return { keepAwake: true, checkInMs: BUSY_CHECK_MS };
  const wakeAt = until - lead;
  return {
    keepAwake: false,
    checkInMs: wakeAt > 0 ? Math.max(MIN_CHECK_MS, Math.min(IDLE_CHECK_MS, wakeAt)) : IDLE_CHECK_MS,
  };
}

const loginFile = (directory) => path.join(directory, "open-at-login.json");

/** The owner's own choice from the menu ("on"/"off"), and whether Guild already turned it on once. */
export function readLoginChoice(directory) {
  try {
    const file = loginFile(directory);
    const info = lstatSync(file);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o022) !== 0) return {};
    const saved = JSON.parse(readFileSync(file, "utf8"));
    return {
      choice: saved?.choice === "on" || saved?.choice === "off" ? saved.choice : undefined,
      autoEnabled: saved?.autoEnabled === true,
    };
  } catch {
    return {};
  }
}

export function writeLoginChoice(directory, next) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = loginFile(directory);
  const temporary = file + ".new";
  const body = { choice: next.choice, autoEnabled: next.autoEnabled === true };
  writeFileSync(temporary, JSON.stringify(body, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, file);
  return body;
}

/** Turn "Open Guild at Login" on by itself only once, only with a schedule, never over a choice. */
export function shouldAutoEnableLogin(saved, summary) {
  return !saved.choice && !saved.autoEnabled && (summary?.userJobs ?? 0) > 0;
}

/** The login-item settings for Electron's app.setLoginItemSettings. */
export function loginItemSettings(openAtLogin) {
  return { openAtLogin: Boolean(openAtLogin), openAsHidden: true };
}

/**
 * Polls the engine for schedules and holds a power-save blocker around due and running jobs.
 * `deps` are injected so the loop can be tested without Electron or an engine.
 */
export function createScheduleKeeper({
  readSchedules,
  blocker,
  onSummary = () => {},
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let blockerId;
  let timer;
  let stopped = false;
  let checking;

  const hold = (keepAwake) => {
    if (keepAwake && blockerId === undefined) blockerId = blocker.start("prevent-app-suspension");
    if (!keepAwake && blockerId !== undefined) {
      blocker.stop(blockerId);
      blockerId = undefined;
    }
  };

  const schedule = (ms) => {
    if (stopped) return;
    clearTimer(timer);
    timer = setTimer(() => void check(), ms);
    timer?.unref?.();
  };

  async function check() {
    if (stopped) return undefined;
    if (checking) return checking;
    checking = (async () => {
      let summary;
      try {
        summary = summarizeSchedules(await readSchedules());
      } catch {
        summary = undefined;
      }
      if (stopped) return undefined;
      const plan = powerPlan(summary, now());
      // An unreadable engine (quit, restarting) never keeps the Mac awake.
      hold(plan.keepAwake);
      if (summary) onSummary(summary);
      schedule(plan.checkInMs);
      return { summary, plan, holding: blockerId !== undefined };
    })().finally(() => {
      checking = undefined;
    });
    return checking;
  }

  return {
    check,
    get holding() {
      return blockerId !== undefined;
    },
    stop() {
      stopped = true;
      clearTimer(timer);
      hold(false);
    },
  };
}
