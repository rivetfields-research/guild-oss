import {
  executeSqliteQuerySync,
  executeSqliteQueryTakeFirstSync,
  getNodeSqliteKysely,
} from "../../infra/kysely-sync.js";
import type { EngineConnection } from "../../infra/sql-connection.js";
import type { DB as OpenClawStateKyselyDatabase } from "../../state/openclaw-state-db.generated.js";
import { parseAbsoluteTimeMs } from "../parse.js";
import {
  computeJobNextRunAtMs,
  hasActiveCronRun,
  isJobEnabled,
} from "../service/jobs-scheduling.js";
import { loadedCronStoreFromRows, loadCronRows, updateCronRuntimeRow } from "./row-codec.js";
import { prepareCronRunReceiptWriteSchema } from "./run-receipt-write-admission.js";

function query(database: EngineConnection) {
  return getNodeSqliteKysely<Pick<OpenClawStateKyselyDatabase, "cron_jobs" | "cron_run_receipts">>(
    database,
  );
}

function agentJobStores(database: EngineConnection, agentId: string): string[] {
  return executeSqliteQuerySync(
    database,
    query(database)
      .selectFrom("cron_jobs")
      .select("store_key")
      .where("agent_id", "=", agentId)
      .distinct(),
  ).rows.map((row) => row.store_key);
}

/** The lifecycle caller owns the shared transaction, including the work-admission check. */
export function assertAgentSchedulesIdleInDatabase(
  database: EngineConnection,
  agentId: string,
): void {
  const schema = prepareCronRunReceiptWriteSchema(database);
  // Legacy stores may never have admitted the optional receipt feature. Its schema owner
  // supplies the admitted fact; absence cannot hide a queued receipt.
  const receipt = schema.cronRunReceipts
    ? executeSqliteQueryTakeFirstSync(
        database,
        query(database)
          .selectFrom("cron_run_receipts")
          .select("receipt_id")
          .where("agent_id", "=", agentId)
          .where("status", "=", "running")
          .limit(1),
      )
    : undefined;
  if (receipt) {
    throw new Error(
      `Worker "${agentId}" has active or queued scheduled work. Wait for it to finish or cancel it explicitly before archiving.`,
    );
  }
  for (const storeKey of agentJobStores(database, agentId)) {
    const jobs = loadedCronStoreFromRows(loadCronRows(database, storeKey)).store.jobs;
    if (
      jobs.some(
        (job) =>
          job.agentId === agentId &&
          (hasActiveCronRun(job, false) || job.state.startupCatchupAtMs !== undefined),
      )
    ) {
      throw new Error(
        `Worker "${agentId}" has scheduled work awaiting settlement. Wait for recovery or cancellation to finish before archiving.`,
      );
    }
  }
}

/** Restore cadence and worker activation commit together; old due slots never become eligible. */
export function reconcileAgentSchedulesAfterRestoreInDatabase(
  database: EngineConnection,
  agentId: string,
  nowMs: number,
): string[] {
  const changedStores: string[] = [];
  for (const storeKey of agentJobStores(database, agentId)) {
    const jobs = loadedCronStoreFromRows(loadCronRows(database, storeKey)).store.jobs;
    let changed = false;
    for (const job of jobs) {
      if (job.agentId !== agentId || !isJobEnabled(job)) {
        continue;
      }
      const previousEnabled = job.enabled ?? true;
      job.state.scheduleActivatedAtMs = nowMs;
      delete job.state.startupCatchupAtMs;
      delete job.state.pacedNextRunAtMs;
      delete job.state.forcePreservedNextRunAtMs;
      if (
        job.schedule.kind === "at" &&
        (parseAbsoluteTimeMs(job.schedule.at) ?? Infinity) <= nowMs
      ) {
        job.enabled = false;
        job.state.nextRunAtMs = undefined;
        job.state.workerArchiveReviewRequiredAtMs = nowMs;
      } else {
        job.state.nextRunAtMs = computeJobNextRunAtMs(job, nowMs);
      }
      job.updatedAtMs = nowMs;
      updateCronRuntimeRow(database, storeKey, job, previousEnabled);
      changed = true;
    }
    if (changed) {
      changedStores.push(storeKey);
    }
  }
  return changedStores;
}
