import {
  assertAgentSchedulesIdleInDatabase,
  reconcileAgentSchedulesAfterRestoreInDatabase,
} from "../cron/store/agent-lifecycle.worker.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
import type { EngineConnection } from "../infra/sql-connection.js";
import { publishAgentLifecycleState } from "./agent-lifecycle-state.facts.js";
import { deleteAgentLifecycleStateInDatabase } from "./agent-lifecycle-state.mutations.js";
import { readAgentLifecycleStateInDatabase } from "./agent-lifecycle-state.read.js";
import type { AgentLifecycleTransition } from "./agent-lifecycle-state.types.js";
import type { DB } from "./openclaw-state-db.generated.js";

type LifecycleDatabase = Pick<DB, "agent_lifecycle">;

/** Called inside the shared worker's synchronous state transaction. */
export function setAgentArchivedInDatabase(
  database: EngineConnection,
  input: { agentId: string; archived: boolean; nowMs: number },
): AgentLifecycleTransition {
  const previous = readAgentLifecycleStateInDatabase(database, input.agentId);
  if ((previous.archivedAt !== undefined) === input.archived) {
    publishAgentLifecycleState(database, previous);
    return { state: previous, changed: false, cronStoreKeys: [] };
  }
  const db = getNodeSqliteKysely<LifecycleDatabase>(database);
  if (input.archived) {
    const placement = executeSqliteQuerySync(
      database,
      getNodeSqliteKysely<Pick<DB, "worker_session_placements">>(database)
        .selectFrom("worker_session_placements")
        .select("session_id")
        .where("agent_id", "=", input.agentId)
        .where("turn_claim_id", "is not", null)
        .limit(1),
    ).rows[0];
    if (placement) {
      throw new Error(
        `Worker ${input.agentId} has an active local or remote turn in session ${placement.session_id}. Wait for it to finish before archiving.`,
      );
    }
    assertAgentSchedulesIdleInDatabase(database, input.agentId);
    executeSqliteQuerySync(
      database,
      db.insertInto("agent_lifecycle").values({
        agent_id: input.agentId,
        archived_at_ms: input.nowMs,
      }),
    );
    const state = { agentId: input.agentId, archivedAt: input.nowMs };
    publishAgentLifecycleState(database, state);
    return { state, changed: true, cronStoreKeys: [] };
  }

  // Schedule activation and restored execution become visible from the same commit.
  const cronStoreKeys = reconcileAgentSchedulesAfterRestoreInDatabase(
    database,
    input.agentId,
    input.nowMs,
  );
  const state = { agentId: input.agentId };
  deleteAgentLifecycleStateInDatabase(database, input.agentId);
  return { state, changed: true, cronStoreKeys };
}
