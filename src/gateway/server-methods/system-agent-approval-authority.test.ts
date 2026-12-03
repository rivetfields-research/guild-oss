// Covers exact delegated approval authority and closure fences.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "../../../test/helpers/promise.js";
import { createOperationalRunInstanceRef } from "../../agents/admitted-run-context.js";
import { withGatewayToolCallerIdentity } from "../../agents/tools/gateway-caller-context.js";
import {
  claimAgentRunDelegatedAuthority,
  releaseAgentRunDelegatedAuthority,
  resetAgentRunRegistryForTest,
  validateAgentRunDelegatedAuthority,
} from "../../infra/agent-run-registry.js";
import type { ExecApprovalDecision } from "../../infra/exec-approvals.js";
import type { SystemAgentApprovalRequestPayload } from "../../infra/system-agent-approvals.js";
import {
  getPluginRuntimeGatewayRequestScope,
  withPluginRuntimeGatewayRequestScope,
} from "../../plugins/runtime/gateway-request-scope.js";
import {
  captureGatewayDeviceRevocation,
  invalidateGatewayDeviceRevocation,
  retainGatewayDeviceRevocation,
} from "../device-revocation.js";
import { createTestApprovalManager } from "../exec-approval-manager.test-support.js";
import type { WorkerSessionTurnClaim } from "../worker-environments/placement-record.js";
import { prepareDelegatedSystemAgentApproval } from "./system-agent-approval.js";
import type { SystemAgentChatSession } from "./system-agent.js";
import type { GatewayRequestContext } from "./types.js";

afterEach(() => {
  resetAgentRunRegistryForTest();
});

function approvalSession(
  proposal: NonNullable<ReturnType<SystemAgentChatSession["engine"]["getPendingOperatorProposal"]>>,
  resolveOperatorApproval: SystemAgentChatSession["engine"]["resolveOperatorApproval"],
) {
  return {
    engine: {
      historyLength: () => 0,
      historySince: () => [],
      noteAssistantMessage: vi.fn(),
      getPendingOperatorProposal: () => proposal,
      resolveOperatorApproval,
    },
    lastUsedAt: 1,
    ownerKey: "agent:main:main",
  } as unknown as SystemAgentChatSession;
}

async function resolveTestProposal(
  params: Parameters<typeof prepareDelegatedSystemAgentApproval>[0] & {
    proposal: NonNullable<
      ReturnType<SystemAgentChatSession["engine"]["getPendingOperatorProposal"]>
    >;
  },
) {
  const resolveProposal = await prepareDelegatedSystemAgentApproval(params);
  return await resolveProposal(params.proposal);
}

async function queueDelegatedApproval(
  params: Parameters<typeof resolveTestProposal>[0],
): Promise<string> {
  const resolution = await resolveTestProposal(params);
  if (resolution.kind !== "approval") {
    throw new Error("expected a human approval request");
  }
  return resolution.id;
}

