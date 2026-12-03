// Owns delegated system-agent authorization and exact-proposal completion.
import { randomUUID } from "node:crypto";
import { getGatewayToolCallerIdentity } from "../../agents/tools/gateway-caller-context.js";
import {
  getActiveAgentRunDelegatedAuthority,
  validateAgentRunDelegatedAuthority,
} from "../../infra/agent-run-registry.js";
import { fitsSystemAgentApprovalDescription } from "../../infra/approval-presentation.js";
import type { ExecApprovalDecision } from "../../infra/exec-approvals.js";
import {
  SYSTEM_AGENT_APPROVAL_DECISIONS,
  SYSTEM_AGENT_APPROVAL_TIMEOUT_MS,
  type SystemAgentApprovalApplicationStatus,
  type SystemAgentApprovalResolved,
  type SystemAgentApprovalRequestPayload,
} from "../../infra/system-agent-approvals.js";
import { getPluginRuntimeGatewayRequestScope } from "../../plugins/runtime/gateway-request-scope.js";
import { runWithGatewayIndependentRootWorkContinuation } from "../../process/gateway-work-admission.js";
import { createDeferredCore } from "../../shared/deferred.js";
import { describeSystemAgentPersistentOperation } from "../../system-agent/operations.js";
import { SYSTEM_AGENT_APPROVAL_TERMINAL_MESSAGES } from "../../system-agent/operator-approval.js";
import type { AgentRuntimeDelegatedAuthority } from "../agent-runtime-identity-token.js";
import { retainGatewayDeviceRevocation } from "../device-revocation.js";
import { ApprovalObserverClosedError } from "../exec-approval-lifecycle.js";
import { sameWorkerSessionTurnClaim } from "../worker-environments/placement-record.js";
import {
  broadcastApprovalResolvedEvent,
  buildRequestedApprovalEvent,
  handlePendingApprovalRequest,
} from "./approval-shared.js";
import type { GatewaySystemAgentSession } from "./shared-types.js";
import { runSystemAgentGatewayTask } from "./system-agent-execution.js";
import type { GatewayRequestContext } from "./types.js";

function sameApprovalAuthority(
  left: AgentRuntimeDelegatedAuthority,
  right: AgentRuntimeDelegatedAuthority,
): boolean {
  if (
    left.kind !== right.kind ||
    left.claimId !== right.claimId ||
    left.lifecycleGeneration !== right.lifecycleGeneration ||
    left.operationalRunInstance.instanceId !== right.operationalRunInstance.instanceId ||
    left.operationalRunInstance.runId !== right.operationalRunInstance.runId
  ) {
    return false;
  }
  return left.kind === "worker" && right.kind === "worker"
    ? sameWorkerSessionTurnClaim(left.turnClaim, right.turnClaim)
    : true;
}

async function retireSystemAgentProposal(
  session: GatewaySystemAgentSession,
  manager: GatewayRequestContext["systemAgentApprovalManager"],
  proposalHash: string,
): Promise<void> {
  try {
    const pending = session.pendingApproval;
    if (pending?.proposalHash === proposalHash) {
      // Retire the exact local owner before closing its record; storage failure cannot retain it.
      session.pendingApproval = undefined;
      await manager?.forceDenyIfRuntimeAuthorityClosed(pending.id);
    }
  } finally {
    await session.engine.resolveOperatorApproval(null, proposalHash, undefined, "cancelled");
  }
}

async function reconcileSystemAgentApproval(
  session: GatewaySystemAgentSession,
  manager: GatewayRequestContext["systemAgentApprovalManager"],
  authority: AgentRuntimeDelegatedAuthority,
): Promise<GatewaySystemAgentSession["pendingApproval"]> {
  const pending = session.pendingApproval;
  if (!pending) {
    return undefined;
  }
  const closed = await manager?.forceDenyIfRuntimeAuthorityClosed(pending.id);
  const snapshot = await manager?.getSnapshot(pending.id);
  if (
    !closed &&
    snapshot &&
    (snapshot.resolvedAtMs === undefined || snapshot.decision === "allow-once") &&
    snapshot.agentRuntimeDelegatedAuthority &&
    sameApprovalAuthority(snapshot.agentRuntimeDelegatedAuthority, authority) &&
    session.engine.getPendingOperatorProposal()?.hash === pending.proposalHash
  ) {
    return pending;
  }
  // A new run cannot inherit even a still-live run's proposal. Retire it before input;
  // skip a second store transition when the registry already closed the record above.
  await retireSystemAgentProposal(session, closed ? undefined : manager, pending.proposalHash);
  return undefined;
}

