import { expect, it } from "vitest";
import type { CronJob } from "../types.js";
import { applyDeclarativeJobSpec, applyJobPatch, createJob } from "./jobs.js";

const now = Date.parse("2026-11-14T12:00:00.000Z");

function pausedOneShot(): CronJob {
  return {
    id: "archive-review",
    name: "Synthetic one-shot",
    agentId: "worker",
    enabled: false,
    createdAtMs: now - 120_000,
    updatedAtMs: now,
    schedule: { kind: "at", at: new Date(now - 60_000).toISOString() },
    sessionTarget: "isolated",
    wakeMode: "next-heartbeat",
    payload: { kind: "command", argv: ["echo", "synthetic"] },
    delivery: { mode: "none" },
    state: { workerArchiveReviewRequiredAtMs: now },
  };
}

it("keeps an expired one-shot paused through automatic declaration convergence until explicit review", () => {
  const job = pausedOneShot();
  applyDeclarativeJobSpec(
    job,
    { ...job, enabled: true, state: {} },
    {
      enabledExplicit: true,
      nowMs: now + 1,
      defaultAgentId: "keeper",
    },
  );
  expect(job.enabled).toBe(false);
  expect(job.state.workerArchiveReviewRequiredAtMs).toBe(now);

  applyJobPatch(job, { name: "Renamed without schedule review" });
  expect(job.state.workerArchiveReviewRequiredAtMs).toBe(now);
  applyJobPatch(
    job,
    {
      enabled: true,
      schedule: { kind: "at", at: new Date(now + 60_000).toISOString() },
    },
    { scheduleValidationNowMs: now, defaultAgentId: "keeper" },
  );
  expect(job.enabled).toBe(true);
  expect(job.state.workerArchiveReviewRequiredAtMs).toBeUndefined();
});

it("does not accept creation or state-patch claims about archive review", () => {
  const input = {
    ...pausedOneShot(),
    enabled: true,
    schedule: { kind: "at" as const, at: new Date(now + 60_000).toISOString() },
    state: { lastError: "synthetic", workerArchiveReviewRequiredAtMs: now },
  };
  const created = createJob({ deps: { nowMs: () => now, defaultAgentId: "keeper" } }, input);
  expect(created.state.workerArchiveReviewRequiredAtMs).toBeUndefined();

  const job = pausedOneShot();
  const forged = {
    state: { lastError: "ordinary state edit", workerArchiveReviewRequiredAtMs: undefined },
  };
  applyJobPatch(job, forged);
  expect(job.state.workerArchiveReviewRequiredAtMs).toBe(now);
  expect(job.state.lastError).toBe("ordinary state edit");
});
