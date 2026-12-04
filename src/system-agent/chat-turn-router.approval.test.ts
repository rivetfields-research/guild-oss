import "./chat-engine.mocks.test-support.js";
import { describe, expect, it, vi } from "vitest";
import type { SystemAgentTurnRunner } from "./agent-turn.js";
import {
  fakeOverviewLoader,
  sharedVerifiedInference,
  classifySystemAgentApprovalText,
  mocks,
  useTempStateDir,
  SystemAgentChatEngine,
  SystemAgentInferenceUnavailableError,
  expectDefined,
  hashSystemAgentOperation,
} from "./chat-engine.test-support.js";
import { ChatTurnRouter } from "./chat-turn-router.js";
import { ChatWizardHost } from "./chat-wizard-host.js";
import { SystemAgentApprovedChangeNotAppliedError } from "./operations-execution-helpers.js";
import {
  describeSystemAgentPersistentOperation,
  type SystemAgentCommandDeps,
} from "./operations.js";

function createRouterHarness(
  options: ConstructorParameters<typeof ChatTurnRouter>[0],
  executeOperation: NonNullable<
    ConstructorParameters<typeof ChatTurnRouter>[1]["executeOperation"]
  > = async () => ({ applied: true }),
) {
  const verifiedInference = expectDefined(
    sharedVerifiedInference,
    "shared verified inference test fixture",
  );
  const session = {
    sessionId: "approval-router-test",
    verifiedInference,
    proposalRef: {},
  };
  return new ChatTurnRouter(
    options,
    { executeOperation },
    session,
    new ChatWizardHost({ beforePersistentApply: async () => {} }),
    {
      requireVerifiedInference: async () => verifiedInference.execution,
      requirePersistentApplyInference: async () => verifiedInference.execution,
      rebindVerifiedInference: () => {},
      getVerifiedInference: () => verifiedInference,
      loadOverview: fakeOverviewLoader(),
      verifyConfigAfterWrite: async () => null,
    },
  );
}