function retainApproverAuthority(): (() => void) | undefined {
  try {
    return retainGatewayDeviceRevocation(
      getPluginRuntimeGatewayRequestScope()?.hasCurrentClientAuthority,
    );
  } catch {
    // Not current: the apply rechecks the same authority and refuses the change.
    return undefined;
  }
}

type DelegatedProposalResolver = (
  proposal: NonNullable<
    ReturnType<GatewaySystemAgentSession["engine"]["getPendingOperatorProposal"]>
  >,
) => Promise<
  | ({ kind: "approval" } & NonNullable<GatewaySystemAgentSession["pendingApproval"]>)
  | {
      kind: "completed";
      reply: NonNullable<
        Awaited<ReturnType<GatewaySystemAgentSession["engine"]["resolveOperatorApproval"]>>
      >;
    }
>;

export async function prepareDelegatedSystemAgentApproval(params: {
  context: GatewayRequestContext;
  sessions: Map<string, GatewaySystemAgentSession>;
  session: GatewaySystemAgentSession;
  sessionId: string;
  delegation: {
    agentId?: string;
    sessionKey?: string;
    turnSourceChannel?: string;
    turnSourceTo?: string;
    turnSourceAccountId?: string;
    turnSourceThreadId?: string | number;
  };
}): Promise<DelegatedProposalResolver> {
  const callerIdentity = getGatewayToolCallerIdentity();
  const approvalAuthority =
    callerIdentity?.approvalAuthority ??
    (callerIdentity?.operationalRunInstance
      ? getActiveAgentRunDelegatedAuthority(callerIdentity.operationalRunInstance)
      : undefined);
  if (!approvalAuthority) {
    throw new Error("delegated OpenClaw approval requires an active run authority");
  }
  const runtimeApprovalAuthority: AgentRuntimeDelegatedAuthority = callerIdentity?.workerTurnClaim
    ? { kind: "worker", ...approvalAuthority, turnClaim: callerIdentity.workerTurnClaim }
    : { kind: "local", ...approvalAuthority };
  const isAuthorityActive = () => {
    if (
      !validateAgentRunDelegatedAuthority(approvalAuthority) ||
      callerIdentity?.approvalAuthorityCheck?.() === false ||
      callerIdentity?.receiptAuthority?.() === false ||
      callerIdentity?.approvalSignals?.some((signal) => signal.aborted) ||
      (callerIdentity?.gatewayContextResolver && !callerIdentity.gatewayContextResolver())
    ) {
      return false;
    }
    return (
      runtimeApprovalAuthority.kind === "local" ||
      (callerIdentity !== undefined &&
        params.context.validateAgentRuntimeApprovalAuthority?.({
          kind: "agentRuntime",
          agentId: callerIdentity.agentId,
          sessionKey: callerIdentity.sessionKey,
          operationalRunInstance: runtimeApprovalAuthority.operationalRunInstance,
          delegatedAuthority: runtimeApprovalAuthority,
        }) === true)
    );
  };
  const assertLiveApprovalAuthority = () => {
    if (!isAuthorityActive() || params.sessions.get(params.sessionId) !== params.session) {
      throw new Error(
        `${SYSTEM_AGENT_APPROVAL_TERMINAL_MESSAGES.cancelled} The system-agent approval authority is no longer active.`,
      );
    }
  };
  const manager = params.context.systemAgentApprovalManager;
  assertLiveApprovalAuthority();
  await reconcileSystemAgentApproval(params.session, manager, runtimeApprovalAuthority);
  assertLiveApprovalAuthority();

  return async function resolveProposal(
    proposal: Parameters<DelegatedProposalResolver>[0],
    corrective = false,
  ): ReturnType<DelegatedProposalResolver> {
    const withProposalFailureCleanup = async <T>(resolve: () => Promise<T>): Promise<T> => {
      try {
        return await resolve();
      } catch (error) {
        // Entry, registration, and apply failures all retire this exact proposal.
        // Otherwise a later run can inherit it without the failed run's authority.
        if (params.sessions.get(params.sessionId) === params.session) {
          await retireSystemAgentProposal(params.session, manager, proposal.hash);
        }
        throw error;
      }
    };
    return await withProposalFailureCleanup(async (): ReturnType<DelegatedProposalResolver> => {
      assertLiveApprovalAuthority();
      if (params.session.pendingApproval) {
        const pending = await reconcileSystemAgentApproval(
          params.session,
          manager,
          runtimeApprovalAuthority,
        );
        if (pending?.proposalHash === proposal.hash) {
          return { kind: "approval", ...pending };
        }
        throw new Error("The settings change is no longer pending. Retry the request.");
      }
      const applyDecision = async (
        decision: ExecApprovalDecision | null,
        terminalStatus?: "expired" | "cancelled",
      ) => {
        if (decision && decision !== "deny") {
          assertLiveApprovalAuthority();
        }
        return await params.session.engine.resolveOperatorApproval(
          decision,
          proposal.hash,
          assertLiveApprovalAuthority,
          terminalStatus,
        );
      };
      const resolveCorrection = async (
        reply: NonNullable<Awaited<ReturnType<typeof applyDecision>>>,
      ): Promise<Awaited<ReturnType<DelegatedProposalResolver>> | undefined> => {
        if (
          proposal.operation.kind !== "config-set" &&
          proposal.operation.kind !== "config-unset" &&
          proposal.operation.kind !== "config-set-ref"
        ) {
          return undefined;
        }
        const correction = params.session.engine.getPendingOperatorProposal();
        if (reply.applied === true || !correction) {
          return undefined;
        }
        const active =
          isAuthorityActive() && params.sessions.get(params.sessionId) === params.session;
        if (corrective || !active) {
          await retireSystemAgentProposal(params.session, manager, correction.hash);
          const notice = active
            ? "The repair stopped after one corrective attempt. Check the current settings before making a new request."
            : "The correction was cancelled because its approval ended. Check the current settings before making a new request.";
          params.session.engine.noteAssistantMessage(notice);
          return { kind: "completed", reply: { ...reply, text: `${reply.text}\n\n${notice}` } };
        }
        const resolution = await resolveProposal(correction, true);
        const retainWriteReport = (result: typeof reply) => ({
          ...result,
          text: `${reply.text}\n\n${result.text}`,
        });
        return resolution.kind === "completed"
          ? { kind: "completed", reply: retainWriteReport(resolution.reply) }
          : { ...resolution, completion: resolution.completion.then(retainWriteReport) };
      };
      // Guild carries this difference from upstream OpenClaw (#153): a change to Guild's own
      // settings always waits for the owner, whatever the requesting agent's shell-command
      // approval posture is. Upstream applies it at once for a Full Access caller.
      // callerIdentity.fullPermission therefore no longer decides anything here; its
      // producers stay as upstream has them, to keep the carried diff small.
      if (!manager) {
        throw new Error("OpenClaw approval registry unavailable");
      }
      const description = describeSystemAgentPersistentOperation(proposal.operation);
      if (
        proposal.operation.kind === "create-agents" &&
        !fitsSystemAgentApprovalDescription(description)
      ) {
        await retireSystemAgentProposal(params.session, manager, proposal.hash);
        return {
          kind: "completed",
          reply: {
            text: "This batch is too large to show every worker on one approval card. Use shorter names or purposes, or submit a smaller batch.",
            action: "none",
            applied: false,
          },
        };
      }
      const request: SystemAgentApprovalRequestPayload = {
        title: "Settings change",
        description,
        command: description,
        proposalHash: proposal.hash,
        allowedDecisions: SYSTEM_AGENT_APPROVAL_DECISIONS,
        agentId: params.delegation.agentId ?? null,
        sessionKey: params.delegation.sessionKey ?? null,
        sessionId: params.sessionId,
        turnSourceChannel: params.delegation.turnSourceChannel ?? null,
        turnSourceTo: params.delegation.turnSourceTo ?? null,
        turnSourceAccountId: params.delegation.turnSourceAccountId ?? null,
        turnSourceThreadId: params.delegation.turnSourceThreadId ?? null,
        runId: callerIdentity?.operationalRunInstance?.runId ?? null,
      };
      const record = manager.create(
        request,
        SYSTEM_AGENT_APPROVAL_TIMEOUT_MS,
        `system-agent:${randomUUID()}`,
      );
      const completion =
        createDeferredCore<NonNullable<Awaited<ReturnType<typeof applyDecision>>>>();
      const pendingApproval = {
        id: record.id,
        proposalHash: proposal.hash,
        completion: completion.promise,
      };
      const cancelledReply = {
        text: SYSTEM_AGENT_APPROVAL_TERMINAL_MESSAGES.cancelled,
        action: "none" as const,
        applied: false,
      };
      const failedReply = {
        text: SYSTEM_AGENT_APPROVAL_TERMINAL_MESSAGES.failed,
        action: "none" as const,
        applied: false,
      };
      params.session.pendingApproval = pendingApproval;
      record.agentRuntimeDelegatedAuthority = runtimeApprovalAuthority;
      // The request loses authority when replaced, even while its source run lives.
      record.approvalAuthority = () =>
        isAuthorityActive() &&
        params.sessions.get(params.sessionId) === params.session &&
        params.session.pendingApproval === pendingApproval;
      // The owner's approve request answers as soon as the decision is recorded,
      // which ends its hold on the owner's authority. The approved change applies
      // after that, as the approving owner, so keep the hold until it settles.
      // Revoking that owner still fences the change; a lapsed hold fails closed.
      record.retainDecisionAuthority = retainApproverAuthority;
      if (callerIdentity?.approvalSignals?.length) {
        record.approvalSignals = callerIdentity.approvalSignals;
      }
      await manager.register(record, SYSTEM_AGENT_APPROVAL_TIMEOUT_MS);
      const requestEvent = buildRequestedApprovalEvent(record, "system-agent");
      const publishApplicationResult = (
        decision: ExecApprovalDecision,
        applicationStatus: SystemAgentApprovalApplicationStatus,
      ) => {
        const resolvedEvent = {
          id: record.id,
          decision,
          resolvedBy: record.resolvedBy ?? null,
          ts: Date.now(),
          request,
          applicationStatus,
        } satisfies SystemAgentApprovalResolved;
        broadcastApprovalResolvedEvent({
          approvalKind: "system-agent",
          context: params.context,
          record,
          event: resolvedEvent,
        });
        params.context.approvalEvents?.publishResolved("system-agent", resolvedEvent);
        void params.context
          .forwardSystemAgentApprovalResolved?.(resolvedEvent)
          .catch((error: unknown) => {
            params.context.logGateway?.error?.(
              `OpenClaw approval chat resolution failed: ${String(error)}`,
            );
          });
      };
      void handlePendingApprovalRequest({
        manager,
        record,
        respond: () => undefined,
        context: params.context,
        requestEventName: "openclaw.approval.requested",
        requestEvent,
        twoPhase: true,
        approvalKind: "system-agent",
        // Native cards own their channels; the forwarder answers every other
        // requesting chat with a `/approve` fallback, so the user can decide in chat.
        deliverRequest: async () => {
          try {
            return (
              (await params.context.forwardSystemAgentApprovalRequest?.(requestEvent)) ?? false
            );
          } catch (error) {
            params.context.logGateway?.error?.(
              `OpenClaw approval chat delivery failed: ${String(error)}`,
            );
            return false;
          }
        },
        keepPendingWithoutRoute: true,
        requireDeliveryRoute: false,
        afterDecision: async (decision) => {
          try {
            const { reply, correction } = await runWithGatewayIndependentRootWorkContinuation(
              () =>
                runSystemAgentGatewayTask(async () => {
                  if (
                    params.sessions.get(params.sessionId) !== params.session ||
                    params.session.pendingApproval !== pendingApproval
                  ) {
                    return { reply: cancelledReply, correction: undefined };
                  }
                  const terminalStatus =
                    record.status === "expired"
                      ? "expired"
                      : !isAuthorityActive() || record.status === "cancelled"
                        ? "cancelled"
                        : undefined;
                  params.session.pendingApproval = undefined;
                  try {
                    // Retire failures before releasing this task; a later run may propose the same hash.
                    const appliedReply =
                      (await withProposalFailureCleanup(() =>
                        applyDecision(terminalStatus ? null : decision, terminalStatus),
                      )) ?? cancelledReply;
                    return {
                      reply: appliedReply,
                      correction: await resolveCorrection(appliedReply),
                    };
                  } catch {
                    params.session.engine.noteAssistantMessage(failedReply.text);
                    return { reply: failedReply, correction: undefined };
                  }
                }),
              "system-agent:task",
            );
            completion.resolve(
              correction?.kind === "approval"
                ? correction.completion
                : (correction?.reply ?? reply),
            );
            if (decision) {
              const applicationStatus = reply?.applied === true ? "applied" : "not-applied";
              publishApplicationResult(decision, applicationStatus);
            }
          } catch (error) {
            completion.resolve(failedReply);
            if (decision) {
              publishApplicationResult(decision, "not-applied");
            }
            throw error;
          }
        },
        afterDecisionErrorLabel: "OpenClaw approval apply failed",
      }).catch((error: unknown) => {
        // Gateway closure retires observation; a genuine decision still owns completion.
        if (!(error instanceof ApprovalObserverClosedError)) {
          completion.resolve(failedReply);
        }
      });
      return { kind: "approval", ...pendingApproval };
    });
  };
}
