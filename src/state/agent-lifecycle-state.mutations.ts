import { executeSqliteQuerySync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
import type { EngineConnection } from "../infra/sql-connection.js";
import { publishAgentLifecycleState } from "./agent-lifecycle-state.facts.js";
import type { DB } from "./openclaw-state-db.generated.js";

/** Restore and native deletion settle lifecycle status in their owning shared-state transaction. */
export function deleteAgentLifecycleStateInDatabase(
  database: EngineConnection,
  agentId: string,
): void {
  executeSqliteQuerySync(
    database,
    getNodeSqliteKysely<Pick<DB, "agent_lifecycle">>(database)
      .deleteFrom("agent_lifecycle")
      .where("agent_id", "=", agentId),
  );
  publishAgentLifecycleState(database, { agentId });
}
