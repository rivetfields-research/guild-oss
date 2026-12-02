// A Chief "yes" applies the exact staged proposal once, and a proposal lost to
// a renewed conversation is re-offered instead of denied (issue #51).
// Real openclaw.chat handler, engine, router, and openclaw tool; only the
// model turn is scripted and the create-agent write is counted.
import "../../system-agent/chat-engine.mocks.test-support.js";
import { expectDefined } from "@openclaw/normalization-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemAgentTool } from "../../agents/tools/system-agent-tool.js";
import { resetCommandQueueStateForTest } from "../../process/command-queue.test-support.js";
import type { SystemAgentTurnRunner } from "../../system-agent/agent-turn.js";
import { mocks as engineMocks } from "../../system-agent/chat-engine.test-support.js";
import { systemAgentHandlers, type SystemAgentChatSession } from "./system-agent.js";
import type { GatewayClient, GatewayRequestContext, RespondFn } from "./types.js";

type TranscriptTurn = { role: "user" | "assistant" | "reset"; text: string; at: number };

const h = vi.hoisted(() => ({
  verify: vi.fn(),
  created: [] as unknown[],
  turns: [] as Array<{ input: string; approvalArmed: boolean }>,
  transcript: [] as TranscriptTurn[],
}));

vi.mock("../../system-agent/inference-fallback.js", () => ({
  verifySystemAgentInferenceWithFallback: h.verify,
}));
// mock-isolation: The durable transcript is the only state a restart keeps; an
// in-memory list stands in for its SQLite owner.
vi.mock("../../system-agent/transcript-store.js", () => ({
  readTranscriptTailAsync: vi.fn(async () => []),
  createSystemAgentTranscriptStore: () => ({
    assertCurrent: () => undefined,
    appendTurn: async (turn: TranscriptTurn) => {
      h.transcript.push(turn);
    },
    appendReset: async () => {
      h.transcript.push({ role: "reset", text: "", at: Date.now() });
    },
    readTail: async (limit: number) => {
      const lastReset = h.transcript.findLastIndex((turn) => turn.role === "reset");
      return h.transcript.slice(lastReset + 1).slice(-limit);
    },
  }),
}));
vi.mock("../../system-agent/operations.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../system-agent/operations.js")>();
  return {
    ...actual,
    executeSystemAgentOperation: vi.fn(async (operation, runtime, options) => {
      if (operation.kind === "create-agent" && options?.approved === true) {
        h.created.push(operation);
        runtime.log(`Created ${operation.agentId}.`);
        return { applied: true };
      }
      return await actual.executeSystemAgentOperation(operation, runtime, options);
    }),
  };
});
vi.mock("../../system-agent/inference-guard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../system-agent/inference-guard.js")>()),
  requireSystemAgentPersistentApplyInference: vi.fn(async ({ binding }) => binding.execution),
}));
vi.mock("../../system-agent/verified-inference.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../system-agent/verified-inference.js")>();
  return {
    ...actual,
    // Clearing the shared binding makes the turn-start check report a stale route.
    resolveSystemAgentVerifiedInferenceRoute: async (
      ...args: Parameters<typeof actual.resolveSystemAgentVerifiedInferenceRoute>
    ) => (args[0] === engineMocks.sharedVerifiedInference ? args[0].execution : null),
  };
});

// The model says why; the host adds the exact staged change and asks for the yes.
const MODEL_OFFER = "I'll create stony-social to manage your social media.";
const HOST_PLAN =
  'Create agent stony-social with workspace the default for this agent, purpose: "social media"? Reply yes to apply.';
const OFFER = `${MODEL_OFFER}\n\n${HOST_PLAN}`;
const CREATE_ARGS = { action: "create_agent", agentId: "stony-social", purpose: "social media" };

// Scripted model: its memory lives exactly as long as the SystemAgentSession,
// like the real in-memory model transcript. It uses the real openclaw tool, so
// staging and approval go through the production proposal gates.
const modelMemory = new WeakMap<object, { offered?: boolean }>();
const scriptedModel: SystemAgentTurnRunner = async ({ input, session, approvalArmed }) => {
  h.turns.push({ input, approvalArmed });
  const memory = modelMemory.get(session) ?? {};
  modelMemory.set(session, memory);
  const directiveRef: { current?: never } = {};
  const tool = createSystemAgentTool({
    agentId: "main",
    surface: "gateway",
    approvalArmed,
    proposalRef: session.proposalRef,
    directiveRef: directiveRef as never,
  });
  const offer = async (text: string) => {
    await tool.execute("propose", CREATE_ARGS, undefined as never);
    memory.offered = true;
    return { text };
  };
  if (input.endsWith("make a new agent for my social media. Name it stony-social")) {
    return await offer(MODEL_OFFER);
  }
  if (memory.offered) {
    await tool.execute("apply", { ...CREATE_ARGS, approved: true }, undefined as never);
    memory.offered = false;
    return {
      text: "Creating stony-social.",
      ...(directiveRef.current ? { directive: directiveRef.current } : {}),
    };
  }
  if (input.includes("[proposal-expired]") && input.includes("stony-social")) {
    return await offer("That offer is no longer active. I'll create stony-social again.");
  }
  return { text: "I don't have a pending proposal in this conversation." };
};
vi.mock("../../system-agent/agent-turn.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../system-agent/agent-turn.js")>()),
  runSystemAgentTurn: (...args: Parameters<SystemAgentTurnRunner>) => scriptedModel(...args),
}));

