import type { EngineConnection } from "../infra/sql-connection.js";
import {
  getOrLoadSqliteDatabaseAdmissionForPath,
  publishSqliteDatabaseAdmission,
  type SqliteDatabaseAdmissionKey,
} from "../infra/sqlite-database-admission.js";
import { normalizeAgentId } from "../routing/session-key.js";
import type { AgentLifecycleState } from "./agent-lifecycle-state.types.js";
import { resolveOpenClawStateSqlitePath } from "./openclaw-state-db.paths.js";

type AgentLifecycleFact = number | "active";
export type AgentLifecycleReadOptions = { env?: NodeJS.ProcessEnv; path?: string };

function lifecycleKey(agentId: string): SqliteDatabaseAdmissionKey<AgentLifecycleFact> {
  return {
    name: `agent.lifecycle:${agentId}`,
    schemaDependent: true,
    read: (value) =>
      value === "active" || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
        ? value
        : undefined,
  };
}

/** The shared writer's normal fact transport publishes only committed lifecycle state. */
export function publishAgentLifecycleState(
  database: EngineConnection,
  state: AgentLifecycleState,
): void {
  publishSqliteDatabaseAdmission(
    database,
    lifecycleKey(state.agentId),
    state.archivedAt ?? "active",
  );
}

export function seedAgentLifecycleState(
  state: AgentLifecycleState,
  options: AgentLifecycleReadOptions = {},
): AgentLifecycleState {
  const value = getOrLoadSqliteDatabaseAdmissionForPath(
    options.path ?? resolveOpenClawStateSqlitePath(options.env),
    lifecycleKey(state.agentId),
    () => state.archivedAt ?? "active",
  );
  return {
    agentId: state.agentId,
    ...(typeof value === "number" ? { archivedAt: value } : {}),
  };
}

export function getPreparedAgentLifecycleState(
  agentId: string,
  options: AgentLifecycleReadOptions = {},
): AgentLifecycleState | undefined {
  const id = normalizeAgentId(agentId);
  const value = getOrLoadSqliteDatabaseAdmissionForPath(
    options.path ?? resolveOpenClawStateSqlitePath(options.env),
    lifecycleKey(id),
    () => undefined,
  );
  return value === undefined
    ? undefined
    : { agentId: id, ...(typeof value === "number" ? { archivedAt: value } : {}) };
}

/** Execution uses the prepared owner fact; history and ordinary database writes stay available. */
export function assertAgentExecutionAllowed(
  agentId: string,
  options: AgentLifecycleReadOptions = {},
): void {
  const state = getPreparedAgentLifecycleState(agentId, options);
  if (!state) {
    throw new Error(
      `Worker ${agentId} lifecycle is not prepared; retry after runtime preparation.`,
    );
  }
  if (state.archivedAt !== undefined) {
    throw new Error(
      `Worker ${state.agentId} is archived. Restore the worker before starting work.`,
    );
  }
}
