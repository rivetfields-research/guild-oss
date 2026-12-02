import { executeSqliteQuerySync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
import type { EngineConnection } from "../infra/sql-connection.js";
import type { AgentLifecycleState } from "./agent-lifecycle-state.types.js";
import type { DB } from "./openclaw-state-db.generated.js";

type LifecycleDatabase = Pick<DB, "agent_lifecycle">;

export function readAgentLifecycleStateInDatabase(
  database: EngineConnection,
  agentId: string,
): AgentLifecycleState {
  const row = executeSqliteQuerySync(
    database,
    getNodeSqliteKysely<LifecycleDatabase>(database)
      .selectFrom("agent_lifecycle")
      .select("archived_at_ms")
      .where("agent_id", "=", agentId),
  ).rows[0];
  return { agentId, ...(row ? { archivedAt: row.archived_at_ms } : {}) };
}

export function isAgentArchivedInDatabase(database: EngineConnection, agentId: string): boolean {
  return readAgentLifecycleStateInDatabase(database, agentId).archivedAt !== undefined;
}

/** Native transaction owners check the same canonical status immediately before execution. */
export function assertAgentExecutionAllowedInDatabase(
  database: EngineConnection,
  agentId: string,
): void {
  if (isAgentArchivedInDatabase(database, agentId)) {
    throw new Error(`Worker ${agentId} is archived. Restore the worker before starting work.`);
  }
}

export function listAgentLifecycleStatesInDatabase(
  database: EngineConnection,
): AgentLifecycleState[] {
  return executeSqliteQuerySync(
    database,
    getNodeSqliteKysely<LifecycleDatabase>(database)
      .selectFrom("agent_lifecycle")
      .selectAll()
      .orderBy("agent_id"),
  ).rows.map((row) => ({ agentId: row.agent_id, archivedAt: row.archived_at_ms }));
}

export function readArchivedAgentIdsInDatabase(database: EngineConnection): Set<string> {
  return new Set(listAgentLifecycleStatesInDatabase(database).map((state) => state.agentId));
}