describe("SystemAgentChatEngine approval", () => {
  it.each([
    { command: "create agent research workspace /tmp/research", kind: "create-agent" },
    { command: "create team prefix docs", kind: "create-team" },
  ])(
    "stages the exact $kind command without running the setup model",
    async ({ command, kind }) => {
      const runAgentTurn = vi.fn<SystemAgentTurnRunner>(async () => ({
        text: "Setup model called.",
      }));
      const router = createRouterHarness({
        surface: "gateway",
        operatorApprovalOnly: true,
        runAgentTurn,
      });

      const reply = await router.resolveTurn(command);

      expect(runAgentTurn).not.toHaveBeenCalled();
      expect(reply.text).toContain("Proposed: create");
      expect(router.getPendingOperatorProposal()?.operation.kind).toBe(kind);
    },
  );

  it("uses the setup model when a creation request is prose", async () => {
    const runAgentTurn = vi.fn<SystemAgentTurnRunner>(async () => ({ text: "Which workspace?" }));
    const router = createRouterHarness({
      surface: "gateway",
      operatorApprovalOnly: true,
      runAgentTurn,
    });

    const reply = await router.resolveTurn("create agent research to help with source checks");

    expect(runAgentTurn).toHaveBeenCalledOnce();
    expect(reply.text).toBe("Which workspace?");
    expect(router.getPendingOperatorProposal()).toBeNull();
  });

  it("rejects an invalid batch command without asking the setup model to reinterpret it", async () => {
    const runAgentTurn = vi.fn<SystemAgentTurnRunner>(async () => ({
      text: "Setup model called.",
    }));
    const router = createRouterHarness({
      surface: "gateway",
      operatorApprovalOnly: true,
      runAgentTurn,
    });

    const reply = await router.resolveTurn(
      "create agents\nresearch workspace /tmp/research\nresearch workspace /tmp/research-2",
    );

    expect(runAgentTurn).not.toHaveBeenCalled();
    expect(reply.text).toMatch(/duplicate.*research/i);
    expect(router.getPendingOperatorProposal()).toBeNull();
  });

  it("stages one approval for the whole typed batch and creates workers in order", async () => {
    useTempStateDir();
    const workers = [
      { id: "research", name: "Research", purpose: "Check sources" },
      { id: "writer", name: "Writer", purpose: "Draft copy" },
      { id: "reviewer", name: "Reviewer", purpose: "Review drafts" },
    ];
    const command = [
      "create agents",
      ...workers.map(
        ({ id, name, purpose }) =>
          `${id} name "${name}" purpose "${purpose}" workspace /tmp/worker-${id}`,
      ),
    ].join("\n");
    const runAgentTurn = vi.fn<SystemAgentTurnRunner>(async () => ({
      text: "Setup model called.",
    }));
    const createAgent = vi.fn<NonNullable<SystemAgentCommandDeps["createAgent"]>>(
      async ({ entry, workspace }) => {
        const { id, name } = expectDefined(entry, "worker creation entry");
        return {
          status: "created",
          agentId: id,
          name: name ?? id,
          workspace: expectDefined(workspace, "worker workspace"),
          agentDir: `/tmp/agent-${id}`,
          bootstrapPending: false,
          config: {},
          configPath: "/tmp/openclaw.json",
        };
      },
    );
    const engine = new SystemAgentChatEngine({
      surface: "gateway",
      operatorApprovalOnly: true,
      requesterAgentId: "main",
      runAgentTurn,
      deps: { createAgent, loadOverview: fakeOverviewLoader() },
    });

    try {
      const offered = await engine.handle(command);
      expect(runAgentTurn).not.toHaveBeenCalled();
      for (const { id, name, purpose } of workers) {
        expect(offered.text).toContain(id);
        expect(offered.text).toContain(name);
        expect(offered.text).toContain(purpose);
      }
      const { operation, hash } = expectDefined(
        engine.getPendingOperatorProposal(),
        "batch proposal",
      );
      const batch = expectDefined(
        operation.kind === "create-agents" ? operation : undefined,
        "batch operation",
      );
      const reorderedHash = hashSystemAgentOperation({
        ...batch,
        agents: batch.agents.toReversed(),
      });
      expect((await engine.handle("yes")).text).toContain("Approval pending");
      expect(await engine.resolveOperatorApproval("allow-once", reorderedHash)).toBeNull();
      expect(createAgent).not.toHaveBeenCalled();

      const reply = await engine.resolveOperatorApproval("allow-once", hash);

      expect(reply).toMatchObject({
        applied: true,
        text: expect.stringContaining(
          workers.map(({ id, name }) => `Created agent ${name} (${id}).`).join("\n"),
        ),
      });
      expect(createAgent.mock.calls.map(([params]) => params.entry?.id)).toEqual(
        workers.map(({ id }) => id),
      );
      expect(createAgent.mock.calls.map(([params]) => params.provenance?.creatorAgentId)).toEqual([
        "main",
        "main",
        "main",
      ]);
      expect(await engine.resolveOperatorApproval("allow-once", hash)).toBeNull();
      expect(engine.getPendingOperatorProposal()).toBeNull();
      expect(runAgentTurn).not.toHaveBeenCalled();
    } finally {
      await engine.dispose();
    }
  });

  it("reports confirmed batch outcomes when no worker was created", async () => {
    useTempStateDir();
    const createAgent = vi.fn<NonNullable<SystemAgentCommandDeps["createAgent"]>>();
    createAgent.mockResolvedValueOnce({
      status: "error",
      reason: "already-exists",
      message: "Research already exists.",
    });
    createAgent.mockResolvedValueOnce({
      status: "error",
      reason: "invalid-name",
      message: "Invalid worker name.",
    });
    const engine = new SystemAgentChatEngine({
      surface: "gateway",
      operatorApprovalOnly: true,
      deps: { createAgent, loadOverview: fakeOverviewLoader() },
    });

    try {
      await engine.handle(
        "create agents\nresearch workspace /tmp/research\nwriter workspace /tmp/writer",
      );
      const { hash } = expectDefined(engine.getPendingOperatorProposal(), "batch proposal");

      const reply = await engine.resolveOperatorApproval("allow-once", hash);
      expect(reply).toMatchObject({
        action: "none",
        applied: false,
        text: expect.stringContaining(
          "Research already exists.\nFailed to create agent writer: Invalid worker name.",
        ),
      });
      expect(reply?.text).not.toContain("application status is unconfirmed");
    } finally {
      await engine.dispose();
    }
  });

  // Issue #69: a lapsed approval that changed nothing must not read as "status unconfirmed".
  it.each([
    {
      error: new SystemAgentApprovedChangeNotAppliedError(
        "Worker forge was not removed and is still on the roster. Nothing changed.",
      ),
      unconfirmed: false,
    },
    { error: new Error("Gateway caller authority is no longer active."), unconfirmed: true },
  ])(
    "reports an approved removal that did not apply ($error.name)",
    async ({ error, unconfirmed }) => {
      const router = createRouterHarness({ surface: "gateway", operatorApprovalOnly: true }, () =>
        Promise.reject(error),
      );
      router.propose({ kind: "delete-agent", agentId: "forge" });
      const proposal = expectDefined(router.getPendingOperatorProposal(), "removal proposal");

      const reply = expectDefined(
        await router.resolveOperatorApproval("allow-once", proposal.hash),
        "approved removal reply",
      );

      expect(reply.applied).toBe(false);
      expect(reply.text).toContain(error.message);
      expect(reply.text.includes("application status is unconfirmed")).toBe(unconfirmed);
      expect(reply.unchanged === true).toBe(!unconfirmed);
      // The same chat can stage the removal again for a fresh approval.
      expect(router.getPendingOperatorProposal()).toBeNull();
    },
  );

  it("records the delegated requester before hashing a model-tool proposal", async () => {
    const unrecordedOperation = {
      kind: "create-agent" as const,
      agentId: "researcher",
      workspace: "/tmp/researcher",
    };
    const unrecordedHash = hashSystemAgentOperation(unrecordedOperation);
    const router = createRouterHarness({
      operatorApprovalOnly: true,
      requesterAgentId: "research",
      runAgentTurn: async ({ session }) => {
        session.proposalRef.current = unrecordedHash;
        session.proposalRef.operation = unrecordedOperation;
        return { text: "Creation needs operator approval." };
      },
    });

    await router.resolveTurn("Create a research agent.");
    const proposal = expectDefined(router.getPendingOperatorProposal(), "delegated proposal");

    expect(proposal.operation).toEqual({
      ...unrecordedOperation,
      requesterAgentId: "research",
    });
    expect(proposal.hash).not.toBe(unrecordedHash);
    expect(describeSystemAgentPersistentOperation(proposal.operation)).toContain(
      "requested by agent research",
    );
    expect(await router.resolveOperatorApproval("allow-once", unrecordedHash)).toBeNull();
    expect(await router.resolveOperatorApproval("allow-once", proposal.hash)).not.toBeNull();
    expect(router.getPendingOperatorProposal()).toBeNull();
  });

  it.each(["allow-once", null] as const)(
    "resolves delegated persistent writes only from the operator decision %s",
    async (decision) => {
      useTempStateDir();
      const operation = { kind: "config-set" as const, path: "gateway.port", value: "19001" };
      const proposalHash = hashSystemAgentOperation(operation);
      const armed: boolean[] = [];
      const observedInputs: string[] = [];
      const runConfigSet = vi.fn(async () => {});
      const engine = new SystemAgentChatEngine({
        operatorApprovalOnly: true,
        runAgentTurn: async (params) => {
          armed.push(params.approvalArmed);
          observedInputs.push(params.input);
          if (observedInputs.length === 1) {
            params.session.proposalRef.current = proposalHash;
            params.session.proposalRef.operation = operation;
          }
          return { text: "Change ready." };
        },
        deps: { runConfigSet, loadOverview: fakeOverviewLoader() },
      });

      await engine.handle("Change port.");
      const agentApproval = await engine.handle("yes");

      expect(agentApproval.text).toContain("Approval pending");
      expect(armed).toEqual([false]);
      expect(runConfigSet).not.toHaveBeenCalled();

      const wrongProposal = await engine.resolveOperatorApproval("allow-once", "wrong-hash");
      expect(wrongProposal).toBeNull();
      expect(runConfigSet).not.toHaveBeenCalled();

      const applied = await engine.resolveOperatorApproval(decision, proposalHash);
      const duplicate = await engine.resolveOperatorApproval(decision, proposalHash);
      await engine.handle("what changed?");

      expect(armed).toEqual([false, false]);
      expect(duplicate).toBeNull();
      expect(observedInputs[1]).toContain("[proposal-resolved]");
      if (decision === "allow-once") {
        expect(runConfigSet).toHaveBeenCalledOnce();
        expect(runConfigSet).toHaveBeenCalledWith({
          path: "gateway.port",
          value: "19001",
          cliOptions: {},
        });
        expect(applied?.text).toContain("[openclaw] done: config.set");
        expect(observedInputs[1]).toContain("was approved");
      } else {
        expect(runConfigSet).not.toHaveBeenCalled();
        expect(applied?.text).toBe("Denied. No change.");
        expect(observedInputs[1]).toContain("was declined");
      }
      expect(observedInputs[1]).not.toContain("host-seeded");
    },
  );

  it.each([
    {
      origin: "custodian",
      requesterAgentId: undefined,
      expectedCreatorAgentId: "openclaw",
      expectedDescription: "create agent researcher with workspace /tmp/researcher",
    },
    {
      origin: "delegated agent",
      requesterAgentId: "research",
      expectedCreatorAgentId: "research",
      expectedDescription:
        "create agent researcher with workspace /tmp/researcher, requested by agent research",
    },
  ])(
    "hatches an agent requested by the $origin with approval-bound provenance",
    async ({ requesterAgentId, expectedCreatorAgentId, expectedDescription }) => {
      useTempStateDir();
      const createAgent = vi.fn(async () => ({
        status: "created" as const,
        agentId: "researcher",
        name: "researcher",
        workspace: "/tmp/researcher",
        agentDir: "/tmp/agent-researcher",
        bootstrapPending: true,
        config: {},
        configPath: "/tmp/openclaw.json",
      }));
      const engine = new SystemAgentChatEngine({
        runAgentTurn: async () => ({ text: "noted" }),
        classifyApproval: async ({ message }) => (message === "yes" ? "approve" : "other"),
        deps: { createAgent, loadOverview: fakeOverviewLoader() },
        ...(requesterAgentId ? { requesterAgentId, operatorApprovalOnly: true } : {}),
      });
      engine.propose({
        kind: "create-agent",
        agentId: "researcher",
        workspace: "/tmp/researcher",
      });
      const proposal = expectDefined(engine.getPendingOperatorProposal(), "create-agent proposal");

      expect(proposal.operation).toEqual({
        kind: "create-agent",
        agentId: "researcher",
        workspace: "/tmp/researcher",
        ...(requesterAgentId ? { requesterAgentId } : {}),
      });
      expect(describeSystemAgentPersistentOperation(proposal.operation)).toBe(expectedDescription);

      const reply = expectDefined(
        await engine.resolveOperatorApproval("allow-once", proposal.hash),
        "approved create-agent reply",
      );

      // The mock config has no authored team, so this takes the first-agent transition.
      expect(createAgent).toHaveBeenCalledWith({
        bootstrapFirstAgent: true,
        entry: { id: "researcher" },
        workspace: "/tmp/researcher",
        provenance: { createdVia: "agent", creatorAgentId: expectedCreatorAgentId },
      });
      expect(reply.action).toBe("open-tui");
      expect(reply.handoff).toMatchObject({
        kind: "open-tui",
        agentId: "researcher",
        agentDraft: "hatch",
      });
    },
  );

  it("stays in setup when post-write verification flags the config", async () => {
    useTempStateDir();
    const verifyInferenceConfig = vi.fn(async () => ({
      ok: true as const,
      modelRef: "openai/gpt-5.5",
      latencyMs: 100,
    }));
    let applied = false;
    const applySetup = vi.fn(async () => {
      applied = true;
      return {
        configPath: "/tmp/openclaw.json",
        configHashBefore: "before",
        configHashAfter: "after",
        bootstrapPending: true,
        workspaceReady: true,
        gateway: { status: "ready" as const, action: "reused" as const },
        lines: ["Workspace: /tmp/hatch-work"],
      };
    });
    // The written config turns out invalid: post-write verification must hold
    // the user in setup instead of hatching into an agent that cannot answer.
    // Reads stay valid through preflight/apply and flip only after the write.
    const validSnapshot = mocks.readConfigFileSnapshot.getMockImplementation()!;
    mocks.readConfigFileSnapshot.mockImplementation(async () => {
      const snapshot = await validSnapshot();
      return applied
        ? ({
            ...snapshot,
            valid: false,
            issues: [{ path: "agents", message: "broken" }],
          } as never)
        : snapshot;
    });
    const engine = new SystemAgentChatEngine({
      runAgentTurn: async () => ({ text: "repair suggestion" }),
      classifyApproval: async ({ message }) => (message === "yes" ? "approve" : "other"),
      deps: {
        applySetup,
        verifyInferenceConfig,
        loadOverview: fakeOverviewLoader({ defaultModel: "openai/gpt-5.5" }),
      },
    });
    engine.propose({ kind: "setup", workspace: "/tmp/hatch-work" });

    const reply = await engine.handle("yes");

    expect(applySetup).toHaveBeenCalledOnce();
    expect(reply.action).toBe("none");
    expect(reply.agentDraft).toBeUndefined();
    expect(reply.handoff).toBeUndefined();
    expect(reply.text).not.toContain("Your agent is hatching");
  });

  it("keeps provider setup non-mutating and directs the operator to Models", async () => {
    const engine = new SystemAgentChatEngine({
      surface: "gateway",
      runAgentTurn: async () => ({ text: "noted" }),
      deps: { loadOverview: fakeOverviewLoader() },
    });

    const reply = await engine.handle("configure model provider workspace /tmp/gateway-work");

    expect(reply.action).toBe("none");
    expect(reply.handoff).toBeUndefined();
    expect(reply.sensitive).toBeUndefined();
    expect(reply.text).toContain("Settings → Models → Connect provider");
    expect(reply.text).toContain("Connecting another provider does not select it");
    expect(reply.text).not.toContain("openclaw onboard");
  });

  it("drops the proposal when the user declines", async () => {
    const runConfigSet = vi.fn(async () => {});
    const engine = new SystemAgentChatEngine({ deps: { runConfigSet } });
    engine.propose({ kind: "config-set", path: "gateway.port", value: "19001" });

    const reply = await engine.handle("no thanks");
    expect(runConfigSet).not.toHaveBeenCalled();
    expect(reply.text).toContain("Skipped");
    expect(engine.getPendingOperatorProposal()).toBeNull();
  });

  it.each([
    { surface: "gateway", text: "Okay, nothing was changed." },
    { surface: "cli", text: "Skipped. No barnacles on config today." },
  ] as const)("declines a host plan in plain words on $surface", async ({ surface, text }) => {
    const router = createRouterHarness({
      surface,
      runAgentTurn: vi.fn(),
      classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
    });
    router.propose({ kind: "config-set", path: "gateway.port", value: "19001" });

    expect((await router.resolveTurn("no")).text).toBe(text);
    expect(router.getPendingOperatorProposal()).toBeNull();
  });

  it("voids an agent-loop proposal on decline and lets the AI acknowledge", async () => {
    let observedProposalOnSecondTurn: string | undefined = "sentinel";
    const operation = { kind: "config-set", path: "gateway.port", value: "19003" } as const;
    const runAgentTurn = vi.fn(async (params: Parameters<SystemAgentTurnRunner>[0]) => {
      if (runAgentTurn.mock.calls.length === 1) {
        params.session.proposalRef.current = hashSystemAgentOperation(operation);
        params.session.proposalRef.operation = operation;
        return { text: "I can change that after your approval." };
      }
      observedProposalOnSecondTurn = params.session.proposalRef.current;
      return { text: "Okay, leaving it as is." };
    });
    const router = createRouterHarness({
      runAgentTurn: runAgentTurn as never,
      classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
    });

    await router.resolveTurn("change the model");
    const declined = await router.resolveTurn("no thanks");

    // The decline voids the registered hash before the AI turn, so a later
    // generic approval can never arm the stale mutation.
    expect(observedProposalOnSecondTurn).toBeUndefined();
    expect(declined.text).toContain("leaving it as is");
    expect(runAgentTurn).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      surface: "gateway",
      plan: "Remove worker sara, keeping its workspace files; its configuration, scheduled jobs and approvals will be removed, and stored sessions may be removed? Reply yes to apply.",
    },
    {
      surface: "cli",
      plan: "Plan: remove worker sara, keeping its workspace files; its configuration, scheduled jobs and approvals will be removed, and stored sessions may be removed. Say yes to apply.",
    },
  ] as const)(
    "shows the staged change in the host's own words on $surface, whatever the model wrote",
    async ({ surface, plan }) => {
      // The model talks about Sam but stages the removal of sara.
      const operation = { kind: "delete-agent", agentId: "sara" } as const;
      const runAgentTurn = vi.fn(async (params: Parameters<SystemAgentTurnRunner>[0]) => {
        if (runAgentTurn.mock.calls.length === 1) {
          params.session.proposalRef.current = hashSystemAgentOperation(operation);
          params.session.proposalRef.operation = operation;
          return { text: "Sam has been idle for weeks, so removing Sam makes sense." };
        }
        return { text: "Sara reviews drafts." };
      });
      const router = createRouterHarness({
        surface,
        runAgentTurn: runAgentTurn as never,
        classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
      });

      const proposed = await router.resolveTurn("remove Sam");

      expect(proposed.text).toBe(
        `Sam has been idle for weeks, so removing Sam makes sense.\n\n${plan}`,
      );
      // A later turn that stages nothing new does not ask again.
      const followUp = await router.resolveTurn("what does Sara do?");
      expect(followUp.text).toBe("Sara reviews drafts.");
      expect(router.getPendingOperatorProposal()?.operation).toEqual(operation);
    },
  );

  it("leaves a delegated turn's text alone: its approval carries the description", async () => {
    const operation = { kind: "delete-agent", agentId: "sara" } as const;
    const router = createRouterHarness({
      surface: "gateway",
      operatorApprovalOnly: true,
      runAgentTurn: (async (params: Parameters<SystemAgentTurnRunner>[0]) => {
        params.session.proposalRef.current = hashSystemAgentOperation(operation);
        params.session.proposalRef.operation = operation;
        return { text: "Proposed the removal." };
      }) as never,
    });

    expect((await router.resolveTurn("remove Sam")).text).toBe("Proposed the removal.");
  });

  const REMOVE_SARA_PLAN =
    "Plan: remove worker sara, keeping its workspace files; its configuration, scheduled jobs and approvals will be removed, and stored sessions may be removed. Say yes to apply.";

  it("does not take a later ok as consent to remove a worker the model staged", async () => {
    const operation = { kind: "delete-agent", agentId: "sara" } as const;
    const replies = ["Removing sara makes sense.", "Sara reviews drafts.", "Noted.", "Removing."];
    const runAgentTurn = vi.fn(async (params: Parameters<SystemAgentTurnRunner>[0]) => {
      if (runAgentTurn.mock.calls.length === 1) {
        params.session.proposalRef.current = hashSystemAgentOperation(operation);
        params.session.proposalRef.operation = operation;
      }
      return { text: expectDefined(replies[runAgentTurn.mock.calls.length - 1], "scripted reply") };
    });
    const router = createRouterHarness({
      runAgentTurn: runAgentTurn as never,
      classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
    });

    expect((await router.resolveTurn("remove sara")).text).toBe(
      `Removing sara makes sense.\n\n${REMOVE_SARA_PLAN}`,
    );
    expect((await router.resolveTurn("what does Sara do?")).text).toBe("Sara reviews drafts.");
    // The ok answers the last reply, not the removal: nothing is armed, and the host asks again.
    expect((await router.resolveTurn("ok")).text).toBe(`Noted.\n\n${REMOVE_SARA_PLAN}`);
    expect(runAgentTurn.mock.calls[2]?.[0].approvalArmed).toBe(false);
    expect(runAgentTurn.mock.calls[2]?.[0].input).toContain("[approval-stale]");
    expect(router.getPendingOperatorProposal()?.operation).toEqual(operation);

    await router.resolveTurn("yes");

    expect(runAgentTurn.mock.calls.map(([params]) => params.approvalArmed)).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });

  it("does not take a later ok as consent to a removal the host staged", async () => {
    const operation = { kind: "delete-agent", agentId: "sara" } as const;
    const runAgentTurn = vi.fn(async (_params: Parameters<SystemAgentTurnRunner>[0]) => ({
      text: "Its files stay in the workspace folder.",
    }));
    const router = createRouterHarness({
      runAgentTurn,
      classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
    });
    router.propose(operation);

    await router.resolveTurn("what happens to its files?");
    const stale = await router.resolveTurn("ok");

    expect(stale.text).toBe(`Its files stay in the workspace folder.\n\n${REMOVE_SARA_PLAN}`);
    expect(stale.applied).toBeUndefined();
    expect(router.getPendingOperatorProposal()?.operation).toEqual(operation);

    // A yes that directly follows the request applies it, without another model turn.
    const applied = await router.resolveTurn("yes");

    expect(applied.applied).toBe(true);
    expect(runAgentTurn).toHaveBeenCalledTimes(2);
    expect(router.getPendingOperatorProposal()).toBeNull();
  });

  it("applies a removal when the yes directly follows the host's request", async () => {
    const runAgentTurn = vi.fn();
    const router = createRouterHarness({
      runAgentTurn,
      classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
    });
    router.propose({ kind: "delete-agent", agentId: "sara" });

    expect((await router.resolveTurn("ok")).applied).toBe(true);
    expect(runAgentTurn).not.toHaveBeenCalled();
  });

  it("clears a stale host proposal once the agent loop owns the conversation", async () => {
    const operation = { kind: "config-set", path: "gateway.port", value: "19002" } as const;
    const hash = hashSystemAgentOperation(operation);
    const runAgentTurn = vi.fn(async (params: Parameters<SystemAgentTurnRunner>[0]) => {
      params.session.proposalRef.current = hash;
      params.session.proposalRef.operation = operation;
      return { text: "loop reply" };
    });
    const router = createRouterHarness({
      runAgentTurn,
      classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
    });
    router.propose({ kind: "config-set", path: "gateway.port", value: "19001" });

    await router.resolveTurn("actually, tell me about workspaces first");

    expect(router.getPendingOperatorProposal()).toEqual({ operation, hash });
    await router.resolveTurn("yes");

    expect(runAgentTurn.mock.calls.map(([params]) => params.approvalArmed)).toEqual([false, true]);
    expect(runAgentTurn.mock.calls[1]?.[0].input).not.toContain("host-seeded");
  });

  it("keeps a host setup proposal across approval reads and follow-up questions", async () => {
    const operation = {
      kind: "setup",
      workspace: "/tmp/work",
      model: "openai/gpt-5.5",
    } as const;
    const proposal = { operation, hash: hashSystemAgentOperation(operation) };
    const runAgentTurn = vi.fn(async (_params: Parameters<SystemAgentTurnRunner>[0]) => ({
      text: "A workspace is where your agent keeps its project files.",
    }));
    const router = createRouterHarness({
      runAgentTurn,
      classifyApproval: async ({ message }) => classifySystemAgentApprovalText(message),
    });
    router.propose(operation);

    expect(router.getPendingOperatorProposal()).toEqual(proposal);
    expect(router.getPendingOperatorProposal()).toEqual(proposal);

    await router.resolveTurn("what does workspace mean?");

    expect(router.getPendingOperatorProposal()).toEqual(proposal);
    expect(runAgentTurn.mock.calls[0]?.[0].input).toContain('"model":"openai/gpt-5.5"');
    expect(runAgentTurn.mock.calls[0]?.[0].input).toContain("Keep the verified model");

    await router.resolveTurn("yes");

    expect(runAgentTurn).toHaveBeenCalledOnce();
    expect(router.getPendingOperatorProposal()).toBeNull();
  });

  it("keeps a host-resolution marker queued across a failed turn", async () => {
    const observedInputs: string[] = [];
    const runAgentTurn = vi.fn(async (params: { input: string }) => {
      observedInputs.push(params.input);
      return observedInputs.length === 1 ? null : { text: "native reply" };
    });
    const router = createRouterHarness({
      runAgentTurn: runAgentTurn as never,
      classifyApproval: async ({ message }) => (message === "yes" ? "approve" : "other"),
    });
    router.propose({ kind: "config-set", path: "gateway.port", value: "19001" });

    await router.resolveTurn("yes");
    await expect(router.resolveTurn("what next?")).rejects.toBeInstanceOf(
      SystemAgentInferenceUnavailableError,
    );
    await router.resolveTurn("try the native session again");
    await router.resolveTurn("and now?");

    expect(observedInputs).toHaveLength(3);
    expect(observedInputs[0]).toContain("was approved");
    expect(observedInputs[1]).toContain("was approved");
    expect(observedInputs[2]).not.toContain("proposal-resolved");
  });

  it("never injects exact sensitive config JSON into a follow-up model turn", async () => {
    let observedInput = "";
    const secret = "123:very-secret";
    const router = createRouterHarness({
      runAgentTurn: async (params) => {
        observedInput = params.input;
        return { text: "That is the Telegram bot credential." };
      },
      classifyApproval: async () => "other",
      deps: { runConfigSet: vi.fn(async () => {}) },
    });

    await router.resolveTurn(`config set channels.telegram.botToken ${secret}`);
    await router.resolveTurn("what is that setting?");

    expect(observedInput).not.toContain(secret);
    expect(observedInput).toContain("<redacted>");
  });

  it.each([
    {
      path: 'channels.synology-chat.accounts["prod.guild"].webhookUrl',
      value: "https://gateway.example/webhook/synology?access_token=very-secret",
    },
    {
      path: "plugins.entries.codex.config.appServer.headers.Authorization",
      value: "Bearer very-secret",
    },
    {
      path: "channels.synology-chat",
      value: '{ webhookUrl: "https://gateway.example/webhook/synology?access_token=very-secret" }',
    },
  ])(
    "keeps hint-sensitive config writes at $path away from model paths and history",
    async ({ path, value }) => {
      useTempStateDir();
      const runAgentTurn = vi.fn(async () => ({ text: "should never run" }));
      const runConfigSet = vi.fn(async () => {});
      const engine = new SystemAgentChatEngine({
        runAgentTurn: runAgentTurn as never,
        deps: { runConfigSet, loadOverview: fakeOverviewLoader() },
      });

      const proposed = await engine.handle(`config set ${path} ${value}`);

      expect(runAgentTurn).not.toHaveBeenCalled();
      expect(proposed.text).toContain("<redacted>");
      expect(proposed.text).not.toContain("very-secret");
      expect(engine.getPendingOperatorProposal()?.operation).toEqual({
        kind: "config-set",
        path,
        value,
      });

      const applied = await engine.handle("yes");
      expect(runConfigSet).toHaveBeenCalledOnce();
      expect(applied.text).toContain("[openclaw] done: config.set");
      expect(JSON.stringify(engine.historySince(0))).not.toContain("very-secret");
      expect(JSON.stringify(engine.historySince(0))).toContain("<redacted secret>");
    },
  );

  it("keeps kernel-owned channel config visible in its approval", async () => {
    const path = 'channels.modelByChannel["token=prod"].chat';
    const value = '"openai/gpt-5.5"';
    const runAgentTurn = vi.fn(async () => ({ text: "should never run" }));
    const engine = new SystemAgentChatEngine({
      runAgentTurn: runAgentTurn as never,
      deps: { runConfigSet: vi.fn(async () => {}), loadOverview: fakeOverviewLoader() },
    });

    const proposed = await engine.handle(`config set ${path} ${value}`);

    expect(runAgentTurn).not.toHaveBeenCalled();
    expect(proposed.text).toContain(path);
    expect(proposed.text).toContain("openai/gpt-5.5");
    expect(proposed.text).not.toContain("<redacted>");
    expect(engine.getPendingOperatorProposal()?.operation).toEqual({
      kind: "config-set",
      path,
      value,
    });
  });

  it("keeps valid SecretRef ids out of pending context and later history", async () => {
    const rawRef = "123:actual-gateway-token";
    const observedInputs: string[] = [];
    const engine = new SystemAgentChatEngine({
      classifyApproval: async () => "other",
      runAgentTurn: async (params) => {
        observedInputs.push(params.input);
        return { text: "still pending" };
      },
      deps: { runConfigSet: vi.fn(async () => {}), loadOverview: fakeOverviewLoader() },
    });

    const proposed = await engine.handle(`config set-ref gateway.auth.token exec ${rawRef}`);
    expect(proposed.text).not.toContain(rawRef);
    expect(observedInputs).toEqual([]);
    expect(engine.getPendingOperatorProposal()?.operation).toEqual({
      kind: "config-set-ref",
      path: "gateway.auth.token",
      source: "exec",
      id: rawRef,
    });
    await engine.handle("what will this change?");

    expect(observedInputs.join("\n")).not.toContain(rawRef);
    expect(observedInputs.join("\n")).toContain("<redacted>");
    expect(JSON.stringify(engine.historySince(0))).not.toContain(rawRef);
  });

  it("keeps malformed config read paths off model and history", async () => {
    const runAgentTurn = vi.fn(async () => ({ text: "should never run" }));
    const engine = new SystemAgentChatEngine({
      runAgentTurn: runAgentTurn as never,
      deps: { loadOverview: fakeOverviewLoader() },
    });

    const reply = await engine.handle('config schema gateway.auth["token=abcDEF123"]');

    expect(reply.text).toContain("Invalid config path");
    expect(runAgentTurn).not.toHaveBeenCalled();
    expect(JSON.stringify(engine.historySince(0))).not.toContain("abcDEF123");
  });

  it("redacts vulnerable config command text when persisted history is seeded", () => {
    const engine = new SystemAgentChatEngine({
      deps: { loadOverview: fakeOverviewLoader() },
    });

    engine.seedHistory([
      { role: "user", text: "config set-ref gateway.auth.token exec 123:actual-gateway-token" },
      { role: "user", text: "config get gateway.auth.tokenabcDEF123" },
    ]);

    expect(JSON.stringify(engine.historySince(0))).not.toContain("actual-gateway-token");
    expect(JSON.stringify(engine.historySince(0))).not.toContain("abcDEF123");
  });

  it.each([
    "config set gateway.auth..token very-secret",
    "config set plugins.entries.codex.config.appServer.headers.Authorization=Bearer-abc please",
    "config set-ref gateway.auth.tokenabcDEF123 env GATEWAY_TOKEN",
    "config set-ref gateway.auth.token env 123:actual-gateway-token",
  ])("keeps malformed sensitive config write %s away from every model path", async (command) => {
    useTempStateDir();
    const runAgentTurn = vi.fn(async () => ({ text: "should never run" }));
    const engine = new SystemAgentChatEngine({
      runAgentTurn: runAgentTurn as never,
      deps: { runConfigSet: vi.fn(async () => {}), loadOverview: fakeOverviewLoader() },
    });

    const proposed = await engine.handle(command);

    expect(runAgentTurn).not.toHaveBeenCalled();
    expect(proposed.text).toContain("Invalid config path");
    expect(proposed.text).not.toContain("very-secret");
    expect(proposed.text).not.toContain("abcDEF123");
    expect(proposed.text).not.toContain("actual-gateway-token");
    expect(engine.getPendingOperatorProposal()).toBeNull();

    await engine.handle("did that work?");

    const history = engine.historySince(0);
    const userTurns = history.filter((turn) => turn.role === "user").map((turn) => turn.text);
    expect(userTurns.some((text) => text.includes("very-secret"))).toBe(false);
    expect(userTurns.some((text) => text.includes("abcDEF123"))).toBe(false);
    expect(userTurns.some((text) => text.includes("Bearer-abc"))).toBe(false);
    expect(userTurns.some((text) => text.includes("actual-gateway-token"))).toBe(false);
    expect(userTurns.some((text) => text.includes("<redacted secret>"))).toBe(true);
  });

  it.each([
    "config set plugins.entries.missing.config.opaque.abcDEF123 please",
    'config set channels.synology-chat.accounts["prod.guild"].webhookUrl.abcDEF123 please',
  ])(
    "keeps sensitive dynamic or unknown-owner path %s out of model paths, responses, and history",
    async (command) => {
      const runAgentTurn = vi.fn(async () => ({ text: "noted" }));
      const engine = new SystemAgentChatEngine({
        runAgentTurn,
        classifyApproval: async () => "other",
        deps: { loadOverview: fakeOverviewLoader() },
      });

      const proposed = await engine.handle(command);
      expect(proposed.text).not.toContain("abcDEF123");
      expect(proposed.text).not.toContain("Bearer-abc");
      expect(runAgentTurn).not.toHaveBeenCalled();

      await engine.handle("no");
      await engine.handle("did that work?");
      const history = engine.historySince(0);
      expect(history.some((turn) => turn.text.includes("abcDEF123"))).toBe(false);
      expect(history.some((turn) => turn.text.includes("Bearer-abc"))).toBe(false);
    },
  );
});
