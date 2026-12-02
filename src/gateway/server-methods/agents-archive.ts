import {
  ErrorCodes,
  errorShape,
  validateAgentsLifecycleParams,
} from "../../../packages/gateway-protocol/src/index.js";
import { withAgentLifecycleMutation } from "../../agents/agent-lifecycle-registry.js";
import { listAgentIds, tryResolveAmbientOwnerAgentId } from "../../agents/agent-scope-config.js";
import { listExecSessionsForCancellation } from "../../agents/bash-process-registry.js";
import {
  hasCompletedMainSessionRecoveryOutcome,
  inspectMainRestartRecoveryRolloverEligibility,
  isMainSessionRecoveryPending,
} from "../../agents/main-session-recovery/main-session-recovery-state.js";
import { listSubagentRunsForRequester } from "../../agents/subagents/registry/subagent-registry-read.js";
import { isRetainedUnendedSubagentRun } from "../../agents/subagents/registry/subagent-run-liveness.js";
import { withConfigMutationExclusive } from "../../config/config.js";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import { hasMainSessionRecoveryClaim } from "../../config/sessions/restart-recovery-state.js";
import { readSessionEntrySummariesInWorker } from "../../config/sessions/session-entry-read-runtime.js";
import { hasQueuedSessionInputs } from "../../config/sessions/session-pending-input-history.js";
import type { InternalSessionEntry } from "../../config/sessions/types.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { getAgentRunContext, listLiveAgentRunIds } from "../../infra/agent-run-registry.js";
import { normalizeAgentIdStrict } from "../../routing/session-key.js";
import { reserveIdleAgentWorkAdmissions } from "../../sessions/session-lifecycle-admission.js";
import { readAgentDeletionJournalStatusInWorker } from "../../state/agent-deletion-journal.read.js";
import {
  readAgentLifecycleStateInWorker,
  setAgentArchived,
} from "../../state/agent-lifecycle-state.js";
import { isReservedSystemAgentId } from "../../system-agent/agent-id.js";
import { chatRunBelongsToAgent } from "../chat-run-owner.js";
import { captureAmbientGatewayOperatorAuthority } from "../operator-invocation-authority.js";
import { isConfiguredAgent } from "./agents-config-mutations.js";
import type { GatewayRequestContext, GatewayRequestHandlerOptions } from "./types.js";
import { assertValidParams } from "./validation.js";

function pendingRecovery(entry: InternalSessionEntry, key: string): boolean {
  if (entry.mainRestartRecovery?.tombstone) {
    return inspectMainRestartRecoveryRolloverEligibility(entry).eligible;
  }
  return (
    isMainSessionRecoveryPending(entry, key) ||
    (hasMainSessionRecoveryClaim(entry) && !hasCompletedMainSessionRecoveryOutcome(entry))
  );
}

/** Read existing execution/recovery owners; refusal never settles or cancels their work. */
async function assertWorkerIdle(
  agentId: string,
  cfg: OpenClawConfig,
  context: GatewayRequestContext,
): Promise<void> {
  const defaultAgentId = tryResolveAmbientOwnerAgentId(cfg);
  const belongs = (run: { agentId?: string; sessionKey?: string }) =>
    chatRunBelongsToAgent({ ...run, defaultAgentId }, agentId);
  const assertLiveIdle = () => {
    if (
      [...context.chatAbortControllers.values(), ...context.chatQueuedTurns.values()].some(
        belongs,
      ) ||
      listLiveAgentRunIds().some((id) => {
        const run = getAgentRunContext(id);
        return run && belongs(run);
      }) ||
      listExecSessionsForCancellation().some(
        (process) => belongs(process) && (!process.exited || process.finalizing),
      )
    ) {
      throw new Error(
        `Worker ${agentId} has active or queued work. Wait for it to finish or cancel it explicitly before archiving.`,
      );
    }
  };
  assertLiveIdle();
  const storePath = resolveSessionStorePathCore(cfg.session?.store, { agentId });
  const entries = await readSessionEntrySummariesInWorker({ agentId, storePath });
  for (const { sessionKey, entry } of entries) {
    if (!belongs({ sessionKey })) {
      continue;
    }
    if (pendingRecovery(entry, sessionKey)) {
      throw new Error(
        `Worker ${agentId} has pending recovery in ${sessionKey}. Review or finish that recovery before archiving; nothing was cancelled.`,
      );
    }
    if (
      listSubagentRunsForRequester(sessionKey, { requesterAgentId: agentId }).some((run) =>
        isRetainedUnendedSubagentRun(run),
      )
    ) {
      throw new Error(
        `Worker ${agentId} has active or delegated work in ${sessionKey}. Wait for it to settle before archiving.`,
      );
    }
    if (
      await hasQueuedSessionInputs({ agentId, storePath, sessionKey, sessionId: entry.sessionId })
    ) {
      throw new Error(
        `Worker ${agentId} has queued input in ${sessionKey}. Review or finish it before archiving; nothing was cancelled.`,
      );
    }
  }
  await context.cron.assertAgentSourcesIdle(agentId);
  assertLiveIdle();
}

