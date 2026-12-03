import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createScheduleKeeper,
  loginItemSettings,
  powerPlan,
  readLoginChoice,
  scheduleListCommand,
  shouldAutoEnableLogin,
  summarizeSchedules,
  WAKE_LEAD_MS,
  writeLoginChoice,
} from "./schedules.mjs";

const minute = 60_000;
const now = Date.parse("2026-12-03T12:55:00Z");

test("the schedule command asks the engine for enabled jobs in compact JSON", () => {
  const argv = scheduleListCommand();
  assert.deepEqual(argv.slice(0, 3), ["gateway", "call", "cron.list"]);
  assert.deepEqual(JSON.parse(argv[argv.indexOf("--params") + 1]), {
    compact: true,
    includeDisabled: false,
    limit: 200,
  });
  assert.ok(argv.includes("--json"));
});

test("summarizeSchedules counts the owner's schedules, the soonest run and running jobs", () => {
  const output = JSON.stringify({
    jobs: [
      { id: "a", enabled: true, nextRunAtMs: now + 60 * minute },
      { id: "b", enabled: true, nextRunAtMs: now + 5 * minute, declarationKey: "system:monitor" },
      { id: "c", enabled: false, nextRunAtMs: now + minute },
      { id: "d", enabled: true, nextRunAtMs: null, runningAtMs: now - minute },
    ],
  });
  assert.deepEqual(summarizeSchedules(output), {
    userJobs: 2,
    nextRunAtMs: now + 5 * minute,
    running: true,
  });
  // A stray line before the JSON is tolerated; garbage is not.
  assert.deepEqual(summarizeSchedules('warning\n{"jobs":[]}'), {
    userJobs: 0,
    nextRunAtMs: undefined,
    running: false,
  });
  assert.equal(summarizeSchedules("not json"), undefined);
  assert.equal(summarizeSchedules('{"ok":true}'), undefined);
});

test("powerPlan holds the Mac awake only around due and running jobs", () => {
  const idle = { userJobs: 1, running: false };
  assert.deepEqual(powerPlan(undefined, now), { keepAwake: false, checkInMs: 10 * minute });
  assert.deepEqual(powerPlan({ ...idle, nextRunAtMs: undefined }, now), {
    keepAwake: false,
    checkInMs: 10 * minute,
  });
  assert.deepEqual(powerPlan({ ...idle, running: true }, now), { keepAwake: true, checkInMs: minute });
  // Due within the lead time, or just past due and about to start.
  assert.equal(powerPlan({ ...idle, nextRunAtMs: now + WAKE_LEAD_MS }, now).keepAwake, true);
  assert.equal(powerPlan({ ...idle, nextRunAtMs: now - 2 * minute }, now).keepAwake, true);
  // Long past due and not running is stuck: do not keep the Mac up for it.
  assert.equal(powerPlan({ ...idle, nextRunAtMs: now - 45 * minute }, now).keepAwake, false);
  // Hours away: look again in ten minutes. Soon: look again right at the lead time.
  assert.deepEqual(powerPlan({ ...idle, nextRunAtMs: now + 3 * 60 * minute }, now), {
    keepAwake: false,
    checkInMs: 10 * minute,
  });
  assert.deepEqual(powerPlan({ ...idle, nextRunAtMs: now + 8 * minute }, now), {
    keepAwake: false,
    checkInMs: 3 * minute,
  });
  assert.equal(
    powerPlan({ ...idle, nextRunAtMs: now + WAKE_LEAD_MS + 1_000 }, now).checkInMs,
    30_000,
  );
});

test("the keeper starts one blocker for a due run and stops it once the run is done", async () => {
  const calls = [];
  const blocker = {
    start: (kind) => {
      calls.push(["start", kind]);
      return 7;
    },
    stop: (id) => calls.push(["stop", id]),
  };
  const timers = [];
  let output;
  const seen = [];
  const keeper = createScheduleKeeper({
    readSchedules: async () => output,
    blocker,
    onSummary: (summary) => seen.push(summary.userJobs),
    now: () => now,
    setTimer: (fn, ms) => {
      timers.push(ms);
      return { unref() {} };
    },
    clearTimer: () => {},
  });

  output = JSON.stringify({ jobs: [{ enabled: true, nextRunAtMs: now + 2 * minute }] });
  assert.equal((await keeper.check()).holding, true);
  output = JSON.stringify({ jobs: [{ enabled: true, runningAtMs: now, nextRunAtMs: now }] });
  await keeper.check();
  assert.equal(keeper.holding, true);
  output = JSON.stringify({ jobs: [{ enabled: true, nextRunAtMs: now + 24 * 60 * minute }] });
  assert.equal((await keeper.check()).holding, false);
  assert.deepEqual(calls, [
    ["start", "prevent-app-suspension"],
    ["stop", 7],
  ]);
  assert.deepEqual(seen, [1, 1, 1]);
  assert.deepEqual(timers, [minute, minute, 10 * minute]);

  // An engine that cannot be read never keeps the Mac awake.
  output = JSON.stringify({ jobs: [{ enabled: true, nextRunAtMs: now }] });
  await keeper.check();
  assert.equal(keeper.holding, true);
  output = undefined;
  await keeper.check();
  assert.equal(keeper.holding, false);

  output = JSON.stringify({ jobs: [{ enabled: true, nextRunAtMs: now }] });
  await keeper.check();
  keeper.stop();
  assert.equal(keeper.holding, false);
  assert.equal(await keeper.check(), undefined);
});

test("Open Guild at Login turns itself on once, with a schedule, never over the owner's choice", () => {
  const withJob = { userJobs: 1 };
  assert.equal(shouldAutoEnableLogin({}, withJob), true);
  assert.equal(shouldAutoEnableLogin({}, { userJobs: 0 }), false);
  assert.equal(shouldAutoEnableLogin({}, undefined), false);
  assert.equal(shouldAutoEnableLogin({ autoEnabled: true }, withJob), false);
  assert.equal(shouldAutoEnableLogin({ choice: "off" }, withJob), false);
  assert.equal(shouldAutoEnableLogin({ choice: "on" }, withJob), false);
  assert.deepEqual(loginItemSettings(1), { openAtLogin: true, openAsHidden: true });
  assert.deepEqual(loginItemSettings(false), { openAtLogin: false, openAsHidden: true });
});

test("the login choice is saved privately and read back", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "guild-login-"));
  try {
    assert.deepEqual(readLoginChoice(directory), {});
    writeLoginChoice(directory, { autoEnabled: true });
    assert.deepEqual(readLoginChoice(directory), { choice: undefined, autoEnabled: true });
    writeLoginChoice(directory, { choice: "off", autoEnabled: true });
    assert.deepEqual(readLoginChoice(directory), { choice: "off", autoEnabled: true });
    const file = path.join(directory, "open-at-login.json");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).choice, "off");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
