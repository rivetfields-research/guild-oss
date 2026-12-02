import "./chat-engine.mocks.test-support.js";
import { describe, expect, it, vi } from "vitest";
import {
  getPreparedModelRuntimePluginGeneration,
  withPreparedModelRuntimePluginGenerationScope,
} from "../agents/prepared-model-runtime-generation-scope.js";
import type { PreparedModelRuntimePluginGeneration } from "../agents/prepared-model-runtime.types.js";
import type { SystemAgentSession } from "./agent-turn.js";
import type { SystemAgentTurnDeps } from "./agent-turn.test-support.js";
import {
  createSystemAgentVerifiedInferenceTestFixture,
  fakeOverviewLoader,
  useTempStateDir,
  configSnapshot,
  createAmbientVerifiedBinding,
  SystemAgentChatEngine,
  RuntimeSystemAgentChatEngine,
  runSystemAgentTurnWithDeps,
  type OpenClawConfig,
  type SystemAgentChatEngineOptions,
  type WizardPrompter,
} from "./chat-engine.test-support.js";
import { SystemAgentInferenceRouteStaleError } from "./inference-error.js";

const driftBaseConfig = {
  agents: { defaults: { model: "openai/gpt-5.5" } },
  models: {
    providers: {
      openai: {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "test-key",
        auth: "api-key",
        models: [],
      },
    },
  },
} satisfies OpenClawConfig;
const driftChangedConfig = {
  agents: { defaults: { model: "anthropic/claude-opus-4-8" } },
} satisfies OpenClawConfig;

