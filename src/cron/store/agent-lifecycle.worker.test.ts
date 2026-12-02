import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { runWithSqliteWorkerStateContext } from "../../infra/sqlite-worker-state-context.js";
import { setAgentArchivedInDatabase } from "../../state/agent-lifecycle-state.kernel.js";
import { isAgentArchivedInDatabase } from "../../state/agent-lifecycle-state.read.js";
import {
  openOpenClawStateDatabase,
  runOpenClawStateWriteTransaction,
} from "../../state/openclaw-state-db.js";
import {
  createOpenClawTestState,
  type OpenClawTestState,
} from "../../test-utils/openclaw-test-state.js";
import { resolveCronJobConfigRevision } from "../config-revision.js";
import type { CronJob } from "../types.js";
import { loadCronStoreFromDatabase } from "./load.kernel.js";
import { requestCronRunsInWorker } from "./run-queue.worker.js";
import { saveCronStoreInDatabase } from "./save.kernel.js";
import { runCronSchedulerInWorker, stopCronSchedulerInWorker } from "./scheduler-actor.worker.js";

const now = Date.parse("2026-10-11T12:00:00.000Z");
const minute = 60_000;
let fixture: OpenClawTestState;
let database: ReturnType<typeof openOpenClawStateDatabase>;
const actors: Array<{ storeKey: string; channelName: string }> = [];

beforeAll(async () => {
  fixture = await createOpenClawTestState({ label: "cron-worker-archive" });
  database = openOpenClawStateDatabase();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  for (const actor of actors.splice(0)) {
    stopCronSchedulerInWorker(actor);
  }
  vi.useRealTimers();
});
afterAll(async () => {
  await fixture.cleanup();
});

function inWorker<T>(run: () => T): T {
  return runWithSqliteWorkerStateContext({ environment: fixture.env }, run);
}

function transition(agentId: string, archived: boolean, nowMs: number) {
  return inWorker(() =>
    runOpenClawStateWriteTransaction(
      ({ db }) => setAgentArchivedInDatabase(db, { agentId, archived, nowMs }),
      { database, path: database.path, env: fixture.env },
    ),
  );
}

function job(id: string, overrides: Partial<CronJob> = {}): CronJob {
  return {
    id,
    name: id,
    agentId: "worker",
    enabled: true,
    createdAtMs: now - 60 * minute,
    updatedAtMs: now - minute,
    schedule: { kind: "every", everyMs: minute, anchorMs: now - 5 * minute },
    sessionTarget: "isolated",
    wakeMode: "next-heartbeat",
    payload: { kind: "command", argv: ["echo", "synthetic"] },
    delivery: { mode: "none" },
    state: { nextRunAtMs: now - minute },
    ...overrides,
  };
}

function store(label: string, jobs: CronJob[]) {
  const storeKey = fixture.statePath("cron", `${label}.json`);
  const channelName = `cron-archive-test:${label}`;
  actors.push({ storeKey, channelName });
  inWorker(() =>
    runOpenClawStateWriteTransaction(
      () => saveCronStoreInDatabase(database, storeKey, { version: 1, jobs }),
      { database, path: database.path, env: fixture.env },
    ),
  );
  const start = (nowMs: number) =>
    inWorker(() =>
      runCronSchedulerInWorker(database, {
        type: "cron.schedulerStart",
        input: {
          storeKey,
          channelName,
          nowMs,
          monotonicMs: 0,
          snapshot: { version: 1, config: { cronEnabled: true, defaultAgentId: "keeper" } },
        },
      }),
    );
  return {
    storeKey,
    channelName,
    start,
    read: () => loadCronStoreFromDatabase(database.db, storeKey).store.jobs,
    tick: (nowMs: number, monotonicMs: number) =>
      inWorker(() =>
        runCronSchedulerInWorker(database, {
          type: "cron.schedulerTick",
          input: { storeKey, channelName, nowMs, monotonicMs },
        }),
      ),
  };
}

