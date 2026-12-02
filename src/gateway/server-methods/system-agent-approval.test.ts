// Covers delegated system-agent approval ownership and closure.

import fs from "node:fs";
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDeferred } from "../../../test/helpers/promise.js";
import { createTempDirTracker } from "../../../test/helpers/temp-dir.js";
import { createOperationalRunInstanceRef } from "../../agents/admitted-run-context.js";
import { withGatewayToolCallerIdentity } from "../../agents/tools/gateway-caller-context.js";
import { createSystemAgentTool } from "../../agents/tools/system-agent-tool.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  claimAgentRunDelegatedAuthority,
  releaseAgentRunDelegatedAuthority,
  resetAgentRunRegistryForTest,
  validateAgentRunDelegatedAuthority,
} from "../../infra/agent-run-registry.js";
import type { GatewayScheduler } from "../../infra/gateway-scheduler.js";
import {
  SYSTEM_AGENT_APPROVAL_TIMEOUT_MS,
  type SystemAgentApprovalRequestPayload,
} from "../../infra/system-agent-approvals.js";
import { resetPluginStateStoreForTests } from "../../plugin-state/plugin-state-store.js";
import { resetCommandQueueStateForTest } from "../../process/command-queue.test-support.js";
import { AsyncWorkScope } from "../../shared/async-work-scope.js";
import { closeOpenClawStateDatabaseByPathAsync } from "../../state/openclaw-state-db-cache.js";
import { SystemAgentChatEngine } from "../../system-agent/chat-engine.js";
import {
  createSystemAgentVerifiedInferenceTestFixture,
  createSystemAgentPluginMetadataTestSnapshot,
  readLastSystemAgentAuditEntry,
  type SystemAgentPluginMetadataTestSnapshot,
} from "../../system-agent/system-agent.test-helpers.js";
import { createTestGatewayScheduler } from "../../test-utils/gateway-scheduler-clock.js";
import { ExecApprovalManager } from "../exec-approval-manager.js";
import { installTestApprovalClock } from "../exec-approval-manager.test-support.js";
import { getOperatorApprovalDetailed } from "../operator-approval-store.js";
import { runSystemAgentGatewayTask } from "./system-agent-execution.js";
import { systemAgentHandlers, type SystemAgentChatSession } from "./system-agent.js";
import type { GatewayClient, GatewayRequestContext } from "./types.js";

const setupInferenceMocks = vi.hoisted(() => ({ resolvePersistentApplyInference: vi.fn() }));
const transcriptStoreMocks = vi.hoisted(() => ({
  appendReset: vi.fn(),
  appendTurn: vi.fn(),
  readTranscriptTailAsync: vi
    .fn<typeof import("../../system-agent/transcript-store.js").readTranscriptTailAsync>()
    .mockResolvedValue([]),
}));

vi.mock("../../system-agent/setup-inference.js", () => ({
  resolvePersistentApplyInference: setupInferenceMocks.resolvePersistentApplyInference,
}));
// mock-isolation: Exercise delegated approval ownership without opening the machine-wide audit store.
vi.mock("../../system-agent/transcript-store.js", () => ({
  readTranscriptTailAsync: transcriptStoreMocks.readTranscriptTailAsync,
  createSystemAgentTranscriptStore: () => ({
    assertCurrent: () => undefined,
    appendTurn: transcriptStoreMocks.appendTurn,
    appendReset: transcriptStoreMocks.appendReset,
    readTail: (limit: number, afterLastReset = false) =>
      afterLastReset
        ? transcriptStoreMocks.readTranscriptTailAsync(limit, { afterLastReset })
        : transcriptStoreMocks.readTranscriptTailAsync(limit),
  }),
}));

afterEach(() => {
  resetAgentRunRegistryForTest();
});