describe("prepareDelegatedSystemAgentApproval", () => {
  const workerTurnClaim = (claimId: string): WorkerSessionTurnClaim => ({
    sessionId: "delegate-worker",
    claimId,
    runId: "delegated-worker-run",
    placementGeneration: 1,
    owner: { kind: "worker", environmentId: "worker-1", ownerEpoch: 1 },
  });

  it("refuses to apply a delegated change after its run authority closes", async (testContext) => {
    const proposal = {
      operation: { kind: "gateway-restart" as const },
      hash: "a".repeat(64),
    };
    const resolveOperatorApproval = vi.fn().mockResolvedValue(null);
    const session = approvalSession(proposal, resolveOperatorApproval);
    const sessions = new Map([["delegate-closed", session]]);
    const manager = createTestApprovalManager<SystemAgentApprovalRequestPayload>(testContext, {
      approvalKind: "system-agent",
      resolveAllowedDecisions: (request) => request.allowedDecisions,
      validateAgentRuntimeDelegatedAuthority: validateAgentRunDelegatedAuthority,
    });
    const context = {
      systemAgentApprovalManager: manager,
      broadcast: vi.fn(),
    } as unknown as GatewayRequestContext;
    const operationalRunInstance = createOperationalRunInstanceRef("delegated-run-closed");
    const authority = claimAgentRunDelegatedAuthority(operationalRunInstance);

    let approvalId: string | undefined;
    await withGatewayToolCallerIdentity(
      {
        agentId: "main",
        sessionKey: "agent:main:main",
        operationalRunInstance,
      },
      async () => {
        approvalId = await queueDelegatedApproval({
          context,
          sessions,
          session,
          sessionId: "delegate-closed",
          delegation: { agentId: "main", sessionKey: "agent:main:main" },
          proposal,
        });
      },
    );
    expect(releaseAgentRunDelegatedAuthority(authority)).toBe(true);
    expect(validateAgentRunDelegatedAuthority(authority)).toBe(false);

    expect(approvalId).toBeTruthy();
    expect(await manager.resolve(approvalId!, "allow-once", "operator-ui")).toBe(false);
    expect((await manager.getSnapshot(approvalId!))?.status).toBe("cancelled");
    await vi.waitFor(() =>
      expect(resolveOperatorApproval).toHaveBeenCalledWith(
        null,
        proposal.hash,
        expect.any(Function),
        "cancelled",
      ),
    );
  });

  it("rechecks authority after queued approval work before the final effect", async (testContext) => {
    const proposal = {
      operation: { kind: "gateway-restart" as const },
      hash: "b".repeat(64),
    };
    const applyStarted = createDeferred();
    const releaseApply = createDeferred();
    const applyEffect = vi.fn();
    const resolveOperatorApproval = vi.fn(
      async (
        _decision: "allow-once" | "allow-always" | "deny" | null,
        _proposalHash: string,
        beforePersistentApply?: () => void,
      ) => {
        if (_decision === null) {
          return null;
        }
        applyStarted.resolve();
        await releaseApply.promise;
        beforePersistentApply?.();
        applyEffect();
        return null;
      },
    );
    const session = approvalSession(proposal, resolveOperatorApproval);
    const sessions = new Map([["delegate-race", session]]);
    const manager = createTestApprovalManager<SystemAgentApprovalRequestPayload>(testContext, {
      approvalKind: "system-agent",
      resolveAllowedDecisions: (request) => request.allowedDecisions,
      validateAgentRuntimeDelegatedAuthority: validateAgentRunDelegatedAuthority,
    });
    const publishResolved = vi.fn();
    const context = {
      systemAgentApprovalManager: manager,
      broadcast: vi.fn(),
      approvalEvents: { publishRequested: vi.fn(), publishResolved },
    } as unknown as GatewayRequestContext;
    const operationalRunInstance = createOperationalRunInstanceRef("delegated-run-race");
    const authority = claimAgentRunDelegatedAuthority(operationalRunInstance);

    let approvalId: string | undefined;
    await withGatewayToolCallerIdentity(
      {
        agentId: "main",
        sessionKey: "agent:main:main",
        operationalRunInstance,
      },
      async () => {
        approvalId = await queueDelegatedApproval({
          context,
          sessions,
          session,
          sessionId: "delegate-race",
          delegation: { agentId: "main", sessionKey: "agent:main:main" },
          proposal,
        });
      },
    );

    expect(await manager.resolve(approvalId!, "allow-once", "operator-ui")).toBe(true);
    await applyStarted.promise;
    expect(releaseAgentRunDelegatedAuthority(authority)).toBe(true);
    releaseApply.resolve();
    const result = resolveOperatorApproval.mock.results[0]?.value;
    await expect(result).rejects.toThrow("system-agent approval authority is no longer active");
    expect(applyEffect).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(publishResolved).toHaveBeenCalledWith(
        "system-agent",
        expect.objectContaining({ applicationStatus: "not-applied" }),
      ),
    );
  });

  it.for(["run", "tool", "gateway", "worker", "session"] as const)(
    "fences an approved Full Access change when its %s closes during apply preparation",
    async (owner, testContext) => {
      const started = createDeferred();
      const release = createDeferred();
      const effect = vi.fn();
      const proposal = { operation: { kind: "gateway-restart" as const }, hash: "f".repeat(64) };
      const session = approvalSession(
        proposal,
        async (
          decision: ExecApprovalDecision | null,
          _hash: string,
          assertCurrent?: () => void,
        ) => {
          if (decision === null) {
            return null;
          }
          started.resolve();
          await release.promise;
          assertCurrent?.();
          effect();
          return { text: "Applied", action: "none" as const, applied: true };
        },
      );
      const sessions = new Map([["delegate-full", session]]);
      const manager = createTestApprovalManager<SystemAgentApprovalRequestPayload>(testContext, {
        approvalKind: "system-agent",
        resolveAllowedDecisions: (request) => request.allowedDecisions,
        validateAgentRuntimeDelegatedAuthority: validateAgentRunDelegatedAuthority,
      });
      let workerActive = true;
      const context = {
        systemAgentSessions: sessions,
        systemAgentApprovalManager: manager,
        broadcast: vi.fn(),
        validateAgentRuntimeApprovalAuthority: () => workerActive,
      } as unknown as GatewayRequestContext;
      let liveContext = context;
      const operationalRunInstance = createOperationalRunInstanceRef("full-access-run");
      const authority = claimAgentRunDelegatedAuthority(operationalRunInstance);
      const controller = new AbortController();
      let approvalId: string | undefined;
      await withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          approvalAuthority: authority,
          fullPermission: true,
          gatewayContextResolver: () => liveContext,
          approvalSignals: [controller.signal],
          ...(owner === "worker" ? { workerTurnClaim: workerTurnClaim("full-turn") } : {}),
        },
        async () => {
          // Full Access no longer applies a settings change by itself: the owner decides.
          approvalId = await queueDelegatedApproval({
            context,
            sessions,
            session,
            sessionId: "delegate-full",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
            proposal,
          });
        },
      );
      const completion = session.pendingApproval?.completion;
      expect(effect).not.toHaveBeenCalled();
      expect(await manager.resolve(approvalId!, "allow-once", "operator-ui")).toBe(true);
      await started.promise;
      if (owner === "run") {
        releaseAgentRunDelegatedAuthority(authority);
      } else if (owner === "tool") {
        controller.abort();
      } else if (owner === "gateway") {
        liveContext = { ...context };
      } else if (owner === "worker") {
        workerActive = false;
      } else {
        sessions.set("delegate-full", { ...session });
      }
      release.resolve();

      await expect(completion).resolves.toMatchObject({ applied: false });
      expect(effect).not.toHaveBeenCalled();
    },
  );

  it("publishes the channel completion after the delegated change is applied", async (testContext) => {
    const proposal = {
      operation: { kind: "gateway-restart" as const },
      hash: "c".repeat(64),
    };
    const resolveOperatorApproval = vi.fn().mockResolvedValue({
      text: "Applied",
      action: "none" as const,
      applied: true,
    });
    const session = approvalSession(proposal, resolveOperatorApproval);
    const sessions = new Map([["delegate-applied", session]]);
    const manager = createTestApprovalManager<SystemAgentApprovalRequestPayload>(testContext, {
      approvalKind: "system-agent",
      resolveAllowedDecisions: (request) => request.allowedDecisions,
      validateAgentRuntimeDelegatedAuthority: validateAgentRunDelegatedAuthority,
    });
    const publishResolved = vi.fn();
    const context = {
      systemAgentApprovalManager: manager,
      broadcast: vi.fn(),
      approvalEvents: { publishRequested: vi.fn(), publishResolved },
    } as unknown as GatewayRequestContext;
    const operationalRunInstance = createOperationalRunInstanceRef("delegated-run-applied");
    claimAgentRunDelegatedAuthority(operationalRunInstance);

    let approvalId: string | undefined;
    await withGatewayToolCallerIdentity(
      {
        agentId: "main",
        sessionKey: "agent:main:main",
        operationalRunInstance,
      },
      async () => {
        approvalId = await queueDelegatedApproval({
          context,
          sessions,
          session,
          sessionId: "delegate-applied",
          delegation: { agentId: "main", sessionKey: "agent:main:main" },
          proposal,
        });
      },
    );

    expect(await manager.resolve(approvalId!, "allow-once", "operator-ui")).toBe(true);
    await vi.waitFor(() =>
      expect(publishResolved).toHaveBeenCalledWith(
        "system-agent",
        expect.objectContaining({ applicationStatus: "applied" }),
      ),
    );
  });

  it("fences a delegated worker turn before the persistent effect", async (testContext) => {
    const proposal = {
      operation: { kind: "gateway-restart" as const },
      hash: "d".repeat(64),
    };
    const applyStarted = createDeferred();
    const releaseApply = createDeferred();
    let workerTurnActive = true;
    const applyEffect = vi.fn();
    const resolveOperatorApproval = vi.fn(
      async (
        _decision: "allow-once" | "allow-always" | "deny" | null,
        _proposalHash: string,
        beforePersistentApply?: () => void,
      ) => {
        if (_decision === null) {
          return null;
        }
        applyStarted.resolve();
        await releaseApply.promise;
        beforePersistentApply?.();
        applyEffect();
        return null;
      },
    );
    const session = approvalSession(proposal, resolveOperatorApproval);
    const sessions = new Map([["delegate-worker", session]]);
    const manager = createTestApprovalManager<SystemAgentApprovalRequestPayload>(testContext, {
      approvalKind: "system-agent",
      resolveAllowedDecisions: (request) => request.allowedDecisions,
      validateAgentRuntimeDelegatedAuthority: (authority) =>
        validateAgentRunDelegatedAuthority(authority) && workerTurnActive,
    });
    const context = {
      systemAgentApprovalManager: manager,
      broadcast: vi.fn(),
      approvalEvents: { publishRequested: vi.fn(), publishResolved: vi.fn() },
      validateAgentRuntimeApprovalAuthority: () => workerTurnActive,
    } as unknown as GatewayRequestContext;
    const operationalRunInstance = createOperationalRunInstanceRef("delegated-worker-run");
    claimAgentRunDelegatedAuthority(operationalRunInstance);
    const turnClaim = workerTurnClaim("turn-1");

    let approvalId: string | undefined;
    await withGatewayToolCallerIdentity(
      {
        agentId: "main",
        sessionKey: "agent:main:main",
        operationalRunInstance,
        workerTurnClaim: turnClaim,
      },
      async () => {
        approvalId = await queueDelegatedApproval({
          context,
          sessions,
          session,
          sessionId: "delegate-worker",
          delegation: { agentId: "main", sessionKey: "agent:main:main" },
          proposal,
        });
      },
    );

    expect(await manager.resolve(approvalId!, "allow-once", "operator-ui")).toBe(true);
    await applyStarted.promise;
    workerTurnActive = false;
    releaseApply.resolve();
    const result = resolveOperatorApproval.mock.results[0]?.value;
    await expect(result).rejects.toThrow("system-agent approval authority is no longer active");
    expect(applyEffect).not.toHaveBeenCalled();
  });

  it.for([true])(
    "reuses the exact worker approval with Full Access=%s",
    async (fullPermission, testContext) => {
      const proposal = {
        operation: { kind: "gateway-restart" as const },
        hash: "e".repeat(64),
      };
      const session = approvalSession(proposal, vi.fn().mockResolvedValue(null));
      const sessions = new Map([["delegate-worker", session]]);
      const manager = createTestApprovalManager<SystemAgentApprovalRequestPayload>(testContext, {
        approvalKind: "system-agent",
        resolveAllowedDecisions: (request) => request.allowedDecisions,
        validateAgentRuntimeDelegatedAuthority: validateAgentRunDelegatedAuthority,
      });
      const context = {
        systemAgentApprovalManager: manager,
        broadcast: vi.fn(),
        validateAgentRuntimeApprovalAuthority: () => true,
      } as unknown as GatewayRequestContext;
      const operationalRunInstance = createOperationalRunInstanceRef("delegated-worker-run");
      claimAgentRunDelegatedAuthority(operationalRunInstance);

      const firstClaim = workerTurnClaim("turn-2");
      let firstApprovalId: string | undefined;
      await withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          workerTurnClaim: firstClaim,
        },
        async () => {
          firstApprovalId = await queueDelegatedApproval({
            context,
            sessions,
            session,
            sessionId: "delegate-worker",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
            proposal,
          });
        },
      );
      const secondClaim = workerTurnClaim("turn-2");
      let secondApprovalId: string | undefined;
      await withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          workerTurnClaim: secondClaim,
          fullPermission,
        },
        async () => {
          secondApprovalId = await queueDelegatedApproval({
            context,
            sessions,
            session,
            sessionId: "delegate-worker",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
            proposal,
          });
        },
      );

      expect(secondApprovalId).toBe(firstApprovalId);
      expect(await manager.listPendingRecords()).toHaveLength(1);
      expect(session.engine.resolveOperatorApproval).not.toHaveBeenCalled();
      const completion = session.pendingApproval?.completion;
      await manager.expire(firstApprovalId!);
      await completion;
    },
  );

  // Issue #12: the owner's approve request answers before the approved change applies.
  it.for(["answered", "revoked"] as const)(
    "applies an approved worker removal as the approving owner after the approve request has %s",
    async (approver, testContext) => {
      const proposal = {
        operation: { kind: "delete-agent" as const, agentId: "research" },
        hash: "d".repeat(64),
      };
      const approveRequestDone = createDeferred();
      const removeWorker = vi.fn();
      const resolveOperatorApproval = vi.fn(
        async (
          decision: ExecApprovalDecision | null,
          _hash: string,
          beforePersistentApply?: () => void,
        ) => {
          if (decision === null) {
            return null;
          }
          await approveRequestDone.promise;
          try {
            beforePersistentApply?.();
            // The same hold Gateway worker removal takes on its caller before deleting.
            const release = retainGatewayDeviceRevocation(
              getPluginRuntimeGatewayRequestScope()?.hasCurrentClientAuthority,
            );
            release?.();
            removeWorker();
            return { text: "Removed worker research.", action: "none" as const, applied: true };
          } catch (error) {
            return {
              text: `That did not go through: ${(error as Error).message}`,
              action: "none" as const,
              applied: false,
            };
          }
        },
      );
      const session = approvalSession(proposal, resolveOperatorApproval);
      const sessions = new Map([["delegate-remove", session]]);
      const manager = createTestApprovalManager<SystemAgentApprovalRequestPayload>(testContext, {
        approvalKind: "system-agent",
        resolveAllowedDecisions: (request) => request.allowedDecisions,
        validateAgentRuntimeDelegatedAuthority: validateAgentRunDelegatedAuthority,
      });
      const context = {
        systemAgentApprovalManager: manager,
        broadcast: vi.fn(),
      } as unknown as GatewayRequestContext;
      const operationalRunInstance = createOperationalRunInstanceRef("delegated-run-remove");
      claimAgentRunDelegatedAuthority(operationalRunInstance);

      let resolution: Awaited<ReturnType<typeof resolveTestProposal>> | undefined;
      await withGatewayToolCallerIdentity(
        { agentId: "main", sessionKey: "agent:main:main", operationalRunInstance },
        async () => {
          resolution = await resolveTestProposal({
            context,
            sessions,
            session,
            sessionId: "delegate-remove",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
            proposal,
          });
        },
      );
      if (resolution?.kind !== "approval") {
        throw new Error("expected a human approval request");
      }

      // The owner's approve request, as its WebSocket dispatch scopes it.
      const gateway = {};
      const connection = new AbortController();
      const approveRequest = captureGatewayDeviceRevocation(
        gateway,
        { deviceId: "owner-device", role: "operator" },
        () => true,
        connection.signal,
      );
      await withPluginRuntimeGatewayRequestScope(
        {
          context,
          hasCurrentClientAuthority: approveRequest.isCurrent,
          isWebchatConnect: () => false,
        },
        async () => {
          expect(await manager.resolve(resolution!.id, "allow-once", "operator-ui")).toBe(true);
        },
      );
      if (approver === "revoked") {
        invalidateGatewayDeviceRevocation(gateway, "owner-device");
      }
      // approval.resolve answers at once and its request releases its own hold.
      approveRequest.release();
      approveRequestDone.resolve();

      const reply = await resolution.completion;
      if (approver === "answered") {
        expect(reply).toMatchObject({ applied: true, text: "Removed worker research." });
        expect(removeWorker).toHaveBeenCalledOnce();
      } else {
        // A revoked owner still cannot apply the change.
        expect(reply).toMatchObject({
          applied: false,
          text: "That did not go through: Gateway caller authority is no longer active.",
        });
        expect(removeWorker).not.toHaveBeenCalled();
      }
      // Once the apply settles, the owner's hold ends with their connection.
      connection.abort();
      await vi.waitFor(() => expect(approveRequest.isCurrent()).toBe(false));
    },
  );
});