const client = { connId: "conn", connect: { device: { id: "device" } } } as GatewayClient;
const startGateway = () =>
  ({
    systemAgentSessions: new Map<string, SystemAgentChatSession>(),
  }) as unknown as GatewayRequestContext;

async function chat(context: GatewayRequestContext, message: string): Promise<string> {
  const calls: Array<{ ok: boolean; payload?: unknown; error?: unknown }> = [];
  const respond: RespondFn = (ok, payload, error) => calls.push({ ok, payload, error });
  await expectDefined(
    systemAgentHandlers["openclaw.chat"],
    "openclaw.chat handler",
  )({
    params: { sessionId: "chief", message, context: { page: "custodian" } },
    client,
    context,
    respond,
  } as never);
  const call = expectDefined(calls[0], "openclaw.chat response");
  expect(call.ok).toBe(true);
  return (call.payload as { reply: string }).reply;
}

const binding = () => expectDefined(engineMocks.sharedVerifiedInference, "verified binding");
let verifiedBinding: ReturnType<typeof binding>;

beforeEach(() => {
  verifiedBinding ??= binding();
  engineMocks.sharedVerifiedInference = verifiedBinding;
  h.created.length = 0;
  h.turns.length = 0;
  h.transcript.length = 0;
  h.verify.mockImplementation(async () => {
    // A live re-verification restores the current route.
    engineMocks.sharedVerifiedInference = verifiedBinding;
    return { ok: true, binding: verifiedBinding };
  });
});

afterEach(() => {
  engineMocks.sharedVerifiedInference = verifiedBinding;
  resetCommandQueueStateForTest();
});

const PROPOSE = "make a new agent for my social media. Name it stony-social";

async function expectExpiredYesIsReofferedThenAppliedOnce(chief: GatewayRequestContext) {
  const expired = await chat(chief, "yes");
  const expiredTurn = expectDefined(h.turns.at(-1), "expired yes turn");
  expect(expired).toBe(
    `That offer is no longer active. I'll create stony-social again.\n\n${HOST_PLAN}`,
  );
  expect(expired).not.toContain("don't have a pending proposal");
  expect(expiredTurn.approvalArmed).toBe(false);
  expect(expiredTurn.input).toContain("[proposal-expired]");
  expect(expiredTurn.input).toContain(`[prior-conversation]`);
  expect(expiredTurn.input).toContain(JSON.stringify(OFFER));
  expect(h.created).toEqual([]);

  expect(await chat(chief, "yes")).toBe("Created stony-social.");
  const freshYes = expectDefined(h.turns.at(-1), "fresh yes turn");
  expect(freshYes.approvalArmed).toBe(true);
  expect(freshYes.input).toContain("[pending-proposal]");
  // The prior transcript is handed over once; it then lives in the model's session.
  expect(freshYes.input).not.toContain("[prior-conversation]");
  expect(h.created).toEqual([
    { kind: "create-agent", agentId: "stony-social", purpose: "social media" },
  ]);
}

describe("Chief pending proposal through openclaw.chat", () => {
  it("applies the exact proposal once when the owner replies yes", async () => {
    const chief = startGateway();
    expect(await chat(chief, PROPOSE)).toBe(OFFER);

    expect(await chat(chief, "yes")).toBe("Created stony-social.");
    expect(h.turns.at(-1)?.approvalArmed).toBe(true);
    expect(h.turns.at(-1)?.input).toContain("[pending-proposal]");
    // The owner's own approval stays in the Chief logbook (only delegated turns skip it).
    expect(h.transcript.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: "user", text: PROPOSE },
      { role: "assistant", text: OFFER },
      { role: "user", text: "yes" },
      { role: "assistant", text: "Created stony-social." },
    ]);
    expect(await chat(chief, "yes")).not.toContain("Created");
    expect(h.created).toEqual([
      { kind: "create-agent", agentId: "stony-social", purpose: "social media" },
    ]);
  });

  it("re-offers a proposal dropped by a Gateway restart", async () => {
    expect(await chat(startGateway(), PROPOSE)).toBe(OFFER);

    // A restart keeps only the durable transcript, not the live session map.
    await expectExpiredYesIsReofferedThenAppliedOnce(startGateway());
  });

  it("re-offers a proposal dropped by a route re-verification", async () => {
    const chief = startGateway();
    expect(await chat(chief, PROPOSE)).toBe(OFFER);

    engineMocks.sharedVerifiedInference = undefined;
    await expectExpiredYesIsReofferedThenAppliedOnce(chief);
    expect(h.verify).toHaveBeenCalledTimes(2);
  });

  it("bounds each prior turn handed to a renewed conversation", async () => {
    h.transcript.push({ role: "assistant", text: "x".repeat(5_000), at: 1 });

    await chat(startGateway(), "hello");

    const input = expectDefined(h.turns[0], "first turn").input;
    expect(input).toContain(JSON.stringify(`${"x".repeat(1_500)}…`));
    expect(input).not.toContain("x".repeat(1_501));
  });
});
