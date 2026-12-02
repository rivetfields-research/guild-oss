// Auto-disabled state rendering for the Automations (cron) table.
// Lives beside view.test.ts, which sits at the max-lines cap.
import { expect, it } from "vitest";
import {
  createCronViewJob as createJob,
  renderCronView as renderView,
} from "./view.test-support.ts";

it("labels an auto-disabled job distinctly from an operator pause", () => {
  const paused = createJob("job-paused", { enabled: false });
  const autoDisabled = createJob("job-auto", {
    enabled: false,
    state: {
      lastRunStatus: "error",
      lastError: "provider exploded",
      autoDisabled: { reason: "consecutive-failures", atMs: 1, consecutiveErrors: 10 },
    },
  });
  const container = renderView({ jobs: [paused, autoDisabled] });
  const pausedRow = container.querySelector("[data-test-id='cron-row-job-paused']");
  expect(pausedRow?.textContent).toContain("Paused");
  expect(pausedRow?.querySelector(".cron-table__state--paused")?.getAttribute("aria-label")).toBe(
    "Paused",
  );
  const autoDisabledRow = container.querySelector("[data-test-id='cron-row-job-auto']");
  const note = autoDisabledRow?.querySelector("[data-test-id='cron-row-auto-disabled-job-auto']");
  expect(note?.textContent?.trim()).toBe("Auto-disabled · 10 run failures");
  expect(note?.getAttribute("title")).toBe("provider exploded");
  // Escalated failure keeps a visible error marker even though the job is disabled.
  expect(
    autoDisabledRow?.querySelector(".cron-table__state--error")?.getAttribute("aria-label"),
  ).toBe("Auto-disabled · 10 run failures");
});

it("shows the review requirement for a one-shot missed while its worker was archived", () => {
  const job = createJob("missed-one-shot", {
    enabled: false,
    state: {
      workerArchiveReviewRequiredAtMs: 1,
      lastError: "Worker archive prevented this one-shot.",
    },
  });
  const container = renderView({ jobs: [job] });
  const row = container.querySelector("[data-test-id='cron-row-missed-one-shot']");
  expect(row?.textContent).toContain("Review required after worker restore");
  expect(row?.querySelector(".cron-table__state")?.getAttribute("aria-label")).toBe(
    "Review required after worker restore",
  );
  expect(row?.querySelector(".cron-table__paused-note")?.getAttribute("title")).toContain(
    "Review and reschedule",
  );
});