it("suppresses archived wakes and forced runs, then restores only future cadence across scheduler restart", () => {
  const restoredAt = now + 10 * minute;
  const jobs = [
    job("recurring"),
    job("calendar", { schedule: { kind: "cron", expr: "*/2 * * * *", tz: "UTC", staggerMs: 0 } }),
    job("heartbeat", { payload: { kind: "heartbeat" }, sessionTarget: "main" }),
    job("expired", {
      schedule: { kind: "at", at: new Date(now + 5 * minute).toISOString() },
      state: { nextRunAtMs: now + 5 * minute },
    }),
    job("future", {
      schedule: { kind: "at", at: new Date(now + 20 * minute).toISOString() },
      state: { nextRunAtMs: now + 20 * minute },
    }),
    job("disabled", { enabled: false, state: {} }),
    job("keeper", {
      agentId: "keeper",
      schedule: { kind: "every", everyMs: 60 * minute, anchorMs: now },
      state: { nextRunAtMs: now + 60 * minute },
    }),
  ];
  const scheduler = store("cadence", jobs);
  transition("worker", true, now);
  const archived = scheduler.start(now);
  expect(archived.accepted).toEqual([]);
  expect(archived.nextWakeAtMs).toBe(now + 60 * minute);
  const force = inWorker(() =>
    requestCronRunsInWorker(database, {
      storeKey: scheduler.storeKey,
      nowMs: now,
      requests: [
        {
          jobId: "recurring",
          receiptId: "archive-force",
          configRevision: resolveCronJobConfigRevision(jobs[0]!),
          mode: "force",
        },
      ],
    }),
  );
  expect(force).toMatchObject({ accepted: [], rejected: [{ reason: "worker-archived" }] });
  expect(
    scheduler.read().find((current) => current.id === "recurring")?.state.queuedAtMs,
  ).toBeUndefined();

  vi.setSystemTime(restoredAt);
  expect(transition("worker", false, restoredAt).cronStoreKeys).toEqual([scheduler.storeKey]);
  const restored = new Map(scheduler.read().map((current) => [current.id, current]));
  expect(restored.get("recurring")?.state.nextRunAtMs).toBe(now + 11 * minute);
  expect(restored.get("heartbeat")?.state.nextRunAtMs).toBe(now + 11 * minute);
  expect(restored.get("calendar")?.state.nextRunAtMs).toBe(now + 12 * minute);
  expect(restored.get("expired")).toMatchObject({
    enabled: false,
    state: { workerArchiveReviewRequiredAtMs: restoredAt },
  });
  expect(restored.get("expired")?.state.nextRunAtMs).toBeUndefined();
  expect(restored.get("future")?.state.nextRunAtMs).toBe(now + 20 * minute);
  expect(restored.get("disabled")).toMatchObject({ enabled: false, state: {} });
  for (const id of ["recurring", "calendar", "heartbeat"]) {
    expect(restored.get(id)?.state.scheduleActivatedAtMs).toBe(restoredAt);
  }

  stopCronSchedulerInWorker({ storeKey: scheduler.storeKey, channelName: scheduler.channelName });
  const restarted = scheduler.start(restoredAt);
  expect(restarted.accepted).toEqual([]);
  expect(restarted.nextWakeAtMs).toBe(now + 11 * minute);
  expect(scheduler.tick(restoredAt + 30_000, 30_000).accepted).toEqual([]);
  const next = scheduler.tick(now + 11 * minute, minute);
  expect(next.accepted.map((entry) => entry.job.id).toSorted()).toEqual(["heartbeat", "recurring"]);
  expect(next.accepted.every((entry) => entry.runReceipt.startedAtMs === now + 11 * minute)).toBe(
    true,
  );
});

it("refuses archive without changing an already queued native receipt or job", () => {
  const queuedJob = job("busy-job", { agentId: "busy-worker" });
  const queue = store("busy", [queuedJob]);
  const requested = inWorker(() =>
    requestCronRunsInWorker(database, {
      storeKey: queue.storeKey,
      nowMs: now,
      requests: [
        {
          jobId: queuedJob.id,
          receiptId: "busy-archive",
          configRevision: resolveCronJobConfigRevision(queuedJob),
          mode: "force",
        },
      ],
    }),
  );
  expect(requested.accepted).toHaveLength(1);
  const before = queue.read();
  expect(() => transition("busy-worker", true, now)).toThrow("active or queued scheduled work");
  expect(isAgentArchivedInDatabase(database.db, "busy-worker")).toBe(false);
  expect(queue.read()).toEqual(before);
  const receipts = database.db
    .prepare("SELECT status FROM cron_run_receipts WHERE receipt_id = ?")
    .all("busy-archive");
  expect(receipts).toEqual([{ status: "running" }]);
});