describe("SystemAgentChatEngine facade", () => {
  it.each(["requester", "alternate"])("preserves runtime ownership for %s", async (requester) => {
    useTempStateDir();
    const config: OpenClawConfig = {
      agents: {
        defaults: { model: "openai/gpt-5.5" },
        entries: { alternate: { model: "openai/gpt-5.5" } },
      },
    };
    const inference = await createSystemAgentVerifiedInferenceTestFixture(config);
    expect(inference.binding.execution.agentId).toBe("alternate");
    const inheritedGeneration = {} as PreparedModelRuntimePluginGeneration;
    const observedGenerations: Array<PreparedModelRuntimePluginGeneration | undefined> = [];
    const runEmbeddedAgent = vi.fn(async () => {
      observedGenerations.push(getPreparedModelRuntimePluginGeneration());
      return { meta: { finalAssistantVisibleText: "ready" } };
    });
    const planGreeting = vi.fn(async () => {
      observedGenerations.push(getPreparedModelRuntimePluginGeneration());
      return null;
    });
    const engine = new SystemAgentChatEngine({
      requesterAgentId: requester,
      verifiedInference: inference.binding,
      planGreeting,
      runAgentTurn: (params) =>
        runSystemAgentTurnWithDeps(params, {
          ...inference.deps,
          readConfigFileSnapshot: async () => configSnapshot(config),
          runEmbeddedAgent: runEmbeddedAgent as never,
        }),
      deps: {
        ...inference.deps,
        readConfigFileSnapshot: async () => configSnapshot(config),
        loadOverview: fakeOverviewLoader(),
      },
    });
    try {
      await withPreparedModelRuntimePluginGenerationScope(inheritedGeneration, () =>
        engine.handle("continue setup"),
      );
      await withPreparedModelRuntimePluginGenerationScope(inheritedGeneration, () =>
        engine.planGreeting({ overview: {} as never, facts: {} as never, timeoutMs: 10 }),
      );
      const expectedGeneration = requester === "alternate" ? inheritedGeneration : undefined;
      expect(observedGenerations).toEqual([expectedGeneration, expectedGeneration]);
    } finally {
      await engine.dispose();
    }
  });

  it("ends a partial timed-out agent turn without starting a second planner inference", async () => {
    useTempStateDir();
    const config: OpenClawConfig = {
      agents: { defaults: { model: "openai/gpt-5.6-luna" } },
    };
    const inference = await createSystemAgentVerifiedInferenceTestFixture(config);
    const planner = vi
      .spyOn(await import("./assistant.js"), "planSystemAgentCommand")
      .mockResolvedValue({ reply: "A second inference ran." });
    const runEmbeddedAgent = vi
      .fn<NonNullable<SystemAgentTurnDeps["runEmbeddedAgent"]>>()
      .mockResolvedValueOnce({
        meta: {
          durationMs: 120_000,
          finalAssistantVisibleText: "I'll begin checking your setup.",
          aborted: true,
          timeoutPhase: "provider",
          error: { kind: "incomplete_turn", message: "The setup turn timed out." },
        },
      })
      .mockResolvedValue({ meta: { durationMs: 1, finalAssistantVisibleText: "Ready to retry." } });
    let failedSession: SystemAgentSession | undefined;
    const engine = new SystemAgentChatEngine({
      verifiedInference: inference.binding,
      runAgentTurn: (params) => {
        failedSession = params.session;
        params.session.proposalRef.current = "unfinished-proposal";
        params.session.proposalRef.operation = { kind: "setup" };
        params.session.cliSession = { routeKey: "old", binding: { sessionId: "old" } };
        return runSystemAgentTurnWithDeps(params, {
          ...inference.deps,
          readConfigFileSnapshot: async () => configSnapshot(config),
          runEmbeddedAgent: runEmbeddedAgent as never,
        });
      },
      deps: {
        ...inference.deps,
        readConfigFileSnapshot: async () => configSnapshot(config),
        loadOverview: fakeOverviewLoader(),
      },
    });
    try {
      await expect(engine.handle("What is the next setup step?")).rejects.toMatchObject({
        code: "SYSTEM_AGENT_INFERENCE_UNAVAILABLE",
        message: expect.stringContaining("The setup turn timed out."),
      });
      expect(runEmbeddedAgent).toHaveBeenCalledOnce();
      expect(planner).not.toHaveBeenCalled();
      expect(engine.getPendingOperatorProposal()).toBeNull();
      expect(failedSession?.cliSession).toBeUndefined();
      expect(engine.historyLength()).toBe(0);
      await expect(engine.handle("Try the next step again.")).resolves.toMatchObject({
        text: "Ready to retry.",
      });
      expect(runEmbeddedAgent).toHaveBeenCalledTimes(2);
      expect(planner).not.toHaveBeenCalled();
    } finally {
      planner.mockRestore();
      await engine.dispose();
    }
  });

  it("rejects a seeded approval when its binding changes during classification", async () => {
    const baseConfig = {
      agents: { defaults: { model: "openai/gpt-5.5" } },
      models: {
        providers: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            auth: "api-key",
            models: [],
          },
        },
      },
    } satisfies OpenClawConfig;
    const changedConfig = {
      agents: { defaults: { model: "anthropic/claude-opus-4-8" } },
    } satisfies OpenClawConfig;
    const verifiedInference = await createAmbientVerifiedBinding(baseConfig);
    let currentConfig = baseConfig as OpenClawConfig;
    const runConfigSet = vi.fn(async () => {});
    const engine = new SystemAgentChatEngine({
      verifiedInference,
      classifyApproval: async () => {
        currentConfig = changedConfig;
        return "approve";
      },
      deps: {
        readConfigFileSnapshot: vi.fn(async () => configSnapshot(currentConfig)) as never,
        runConfigSet,
      },
    });
    engine.propose({ kind: "config-set", path: "gateway.port", value: "19001" });

    await expect(engine.handle("yes")).rejects.toMatchObject({
      message: expect.stringContaining("verified inference route changed"),
    });
    expect(runConfigSet).not.toHaveBeenCalled();
  });

  it("rejects a setup write without a verified inference binding", async () => {
    useTempStateDir();
    const applySetup = vi.fn(async () => ({
      configPath: "/tmp/openclaw.json",
      configHashBefore: null,
      configHashAfter: "after",
      bootstrapPending: false,
      workspaceReady: true,
      gateway: { status: "ready" as const, action: "reused" as const },
      lines: ["Workspace: /tmp/work"],
    }));
    expect(
      () =>
        new RuntimeSystemAgentChatEngine({
          surface: "cli",
          runAgentTurn: async () => null,
          deps: {
            applySetup,
            loadOverview: fakeOverviewLoader(),
          },
        } as unknown as SystemAgentChatEngineOptions),
    ).toThrow("openclaw onboard");
    expect(applySetup).not.toHaveBeenCalled();
  });

  it("does not expose an agent reply after its inference owner drifts", async () => {
    const baseConfig = {
      agents: { defaults: { model: "openai/gpt-5.5" } },
      models: {
        providers: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKey: "test-key",
            auth: "api-key",
            models: [],
          },
        },
      },
    } satisfies OpenClawConfig;
    const changedConfig = {
      agents: { defaults: { model: "anthropic/claude-opus-4-8" } },
    } satisfies OpenClawConfig;
    const verifiedInference = await createAmbientVerifiedBinding(baseConfig);
    let currentConfig: OpenClawConfig = baseConfig;
    const runAgentTurn = vi.fn(async () => {
      currentConfig = changedConfig;
      return { text: "stale reply" };
    });
    const engine = new SystemAgentChatEngine({
      verifiedInference,
      runAgentTurn,
      deps: {
        readConfigFileSnapshot: vi.fn(async () => configSnapshot(currentConfig)) as never,
        loadOverview: fakeOverviewLoader(),
      },
    });

    const error = await engine.handle("what should I do next?").catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      message: expect.stringContaining("verified inference route changed"),
    });
    // The turn already ran; only a turn-start mismatch may run the input again.
    expect(error).not.toBeInstanceOf(SystemAgentInferenceRouteStaleError);
  });

  it("reports a route changed between turns before running the turn", async () => {
    const verifiedInference = await createAmbientVerifiedBinding(driftBaseConfig);
    const runAgentTurn = vi.fn(async () => ({ text: "must not run" }));
    const engine = new SystemAgentChatEngine({
      verifiedInference,
      runAgentTurn,
      deps: {
        readConfigFileSnapshot: vi.fn(async () => configSnapshot(driftChangedConfig)) as never,
        loadOverview: fakeOverviewLoader(),
      },
    });

    const error = await engine.handle("create a worker").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SystemAgentInferenceRouteStaleError);
    expect(error.message).toBe(
      "The verified inference route changed or could not be reverified during this turn. Start a new Guild conversation to verify the current route.",
    );
    expect(runAgentTurn).not.toHaveBeenCalled();
  });

  it("never offers hosted-wizard input for another run after the route changes", async () => {
    useTempStateDir();
    const verifiedInference = await createAmbientVerifiedBinding(driftBaseConfig);
    let currentConfig: OpenClawConfig = driftBaseConfig;
    const engine = new SystemAgentChatEngine({
      surface: "gateway",
      verifiedInference,
      runAgentTurn: async () => null,
      deps: {
        readConfigFileSnapshot: vi.fn(async () => configSnapshot(currentConfig)) as never,
        loadOverview: fakeOverviewLoader(),
      },
      runChannelSetupWizard: async (_channel: string, prompter: WizardPrompter) => {
        await prompter.text({ message: "Bot token", sensitive: true });
      },
    });
    expect((await engine.handle("connect telegram")).sensitive).toBe(true);
    currentConfig = driftChangedConfig;

    const error = await engine.handle("synthetic-bot-token").catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: "SYSTEM_AGENT_INFERENCE_UNAVAILABLE" });
    expect(error).not.toBeInstanceOf(SystemAgentInferenceRouteStaleError);
  });

  it("preserves the inference failure without a second model attempt", async () => {
    const engine = new SystemAgentChatEngine({
      runAgentTurn: async () => {
        throw new Error("workspace owner openclaw is missing from the roster");
      },
      deps: { loadOverview: fakeOverviewLoader() },
    });

    await expect(engine.handle("please make everything nice")).rejects.toThrow(
      "workspace owner openclaw is missing from the roster",
    );
  });
});
