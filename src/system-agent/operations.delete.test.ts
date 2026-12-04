import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { executeSystemAgentOperation } from "./operations-execute.js";
import { SystemAgentApprovedChangeNotAppliedError } from "./operations-execution-helpers.js";
import type { SystemAgentCommandDeps } from "./operations-parse.js";
import { createSystemAgentTestRuntime } from "./system-agent.runtime.test-support.js";

const mocks = vi.hoisted(() => ({
  config: {} as OpenClawConfig,
  deleteWorker: vi.fn<NonNullable<SystemAgentCommandDeps["deleteWorker"]>>(),
  appendAudit: vi.fn(async () => {}),
}));

vi.mock("../config/config.js", () => ({
  getRuntimeConfig: () => mocks.config,
  readConfigFileSnapshot: async () => ({
    path: "/tmp/chief-delete-test-openclaw.json",
    raw: JSON.stringify(mocks.config),
    exists: true,
    valid: true,
    sourceConfig: mocks.config,
  }),
}));
vi.mock("./audit.js", () => ({
  SYSTEM_AGENT_AUDIT_STORE_LABEL: "test audit",
  appendSystemAgentAuditEntry: mocks.appendAudit,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.config = {
    agents: {
      ownership: "explicit",
      defaults: { systemAgent: { agentId: "main" } },
      entries: { main: {}, forge: {}, bloom: {} },
    },
  };
  mocks.deleteWorker.mockImplementation(async (options) => {
    options.beforePersistentApply?.();
    return { ok: true, agentId: "forge", removedBindings: 0, removed: [], failed: [] };
  });
});

describe("Chief worker removal", () => {
  it("only proposes removal before approval and discloses its effects", async () => {
    const { runtime, lines } = createSystemAgentTestRuntime();
    expect(
      await executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
        deps: { deleteWorker: mocks.deleteWorker },
      }),
    ).toMatchObject({ applied: false });
    expect(lines.join("\n")).toContain("workspace files");
    expect(lines.join("\n")).toContain("scheduled jobs");
    expect(lines.join("\n")).toContain("approvals");
    expect(lines.join("\n")).toContain("stored sessions");
    expect(lines.join("\n")).toContain("Say yes to apply");
    expect(mocks.deleteWorker).not.toHaveBeenCalled();
    expect(mocks.appendAudit).not.toHaveBeenCalled();
  });

  it.each(["", "✨", "forge/../main", "openclaw", "crestodian", "main"])(
    "refuses an invalid or protected target %s without a write",
    async (agentId) => {
      const { runtime, lines } = createSystemAgentTestRuntime();
      await expect(
        executeSystemAgentOperation({ kind: "delete-agent", agentId }, runtime, {
          approved: true,
          deps: { deleteWorker: mocks.deleteWorker },
        }),
      ).rejects.toThrow();
      expect(mocks.deleteWorker).not.toHaveBeenCalled();
      expect(mocks.appendAudit).not.toHaveBeenCalled();
      expect(lines.join("\n")).not.toContain("[openclaw] done");
    },
  );

  it("removes only the approved target through the current host capability", async () => {
    const { runtime, lines } = createSystemAgentTestRuntime();
    const assertCurrent = vi.fn();
    expect(
      await executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
        approved: true,
        beforePersistentApply: assertCurrent,
        deps: { deleteWorker: mocks.deleteWorker },
      }),
    ).toEqual({ applied: true });
    expect(mocks.deleteWorker).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        agentId: "forge",
        beforePersistentApply: expect.any(Function),
      }),
    );
    expect(assertCurrent).toHaveBeenCalled();
    expect(mocks.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "agents.delete",
        details: expect.objectContaining({ agentId: "forge", deleteFiles: false }),
      }),
    );
    expect(lines.join("\n")).toContain("Removed worker forge");
    expect(lines.join("\n")).toContain("workspace files were kept");
  });

  it("refuses the effect if the target becomes the default before host admission", async () => {
    mocks.deleteWorker.mockImplementation(async (options) => {
      mocks.config.agents!.defaults!.systemAgent = { agentId: "forge" };
      options.beforePersistentApply?.();
      throw new Error("unexpected dispatch");
    });
    const { runtime, lines } = createSystemAgentTestRuntime();
    await expect(
      executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
        approved: true,
        deps: { deleteWorker: mocks.deleteWorker },
      }),
    ).rejects.toThrow(/default|system/i);
    expect(mocks.appendAudit).not.toHaveBeenCalled();
    expect(lines.join("\n")).not.toContain("Removed worker");
  });

  it.each(["Agent not found", "Deletion cleanup is still pending"])(
    "reports native deletion failure without claiming success: %s",
    async (message) => {
      mocks.deleteWorker.mockRejectedValue(new Error(message));
      const { runtime, lines } = createSystemAgentTestRuntime();
      await expect(
        executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
          approved: true,
          deps: { deleteWorker: mocks.deleteWorker },
        }),
      ).rejects.toThrow(message);
      expect(mocks.appendAudit).not.toHaveBeenCalled();
      expect(lines.join("\n")).not.toContain("Removed worker");
      expect(lines.join("\n")).not.toContain("[openclaw] done");
    },
  );

  it("fails closed when no current Gateway removal capability is available", async () => {
    mocks.config.gateway = { mode: "remote", remote: { url: "wss://other.example" } };
    const { runtime, lines } = createSystemAgentTestRuntime();
    await expect(
      executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
        approved: true,
      }),
    ).rejects.toThrow("Worker removal is unavailable here");
    expect(mocks.deleteWorker).not.toHaveBeenCalled();
    expect(mocks.appendAudit).not.toHaveBeenCalled();
    expect(lines.join("\n")).not.toContain("Removed worker");
  });

  // Issue #69: the worker left the roster, so the Chief must not hear "did not go through".
  it("reports a removed worker whose session cleanup is still pending as removed", async () => {
    mocks.deleteWorker.mockImplementation(async () => {
      delete (mocks.config.agents!.entries as Record<string, unknown>).forge;
      return { ok: true, agentId: "forge", removedBindings: 0, purgeFailed: true };
    });
    const { runtime, lines } = createSystemAgentTestRuntime();
    expect(
      await executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
        approved: true,
        chatReply: true,
        deps: { deleteWorker: mocks.deleteWorker },
      }),
    ).toEqual({ applied: true });
    const text = lines.join("\n");
    expect(text).toContain("Removed worker forge; workspace files were kept.");
    expect(text).toContain("finishes it automatically the next time it starts");
    expect(text).not.toContain("did not go through");
    expect(mocks.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "agents.delete",
        details: expect.objectContaining({ agentId: "forge", cleanupPending: true }),
      }),
    );
  });

  it("reports a worker that left the saved roster as removed even when the host errs after", async () => {
    mocks.deleteWorker.mockImplementation(async () => {
      delete (mocks.config.agents!.entries as Record<string, unknown>).forge;
      throw new Error("Worker configuration application was not confirmed.");
    });
    const { runtime, lines } = createSystemAgentTestRuntime();
    expect(
      await executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
        approved: true,
        chatReply: true,
        deps: { deleteWorker: mocks.deleteWorker },
      }),
    ).toEqual({ applied: true });
    const text = lines.join("\n");
    expect(text).toContain("Removed worker forge from the roster");
    expect(text).toContain("Worker configuration application was not confirmed.");
    expect(mocks.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ agentId: "forge", cleanupPending: true }),
      }),
    );
  });

  it.each([
    "Gateway caller authority is no longer active.",
    "Worker removal requires current Gateway admin authority.",
  ])(
    "asks for a fresh approval when the approval's access lapsed before removal: %s",
    async (message) => {
      mocks.deleteWorker.mockRejectedValue(new Error(message));
      const { runtime } = createSystemAgentTestRuntime();
      const outcome = executeSystemAgentOperation(
        { kind: "delete-agent", agentId: "forge" },
        runtime,
        { approved: true, deps: { deleteWorker: mocks.deleteWorker } },
      );
      await expect(outcome).rejects.toBeInstanceOf(SystemAgentApprovedChangeNotAppliedError);
      await expect(outcome).rejects.toThrow(
        /Worker forge was not removed and is still on the roster\..*Nothing changed\. Propose the same removal again in this chat/,
      );
      expect(mocks.appendAudit).not.toHaveBeenCalled();
    },
  );

  it("keeps the host error when the roster cannot be read after a failed removal", async () => {
    mocks.deleteWorker.mockImplementation(async () => {
      mocks.config = undefined as unknown as OpenClawConfig;
      throw new Error("Gateway caller authority is no longer active.");
    });
    const { runtime } = createSystemAgentTestRuntime();
    const outcome = executeSystemAgentOperation(
      { kind: "delete-agent", agentId: "forge" },
      runtime,
      { approved: true, deps: { deleteWorker: mocks.deleteWorker } },
    );
    await expect(outcome).rejects.toThrow("Gateway caller authority is no longer active.");
    await expect(outcome).rejects.not.toBeInstanceOf(SystemAgentApprovedChangeNotAppliedError);
  });
});
