import { createSqliteWorkerWriteAdmission } from "../infra/sqlite-worker-store.js";
import { normalizeAgentId } from "../routing/session-key.js";
import {
  getPreparedAgentLifecycleState,
  seedAgentLifecycleState,
  type AgentLifecycleReadOptions,
} from "./agent-lifecycle-state.facts.js";
import type {
  AgentLifecycleState,
  AgentLifecycleTransition,
} from "./agent-lifecycle-state.types.js";
import { captureOpenClawStateWorkerContext } from "./openclaw-state-worker-context.js";

export {
  assertAgentExecutionAllowed,
  getPreparedAgentLifecycleState,
} from "./agent-lifecycle-state.facts.js";
export type { AgentLifecycleReadOptions } from "./agent-lifecycle-state.facts.js";
export type {
  AgentLifecycleState,
  AgentLifecycleTransition,
} from "./agent-lifecycle-state.types.js";

export async function readAgentLifecycleStateInWorker(
  agentId: string,
  options: AgentLifecycleReadOptions = {},
): Promise<AgentLifecycleState> {
  const id = normalizeAgentId(agentId);
  const cached = getPreparedAgentLifecycleState(id, options);
  if (cached) {
    return cached;
  }
  const context = captureOpenClawStateWorkerContext(options);
  const { executeOpenClawStateWorker } = await import("./openclaw-state-worker-store.js");
  const state = await executeOpenClawStateWorker(context, {
    type: "agentLifecycle.read",
    input: { agentId: id },
  });
  return seedAgentLifecycleState(state, options);
}

export async function listAgentLifecycleStates(
  options: AgentLifecycleReadOptions = {},
): Promise<AgentLifecycleState[]> {
  const context = captureOpenClawStateWorkerContext(options);
  const { executeOpenClawStateWorker } = await import("./openclaw-state-worker-store.js");
  return executeOpenClawStateWorker(context, { type: "agentLifecycle.list", input: undefined });
}

/** Gateway startup prepares the roster before execution/recovery admission becomes available. */
export async function hydrateAgentLifecycleStates(
  agentIds: readonly string[],
  options: AgentLifecycleReadOptions = {},
): Promise<void> {
  const archived = new Map(
    (await listAgentLifecycleStates(options)).map((state) => [state.agentId, state]),
  );
  for (const agentId of new Set([...agentIds.map(normalizeAgentId), ...archived.keys()])) {
    seedAgentLifecycleState(archived.get(agentId) ?? { agentId }, options);
  }
}

export async function setAgentArchived(
  input: { agentId: string; archived: boolean; nowMs?: number },
  options: AgentLifecycleReadOptions & { assertCurrent: () => void },
): Promise<AgentLifecycleTransition> {
  const context = captureOpenClawStateWorkerContext(options);
  const assertCurrent = () => {
    context.admission.assertCurrent();
    options.assertCurrent();
  };
  const { runOpenClawStateWorkerOperation } = await import("./openclaw-state-worker-store.js");
  return runOpenClawStateWorkerOperation(
    context,
    (scope) =>
      scope.execute({
        type: "agentLifecycle.setArchived",
        input: {
          agentId: normalizeAgentId(input.agentId),
          archived: input.archived,
          nowMs: input.nowMs ?? Date.now(),
        },
      }),
    {
      assertCurrent,
      createAdmission: createSqliteWorkerWriteAdmission(assertCurrent, [
        context.admission.databasePath,
      ]),
    },
  );
}
