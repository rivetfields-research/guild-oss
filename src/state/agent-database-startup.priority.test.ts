import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import { withAgentDatabaseStartupAdmission } from "./agent-database-startup.js";
import { readAgentDeletionJournalStatusInWorker } from "./agent-deletion-journal.read.js";

const tempDirTracker = useAutoCleanupTempDirTracker(afterEach);
const admissionState = vi.hoisted(() => ({ prepared: [] as string[], failed: [] as string[] }));

// mock-isolation: replace only the journal transport so preparation runs without starting workers.
vi.mock("./agent-deletion-journal.read.js", () => ({
  readAgentDeletionJournalStatusInWorker: vi.fn(),
}));

vi.mock("./agent-database-admission.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agent-database-admission.js")>();
  return {
    ...actual,
    preparePendingAgentDatabase: vi.fn<typeof actual.preparePendingAgentDatabase>(
      async (refusal, _options, run) => {
        await run();
        admissionState.prepared.push(refusal.agentId);
      },
    ),
    failPendingAgentDatabase: vi.fn<typeof actual.failPendingAgentDatabase>((refusal) => {
      admissionState.failed.push(refusal.agentId);
    }),
    readAgentDatabaseAdmissionRefusal: vi.fn(() => undefined),
  };
});

vi.mock("../infra/sqlite-readonly-worker.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../infra/sqlite-readonly-worker.js")>();
  return {
    ...actual,
    withSqliteReadOnlyWorkerScope: vi.fn(async (operation: () => Promise<unknown>) => operation()),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(readAgentDeletionJournalStatusInWorker).mockReset().mockResolvedValue("absent");
  admissionState.prepared = [];
  admissionState.failed = [];
});

afterEach(() => vi.useRealTimers());

const FLEET = ["alpha", "beta", "main", "slide-forge", "zeta"];

async function prepareFleet(options: { openMain?: () => Promise<void>; advanceMs: number }) {
  const env = { OPENCLAW_STATE_DIR: tempDirTracker.make("priority-") };
  const events: string[] = [];
  await withAgentDatabaseStartupAdmission(async (admission) => {
    const lifetime = admission.adopt();
    try {
      admission.scheduling(env, [], new Set(FLEET), ["main"]);
      admission.defer({
        env,
        inspections: FLEET.map((agentId) => {
          const pathname = path.join(env.OPENCLAW_STATE_DIR, `${agentId}.sqlite`);
          fs.writeFileSync(pathname, "");
          return {
            target: { agentId, path: pathname },
            result: Promise.resolve({ incompatible: [], indeterminate: [] }),
          };
        }),
        reason: "startup priority regression",
      });
      admission.activate({
        isCurrent: () => true,
        preparationReady: Promise.resolve(),
        openAgent: async ({ agentId }) => {
          events.push(`open:${agentId}`);
          if (agentId === "main" && options.openMain) {
            await options.openMain();
          }
        },
        migrateAgent: async () => {},
        // Publication refreshes secrets and models; make each one take real time.
        publishAgent: async ({ agentId }) => {
          await new Promise((resolve) => {
            setTimeout(resolve, 1_000);
          });
          events.push(`published:${agentId}`);
        },
      });
      await vi.advanceTimersByTimeAsync(options.advanceMs);
      await admission.pendingPreparation;
    } finally {
      await lifetime.stop();
    }
  });
  return events;
}

it("admits the Chief before any other agent starts writable preparation", async () => {
  const events = await prepareFleet({ advanceMs: 10_000 });
  expect(admissionState.failed).toEqual([]);
  expect(admissionState.prepared[0]).toBe("main");
  expect(admissionState.prepared.toSorted()).toEqual(FLEET.toSorted());
  expect(events.slice(0, 2)).toEqual(["open:main", "published:main"]);
});

it("lets the fleet continue when the Chief's preparation stalls", async () => {
  let releaseMain: () => void = () => {};
  const events = await prepareFleet({
    openMain: () =>
      new Promise<void>((resolve) => {
        releaseMain = resolve;
        // Release well after the fleet's bounded wait so the rest is not held hostage.
        setTimeout(resolve, 45_000);
      }),
    advanceMs: 60_000,
  });
  releaseMain();
  expect(admissionState.failed).toEqual([]);
  expect(admissionState.prepared.toSorted()).toEqual(FLEET.toSorted());
  expect(events.indexOf("published:alpha")).toBeLessThan(events.indexOf("published:main"));
});