export async function changeWorkerArchive(
  options: GatewayRequestHandlerOptions,
  archived: boolean,
): Promise<void> {
  const { params, respond, context } = options;
  const method = archived ? "agents.archive" : "agents.restore";
  if (!assertValidParams(params, validateAgentsLifecycleParams, method, respond)) {
    return;
  }
  const normalized = normalizeAgentIdStrict(params.agentId);
  if (!normalized.ok) {
    respond(
      false,
      undefined,
      errorShape(ErrorCodes.INVALID_REQUEST, "A valid worker ID is required."),
    );
    return;
  }
  const agentId = normalized.value;
  const caller = await captureAmbientGatewayOperatorAuthority({
    missingBindingError: () => new Error("Worker lifecycle changes require the owning Gateway."),
    retainInherited: true,
  });
  const assertCurrent = () => {
    options.signal?.throwIfAborted();
    options.sessionMutationCommitGuard?.();
    caller.assertInvocationCurrent?.();
    caller.authority?.assertCurrent();
    if (
      options.hasCurrentClientAuthority?.() === false ||
      !caller.authority?.scopes.includes("operator.admin")
    ) {
      throw new Error("Worker lifecycle changes require current Gateway admin authority.");
    }
  };
  try {
    const result = await withAgentLifecycleMutation(agentId, () =>
      withConfigMutationExclusive(async (cfg) => {
        assertCurrent();
        if (!isConfiguredAgent(cfg, agentId)) {
          throw new Error(`Worker ${agentId} is not configured.`);
        }
        if (
          isReservedSystemAgentId(agentId) ||
          (archived && agentId === tryResolveAmbientOwnerAgentId(cfg))
        ) {
          throw new Error(
            "The system/default worker cannot be archived. Select another default first.",
          );
        }
        if ((await readAgentDeletionJournalStatusInWorker(agentId)) !== "absent") {
          throw new Error(
            `Worker ${agentId} has pending deletion. Resolve its native cleanup before changing lifecycle state.`,
          );
        }
        const previous = await readAgentLifecycleStateInWorker(agentId);
        if (archived && previous.archivedAt === undefined) {
          const states = await Promise.all(
            listAgentIds(cfg).map((id) => readAgentLifecycleStateInWorker(id)),
          );
          if (states.filter((state) => state.archivedAt === undefined).length <= 1) {
            throw new Error(
              "The last active worker cannot be archived. Restore another worker first.",
            );
          }
        }
        const release =
          archived && previous.archivedAt === undefined
            ? reserveIdleAgentWorkAdmissions({ agentId })
            : undefined;
        try {
          if (archived && previous.archivedAt === undefined) {
            await assertWorkerIdle(agentId, cfg, context);
          }
          return await setAgentArchived({ agentId, archived }, { assertCurrent });
        } finally {
          release?.();
        }
      }),
    );
    // Keyless invalidation preserves the existing agent-read authorization boundary.
    context.broadcast("agents.changed", {});
    try {
      await context.cron.notifyAgentLifecycleChanged(result.cronStoreKeys);
    } catch (error) {
      throw new Error(
        `Worker ${agentId} is ${archived ? "archived" : "restored"}, but scheduled source refresh did not finish. Retry ${archived ? "Archive" : "Restore"} to finish cleanup. ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    assertCurrent();
    respond(true, { ok: true, ...result.state }, undefined);
  } catch (error) {
    respond(
      false,
      undefined,
      errorShape(ErrorCodes.UNAVAILABLE, error instanceof Error ? error.message : String(error)),
    );
  } finally {
    caller.release?.();
  }
}