describe("Full Access delegated chat", () => {
  const verifiedConfig: OpenClawConfig = {
    agents: { defaults: { model: "openai/gpt-5.5@openai:verified" } },
    auth: { profiles: { "openai:verified": { provider: "openai", mode: "api_key" } } },
  };
  const systemAgentTempDirs = createTempDirTracker();
  const approvalManagers: Array<{
    manager: ExecApprovalManager<SystemAgentApprovalRequestPayload>;
    databasePath: string;
  }> = [];
  let pluginMetadataSnapshot: SystemAgentPluginMetadataTestSnapshot | undefined;

  beforeAll(() => {
    pluginMetadataSnapshot = createSystemAgentPluginMetadataTestSnapshot(verifiedConfig);
  });

  afterEach(async () => {
    for (const { manager, databasePath } of approvalManagers.splice(0)) {
      await manager.drain();
      await closeOpenClawStateDatabaseByPathAsync(databasePath);
    }
    vi.restoreAllMocks();
    vi.resetAllMocks();
    resetPluginStateStoreForTests();
    resetCommandQueueStateForTest();
    vi.unstubAllEnvs();

    systemAgentTempDirs.cleanup();
  });

  async function createDelegatedChatFixture(
    scheduler: GatewayScheduler,
    source: "typed" | "model tool" | "repair" | "create worker" = "typed",
    previousRun = "live",
  ) {
    transcriptStoreMocks.appendTurn.mockClear();
    const stateDir = systemAgentTempDirs.make("openclaw-full-access-change-");
    vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
    vi.stubEnv("OPENCLAW_CONFIG_PATH", path.join(stateDir, "openclaw.json"));
    fs.writeFileSync(path.join(stateDir, "openclaw.json"), JSON.stringify(verifiedConfig));

    const fixture = await pluginMetadataSnapshot!.run(() =>
      createSystemAgentVerifiedInferenceTestFixture(verifiedConfig),
    );
    setupInferenceMocks.resolvePersistentApplyInference.mockResolvedValue(
      fixture.binding.execution,
    );
    const runConfigSet = vi.fn(async () => {});
    const createAgent = vi.fn(async () => ({
      status: "created" as const,
      agentId: "shopper",
      name: "Shopper",
      workspace: path.join(stateDir, "workspace-shopper"),
      agentDir: path.join(stateDir, "agent-shopper"),
      bootstrapPending: false,
      config: {},
      configPath: path.join(stateDir, "openclaw.json"),
    }));
    let proposed = false;
    const engine = new SystemAgentChatEngine({
      operatorApprovalOnly: true,
      surface: "gateway",
      verifiedInference: fixture.binding,
      deps: {
        ...fixture.deps,
        readConfigFileSnapshot: async () =>
          ({
            exists: true,
            valid: true,
            path: "/tmp/openclaw.json",
            hash: "verified-config",
            config: verifiedConfig,
            runtimeConfig: verifiedConfig,
            sourceConfig: verifiedConfig,
            issues: [],
          }) as never,
        runConfigSet,
        createAgent,
      },
      runAgentTurn: async (params) => {
        if (source === "typed" || (proposed && source !== "repair")) {
          return { text: "Config verified." };
        }
        proposed = true;
        const tool = createSystemAgentTool({
          surface: params.surface,
          approvalArmed: params.approvalArmed,
          operatorApprovalOnly: params.operatorApprovalOnly,
          proposalRef: params.session.proposalRef,
        });
        if (source === "create worker") {
          await tool.execute("propose-worker", {
            action: "create_agent",
            agentId: "shopper",
            name: "Shopper",
          });
          return {
            text: "I submitted a proposal to create Shopper. Creation is pending the host's approval outcome.",
          };
        }
        await tool.execute("propose-config", {
          action: "config_set",
          path: source === "repair" ? "gateway.port" : "logging.level",
          value: source === "repair" ? "18789" : "debug",
        });
        return { text: "Change proposed." };
      },
    });
    vi.spyOn(engine, "loadOverview").mockResolvedValue({
      config: { path: "/tmp/openclaw.json", exists: true, valid: true, issues: [], hash: null },
      agents: [],
      defaultAgentId: "main",
      defaultModel: "openai/gpt-5.5",
      tools: {
        codex: { available: false },
        claude: { available: false },
        gemini: { available: false },
        apiKeys: { openai: false, anthropic: false },
      },
      gateway: { url: "ws://127.0.0.1:18789", source: "test", reachable: true },
      references: {
        docsUrl: "https://docs.openclaw.ai",
        sourceUrl: "https://github.com/openclaw/openclaw",
      },
    } as never);
    const delegatedSession: SystemAgentChatSession = {
      engine,
      welcome: "welcome text",
      lastUsedAt: 1,
      ownerKey: JSON.stringify(["main", "agent:main:main"]),
    };
    const sessions = new Map<string, SystemAgentChatSession>([["delegate-full", delegatedSession]]);
    const approvalDatabasePath = path.join(stateDir, "approvals.sqlite");
    if (previousRun === "registration-failure") {
      fs.mkdirSync(approvalDatabasePath);
    }
    const manager = new ExecApprovalManager<SystemAgentApprovalRequestPayload>({
      scheduler,
      approvalKind: "system-agent",
      resolveAllowedDecisions: (request) => request.allowedDecisions,
      validateAgentRuntimeDelegatedAuthority: validateAgentRunDelegatedAuthority,
      persistence: {
        runtimeEpoch: "delegated-approval-test",
        databaseOptions: { path: approvalDatabasePath },
      },
    });
    approvalManagers.push({ manager, databasePath: approvalDatabasePath });
    const operationalRunInstance = createOperationalRunInstanceRef("delegated-full-run");
    const authority = claimAgentRunDelegatedAuthority(operationalRunInstance);
    const requested = createDeferred();
    const broadcast = vi.fn((event: string) => {
      if (event === "openclaw.approval.requested") {
        requested.resolve();
      }
    });
    const context = {
      systemAgentSessions: sessions,
      systemAgentApprovalManager: manager,
      broadcast,
      broadcastToConnIds: vi.fn(),
      hasExecApprovalClients: () => true,
    } as unknown as GatewayRequestContext;
    const callChat = async (params: Record<string, unknown>) => {
      const respond = vi.fn<(ok: boolean, payload?: unknown, error?: unknown) => void>();
      const handler = expectDefined(systemAgentHandlers["openclaw.chat"], "chat handler");
      await pluginMetadataSnapshot!.run(() =>
        handler({
          params,
          respond,
          context,
          client: {
            connId: "conn-test",
            connect: { device: { id: "device-test" } },
          } as GatewayClient,
        } as never),
      );
      const [ok, payload, error] = expectDefined(respond.mock.calls[0], "chat response");
      return { ok, payload, error };
    };
    return {
      engine,
      manager,
      authority,
      operationalRunInstance,
      sessions,
      delegatedSession,
      context,
      runConfigSet,
      createAgent,
      broadcast,
      callChat,
      requested,
      approvalDatabasePath,
    };
  }

  it("answers an approved Full Access worker creation with one plain result", async () => {
    const { createAgent, callChat, manager, requested, operationalRunInstance } =
      await createDelegatedChatFixture(createTestGatewayScheduler(), "create worker");
    const pending = withGatewayToolCallerIdentity(
      {
        agentId: "main",
        sessionKey: "agent:main:main",
        operationalRunInstance,
        fullPermission: true,
      },
      () =>
        callChat({
          sessionId: "delegate-full",
          message: "Owner requests creation of a new configured worker named Shopper (id shopper).",
          delegation: { agentId: "main", sessionKey: "agent:main:main" },
        }),
    );
    // Guild (#153): a new worker is a change to Guild's own settings, so the owner decides first.
    await requested.promise;
    const record = expectDefined((await manager.listPendingRecords())[0], "owner approval");
    expect(createAgent).not.toHaveBeenCalled();
    expect(await manager.resolve(record.id, "allow-once", "operator")).toBe(true);
    const reply = await pending;
    expect(createAgent).toHaveBeenCalledOnce();
    // The requesting agent gets one plain result, without CLI progress markers
    // or the system agent's interim "pending approval" turn.
    expect(reply.payload).toMatchObject({
      reply:
        "Created agent Shopper (shopper). It now appears in the Agents home and the agent switcher; select it to start chatting.",
    });
    // The handoff text is internal: the owner's Chief of Staff logbook keeps only
    // the owner's own conversation, so none of this delegated turn is recorded.
    expect(transcriptStoreMocks.appendTurn).not.toHaveBeenCalled();
  });

  it.each([
    "apply",
    "closed-before",
    "closed-after",
    "tool-cancelled",
    "denied",
    "failed-correction",
  ] as const)("settles a separately approved correction with outcome %s", async (outcome) => {
    const {
      engine,
      manager,
      authority,
      operationalRunInstance,
      runConfigSet,
      broadcast,
      callChat,
      requested,
    } = await createDelegatedChatFixture(createTestGatewayScheduler(), "repair");
    runConfigSet.mockRejectedValueOnce(
      new Error(
        "Config validation failed: gateway.port: Invalid input: expected number, received string",
      ),
    );
    if (outcome === "failed-correction") {
      runConfigSet.mockRejectedValue(new Error("fixture correction failed"));
    }
    if (outcome === "closed-before") {
      const resolve = engine.resolveOperatorApproval.bind(engine);
      vi.spyOn(engine, "resolveOperatorApproval").mockImplementationOnce(async (...args) => {
        const reply = await resolve(...args);
        releaseAgentRunDelegatedAuthority(authority);
        return reply;
      });
    }
    const controller = new AbortController();
    let settled = false;
    const pending = withGatewayToolCallerIdentity(
      {
        agentId: "main",
        sessionKey: "agent:main:main",
        operationalRunInstance,
        approvalSignals: [controller.signal],
      },
      () =>
        callChat({
          sessionId: "delegate-full",
          message: "config set gateway.port banana",
          delegation: { agentId: "main", sessionKey: "agent:main:main" },
        }),
    ).then((reply) => {
      settled = true;
      return reply;
    });
    try {
      await requested.promise;
      const original = expectDefined((await manager.listPendingRecords())[0], "original approval");
      const correctionRequested = createDeferred();
      broadcast.mockImplementation((event) => {
        if (event === "openclaw.approval.requested") {
          correctionRequested.resolve();
        }
      });
      expect(runConfigSet).not.toHaveBeenCalled();
      expect(await manager.resolve(original.id, "allow-once", "operator")).toBe(true);
      if (outcome === "closed-before") {
        await pending;
        expect(await manager.listPendingRecords()).toEqual([]);
        expect(engine.getPendingOperatorProposal()).toBeNull();
        expect(runConfigSet).toHaveBeenCalledOnce();
        expect(
          broadcast.mock.calls.filter(([event]) => event === "openclaw.approval.requested"),
        ).toHaveLength(1);
        return;
      }
      expect(
        await Promise.race([
          correctionRequested.promise.then(() => "requested"),
          pending.then(() => "completed"),
        ]),
      ).toBe("requested");
      const correction = expectDefined(
        (await manager.listPendingRecords())[0],
        "corrective approval",
      );
      expect(
        broadcast.mock.calls.filter(([event]) => event === "openclaw.approval.requested"),
      ).toHaveLength(2);
      expect(correction.id).not.toBe(original.id);
      expect(correction.request.proposalHash).not.toBe(original.request.proposalHash);
      await runSystemAgentGatewayTask(async () => undefined);
      expect(settled).toBe(false);
      expect(runConfigSet).toHaveBeenCalledOnce();
      expect(await manager.resolve(original.id, "allow-once", "stale-operator")).toBe(false);
      if (outcome === "closed-after" || outcome === "tool-cancelled" || outcome === "denied") {
        if (outcome === "closed-after") {
          releaseAgentRunDelegatedAuthority(authority);
          await manager.forceDenyIfRuntimeAuthorityClosed(correction.id);
        } else if (outcome === "tool-cancelled") {
          controller.abort();
        } else {
          expect(await manager.resolve(correction.id, "deny", "operator")).toBe(true);
        }
        expect((await pending).payload).toMatchObject({
          reply: expect.stringContaining(outcome === "denied" ? "Denied" : "cancelled"),
        });
        expect(runConfigSet).toHaveBeenCalledOnce();
        expect(engine.getPendingOperatorProposal()).toBeNull();
        expect(await manager.listPendingRecords()).toEqual([]);
        return;
      }
      expect(await manager.resolve(correction.id, "allow-once", "operator")).toBe(true);
      const result = await pending;
      expect(result.payload).toMatchObject({
        reply: expect.stringContaining("gateway.port: Invalid input"),
      });
      if (outcome === "failed-correction") {
        expect(result.payload).toMatchObject({
          reply: expect.stringContaining("stopped after one corrective attempt"),
        });
        expect(
          broadcast.mock.calls.filter(([event]) => event === "openclaw.approval.requested"),
        ).toHaveLength(2);
      }
      expect(runConfigSet).toHaveBeenCalledTimes(2);
      expect(runConfigSet).toHaveBeenLastCalledWith({
        path: "gateway.port",
        value: "18789",
        cliOptions: {},
        beforePersistentApply: expect.any(Function),
      });
      expect(engine.getPendingOperatorProposal()).toBeNull();
    } finally {
      for (const record of await manager.listPendingRecords()) {
        await manager.resolve(record.id, "deny", "cleanup");
      }
      await pending;
    }
  });

  // #153: a change to Guild's own settings waits for the owner, whatever the caller's posture.
  it.each([
    { fullPermission: false, decision: "allow-once" },
    { fullPermission: true, decision: "allow-once" },
    { fullPermission: true, decision: "deny" },
  ] as const)(
    "asks the owner before a settings change (Full Access=$fullPermission, $decision)",
    async ({ fullPermission, decision }) => {
      const { engine, manager, operationalRunInstance, runConfigSet, callChat, requested } =
        await createDelegatedChatFixture(createTestGatewayScheduler());
      const pending = withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          fullPermission,
        },
        () =>
          callChat({
            sessionId: "delegate-full",
            message: "config set logging.level debug",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
          }),
      );
      try {
        await requested.promise;
        const records = await manager.listPendingRecords();
        expect(records).toHaveLength(1);
        const record = expectDefined(records[0], "owner approval");
        // The owner reads the host's own description of the staged change.
        expect(record.request).toMatchObject({
          title: "Settings change",
          description: "set config logging.level to debug",
          command: "set config logging.level to debug",
          proposalHash: engine.getPendingOperatorProposal()?.hash,
        });
        expect(runConfigSet).not.toHaveBeenCalled();
        expect(await manager.resolve(record.id, decision, "operator")).toBe(true);
        const reply = await pending;
        if (decision === "deny") {
          expect(reply.payload).toMatchObject({ reply: expect.stringContaining("Denied") });
          expect(runConfigSet).not.toHaveBeenCalled();
        } else {
          expect(reply.payload).toMatchObject({
            reply: expect.stringContaining("Done: set config logging.level to debug."),
          });
          expect(runConfigSet).toHaveBeenCalledOnce();
        }
        expect(await manager.listPendingRecords()).toEqual([]);
        expect(engine.getPendingOperatorProposal()).toBeNull();
      } finally {
        for (const record of await manager.listPendingRecords()) {
          await manager.resolve(record.id, "deny", "cleanup");
        }
        await pending;
      }
    },
  );

  it.each([
    "allow",
    "deny",
    "expired",
    "run-cancelled",
    "tool-cancelled",
    "apply-failed",
    "queued-cancelled",
    "precommit-cancelled",
    "afterDecision-failed",
    "gateway-close",
  ] as const)(
    "keeps delegated chat pending without blocking other work until %s settles",
    async (outcome) => {
      const {
        engine,
        manager,
        authority,
        operationalRunInstance,
        runConfigSet,
        callChat,
        requested,
        approvalDatabasePath,
      } = await createDelegatedChatFixture(
        createTestGatewayScheduler(outcome === "expired" ? "fake-timers" : undefined),
        "typed",
        "durable",
      );
      const controller = new AbortController();
      const observation = new AsyncWorkScope();
      if (outcome === "expired") {
        vi.useFakeTimers();
        installTestApprovalClock();
      }
      const applyStarted = createDeferred();
      const releaseApply = createDeferred();
      const execution = await setupInferenceMocks.resolvePersistentApplyInference();
      if (outcome === "precommit-cancelled" || outcome === "afterDecision-failed") {
        setupInferenceMocks.resolvePersistentApplyInference.mockImplementationOnce(async () => {
          applyStarted.resolve();
          await releaseApply.promise;
          if (outcome === "afterDecision-failed") {
            throw new Error("inference unavailable");
          }
          return execution;
        });
      }
      if (outcome === "apply-failed") {
        runConfigSet.mockRejectedValueOnce(new Error("write failed"));
      }
      let sameOwner: Promise<Awaited<ReturnType<typeof callChat>>> | undefined;
      let settled = false;
      const pending = withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          approvalSignals: [controller.signal],
        },
        () =>
          observation.track(() =>
            callChat({
              sessionId: "delegate-full",
              message: "config set logging.level debug",
              delegation: { agentId: "main", sessionKey: "agent:main:main" },
            }),
          ),
      ).then((result) => {
        settled = true;
        return result;
      });
      try {
        await requested.promise;
        const record = expectDefined((await manager.listPendingRecords())[0], "pending approval");
        await runSystemAgentGatewayTask(async () => undefined);
        expect.soft(settled).toBe(false);
        expect(runConfigSet).not.toHaveBeenCalled();
        if (outcome === "gateway-close") {
          const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
          observation.beginClose();
          await rejected;
          await observation.drain();
          expect(
            await getOperatorApprovalDetailed({
              id: record.id,
              databaseOptions: { path: approvalDatabasePath },
            }),
          ).toMatchObject({ outcome: "found", record: { status: "pending" } });
          expect(engine.getPendingOperatorProposal()).not.toBeNull();
          expect(runConfigSet).not.toHaveBeenCalled();
          return;
        }
        if (outcome === "allow") {
          sameOwner = withGatewayToolCallerIdentity(
            { agentId: "main", sessionKey: "agent:main:main", operationalRunInstance },
            () =>
              callChat({
                sessionId: "delegate-full",
                message: "Has it finished?",
                delegation: { agentId: "main", sessionKey: "agent:main:main" },
              }),
          );
          await runSystemAgentGatewayTask(async () => undefined);
          expect(await manager.listPendingRecords()).toHaveLength(1);
        }
        if (outcome === "expired") {
          await vi.advanceTimersByTimeAsync(SYSTEM_AGENT_APPROVAL_TIMEOUT_MS);
        } else if (outcome === "run-cancelled") {
          releaseAgentRunDelegatedAuthority(authority);
          await manager.forceDenyIfRuntimeAuthorityClosed(record.id);
        } else if (outcome === "tool-cancelled") {
          controller.abort();
        } else {
          const queued =
            outcome === "queued-cancelled"
              ? runSystemAgentGatewayTask(async () => {
                  applyStarted.resolve();
                  await releaseApply.promise;
                })
              : undefined;
          if (queued) {
            await applyStarted.promise;
          }
          expect(
            await manager.resolve(
              record.id,
              outcome === "deny" ? "deny" : "allow-once",
              "operator-ui",
            ),
          ).toBe(true);
          if (queued || outcome === "precommit-cancelled" || outcome === "afterDecision-failed") {
            await applyStarted.promise;
            if (outcome !== "afterDecision-failed") {
              controller.abort();
            }
            releaseApply.resolve();
            await queued;
          }
        }
        const result = await pending;
        if (sameOwner) {
          expect((await sameOwner).payload).toEqual(result.payload);
        }
        if (outcome === "queued-cancelled" || outcome === "precommit-cancelled") {
          expect(
            await getOperatorApprovalDetailed({
              id: record.id,
              databaseOptions: { path: approvalDatabasePath },
            }),
          ).toMatchObject({
            outcome: "found",
            record: { decision: "allow-once", status: "allowed" },
          });
          expect(await manager.resolve(record.id, "allow-once", "late-operator")).toBe(false);
        }
        const expected =
          outcome === "allow"
            ? "Done: set config logging.level to debug."
            : outcome === "deny"
              ? "Denied"
              : outcome === "expired"
                ? "expired"
                : outcome === "apply-failed" || outcome === "afterDecision-failed"
                  ? "failed"
                  : "cancelled";
        expect.soft(result.payload).toMatchObject({ reply: expect.stringContaining(expected) });
        if (outcome === "expired") {
          expect(result.payload).toMatchObject({
            reply: expect.stringContaining("expired without a decision"),
          });
          expect(result.payload).toMatchObject({
            reply: expect.stringContaining("approve it in the Control UI or Guild apps"),
          });
          expect(result.payload).toMatchObject({
            reply: expect.stringContaining("Retrying alone does not approve the change"),
          });
        } else if (outcome === "apply-failed" || outcome === "afterDecision-failed") {
          expect(result.payload).toMatchObject({
            reply: expect.stringContaining("application status is unconfirmed"),
          });
          expect(result.payload).toMatchObject({
            reply: expect.stringContaining("before retrying"),
          });
        } else if (outcome !== "allow" && outcome !== "deny") {
          expect(result.payload).toMatchObject({
            reply: expect.stringContaining("approval request is no longer active"),
          });
          expect(result.payload).toMatchObject({
            reply: expect.stringContaining("No change was made"),
          });
        }
        expect.soft(result.payload).not.toHaveProperty("needsApproval");
        expect.soft(result.payload).not.toHaveProperty("proposalId");
        await vi.waitFor(() => expect(engine.getPendingOperatorProposal()).toBeNull());
        expect(runConfigSet).toHaveBeenCalledTimes(
          outcome === "allow" || outcome === "apply-failed" ? 1 : 0,
        );
        // The outcome returns to the requesting agent; the owner's logbook stays clean.
        expect(transcriptStoreMocks.appendTurn).not.toHaveBeenCalled();
      } finally {
        releaseApply.resolve();
        controller.abort();
        for (const record of await manager.listPendingRecords()) {
          await manager.expire(record.id);
        }
        await Promise.allSettled([pending]);
        await sameOwner;
        await manager.drain();
        await observation.drain();
        await engine.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { fits: true, name: "Research" },
    // Escaping bidi characters for display makes the description exceed the card limit.
    { fits: false, name: "Worker\u202E".repeat(35) },
  ])("shows every worker before registering an approval (fits=$fits)", async ({ fits, name }) => {
    const {
      approvalDatabasePath,
      engine,
      manager,
      operationalRunInstance,
      delegatedSession,
      createAgent,
      callChat,
      broadcast,
      requested,
    } = await createDelegatedChatFixture(createTestGatewayScheduler());
    const pending = withGatewayToolCallerIdentity(
      {
        agentId: "main",
        sessionKey: "agent:main:main",
        operationalRunInstance,
        fullPermission: true,
      },
      () =>
        callChat({
          sessionId: "delegate-full",
          message: [
            "create agents",
            `research name "${name}" role researcher workspace /tmp/research`,
            'writer name "Writer" purpose "Write drafts" workspace /tmp/writer',
            'reviewer name "Reviewer" role reviewer workspace /tmp/reviewer',
          ].join("\n"),
          delegation: { agentId: "main", sessionKey: "agent:main:main" },
        }),
    );
    try {
      const firstOutcome = await Promise.race([
        requested.promise.then(() => "approval"),
        pending.then(() => "reply"),
      ]);
      if (fits) {
        expect(firstOutcome).toBe("approval");
        const records = await manager.listPendingRecords();
        expect(records).toHaveLength(1);
        const record = expectDefined(records[0], "owner approval");
        expect(
          await getOperatorApprovalDetailed({
            id: record.id,
            databaseOptions: { path: approvalDatabasePath },
          }),
        ).toMatchObject({
          outcome: "found",
          record: {
            presentation: {
              kind: "system-agent",
              description: [
                'create 3 agents, workspaces in "/tmp"',
                '- research ("Research"). Purpose "Researcher role", workspace "research"',
                '- writer ("Writer"). Purpose "Write drafts", workspace "writer"',
                '- reviewer ("Reviewer"). Purpose "Reviewer role", workspace "reviewer"',
              ].join("\n"),
            },
          },
        });
        await manager.resolve(record.id, "deny", "operator");
        expect((await pending).payload).toMatchObject({ reply: expect.stringContaining("Denied") });
      } else {
        expect(firstOutcome).toBe("reply");
        expect(await pending).toMatchObject({
          ok: true,
          payload: {
            reply: expect.stringContaining("too large to show every worker on one approval card"),
          },
        });
      }
      expect(
        broadcast.mock.calls.filter(([event]) => event === "openclaw.approval.requested"),
      ).toHaveLength(fits ? 1 : 0);
      expect(delegatedSession.pendingApproval).toBeUndefined();
      expect(await manager.listPendingRecords()).toEqual([]);
      expect(engine.getPendingOperatorProposal()).toBeNull();
      expect(createAgent).not.toHaveBeenCalled();
    } finally {
      for (const record of await manager.listPendingRecords()) {
        await manager.resolve(record.id, "deny", "cleanup");
      }
      await pending;
    }
  });

  it("retires the proposal when the owner approval cannot be registered", async () => {
    const { engine, manager, operationalRunInstance, delegatedSession, runConfigSet, callChat } =
      await createDelegatedChatFixture(
        createTestGatewayScheduler(),
        "typed",
        "registration-failure",
      );
    await expect(
      withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          fullPermission: true,
        },
        () =>
          callChat({
            sessionId: "delegate-full",
            message: "config set logging.level info",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
          }),
      ),
    ).rejects.toThrow("SQLite worker database path must identify a regular file");
    expect(delegatedSession.pendingApproval).toBeUndefined();
    expect(await manager.listPendingRecords()).toEqual([]);
    expect(engine.getPendingOperatorProposal()).toBeNull();
    expect(runConfigSet).not.toHaveBeenCalled();
  });

  it.each([
    ...(["typed", "model tool"] as const).flatMap((source) =>
      (["closed", "live", "live-restricted"] as const).map((previousRun) => ({
        source,
        previousRun,
      })),
    ),
    { source: "typed" as const, previousRun: "storage-failure" as const },
    { source: "typed" as const, previousRun: "unregistered-closed" as const },
  ])(
    "asks the owner under Full Access via $source without inheriting a $previousRun proposal",
    async ({ source, previousRun }) => {
      const {
        engine,
        manager,
        authority,
        operationalRunInstance,
        delegatedSession,
        runConfigSet,
        broadcast,
        callChat,
        requested,
      } = await createDelegatedChatFixture(createTestGatewayScheduler(), source, previousRun);

      const firstCall = withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          fullPermission: true,
        },
        () =>
          callChat({
            sessionId: "delegate-full",
            message:
              source === "typed" ? "config set logging.level debug" : "Change the logging level.",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
          }),
      );
      await requested.promise;
      const first = expectDefined((await manager.listPendingRecords())[0], "owner approval");
      expect(runConfigSet).not.toHaveBeenCalled();
      const requestedAgain = createDeferred();
      broadcast.mockImplementation((event) => {
        if (event === "openclaw.approval.requested") {
          requestedAgain.resolve();
        }
      });
      expect(await manager.resolve(first.id, "allow-once", "operator")).toBe(true);
      const call = await firstCall;

      expect(call.error).toBeUndefined();
      expect(call).toMatchObject({
        ok: true,
        payload: { reply: expect.stringContaining("Done: set config logging.level to debug.") },
      });
      // Chief's web reply carries the outcome, not the CLI progress markers.
      expect(call.payload).toMatchObject({ reply: expect.not.stringContaining("[openclaw]") });
      expect(runConfigSet).toHaveBeenCalledOnce();
      expect(await manager.listPendingRecords()).toEqual([]);
      expect(engine.getPendingOperatorProposal()).toBeNull();
      expect(readLastSystemAgentAuditEntry()).toMatchObject({
        operation: "config.set",
        summary: "Set config logging.level",
      });
      expect(transcriptStoreMocks.appendTurn).not.toHaveBeenCalled();

      if (previousRun === "unregistered-closed") {
        const handle = engine.handle.bind(engine);
        vi.spyOn(engine, "handle").mockImplementationOnce(async (...args) => {
          const reply = await handle(...args);
          // Close the real requesting run after staging, before the Gateway resolves its proposal.
          expect(engine.getPendingOperatorProposal()?.operation).toEqual({
            kind: "config-set",
            path: "logging.level",
            value: "info",
          });
          expect(releaseAgentRunDelegatedAuthority(authority)).toBe(true);
          return reply;
        });
      }
      const proposalCall = withGatewayToolCallerIdentity(
        {
          agentId: "main",
          sessionKey: "agent:main:main",
          operationalRunInstance,
          fullPermission: previousRun === "unregistered-closed",
        },
        () =>
          callChat({
            sessionId: "delegate-full",
            message: "config set logging.level info",
            delegation: { agentId: "main", sessionKey: "agent:main:main" },
          }),
      );
      if (previousRun === "unregistered-closed") {
        await expect(proposalCall).rejects.toThrow(
          "system-agent approval authority is no longer active",
        );
        expect.soft(delegatedSession.pendingApproval).toBeUndefined();
        expect(await manager.listPendingRecords()).toEqual([]);
        expect.soft(engine.getPendingOperatorProposal()).toBeNull();
      } else {
        await requestedAgain.promise;
        expect(await manager.listPendingRecords()).toHaveLength(1);
      }
      expect(runConfigSet).toHaveBeenCalledOnce();
      const pending = (await manager.listPendingRecords())[0];
      if (previousRun === "closed") {
        releaseAgentRunDelegatedAuthority(authority);
        const pendingId = expectDefined(pending, "restricted proposal").id;
        await manager.forceDenyIfRuntimeAuthorityClosed(pendingId);
        expect((await manager.getSnapshot(pendingId))?.status).toBe("cancelled");
      }

      const replacementRun = createOperationalRunInstanceRef("delegated-replacement-run");
      const replacementAuthority = claimAgentRunDelegatedAuthority(replacementRun);
      const previousAuthorityActive =
        previousRun !== "closed" && previousRun !== "unregistered-closed";
      expect(validateAgentRunDelegatedAuthority(authority)).toBe(previousAuthorityActive);
      expect(validateAgentRunDelegatedAuthority(replacementAuthority)).toBe(true);
      const readOnly = () =>
        withGatewayToolCallerIdentity(
          {
            agentId: "main",
            sessionKey: "agent:main:main",
            operationalRunInstance: replacementRun,
            fullPermission: previousRun !== "live-restricted",
          },
          () =>
            callChat({
              sessionId: "delegate-full",
              message: "config get logging.level",
              delegation: { agentId: "main", sessionKey: "agent:main:main" },
            }),
        );
      if (previousRun === "storage-failure") {
        const forceDeny = manager.forceDenyIfRuntimeAuthorityClosed.bind(manager);
        const storageFailure = vi
          .spyOn(manager, "forceDenyIfRuntimeAuthorityClosed")
          .mockImplementation(async (id) => {
            if (!delegatedSession.pendingApproval) {
              await manager.forceDenyDetailed(id, "storage-corrupt", { kind: "system", id: null });
              throw new Error("approval storage unavailable");
            }
            return forceDeny(id);
          });
        await expect(readOnly()).rejects.toThrow("approval storage unavailable");
        expect(engine.getPendingOperatorProposal()).toBeNull();
        storageFailure.mockRestore();
      }
      const readOnlyReply = await readOnly();
      expect(readOnlyReply.error).toBeUndefined();
      expect.soft(runConfigSet).toHaveBeenCalledOnce();
      expect(readOnlyReply.payload).toMatchObject({
        reply: expect.stringContaining("logging.level: not set"),
      });
      expect(engine.getPendingOperatorProposal()).toBeNull();
      expect(await manager.listPendingRecords()).toEqual([]);
      if (pending) {
        expect(await manager.resolve(pending.id, "allow-once", "late-operator")).toBe(false);
        expect((await proposalCall).payload).toMatchObject({
          reply: expect.stringContaining("cancelled"),
        });
      }
      expect(validateAgentRunDelegatedAuthority(authority)).toBe(previousAuthorityActive);
    },
  );
});
