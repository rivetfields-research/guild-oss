import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { executeSystemAgentOperation } from "./operations-execute.js";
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

  it("does not report success for an incomplete native cleanup result", async () => {
    mocks.deleteWorker.mockResolvedValue({
      ok: true,
      agentId: "forge",
      removedBindings: 0,
      purgeFailed: true,
    });
    const { runtime, lines } = createSystemAgentTestRuntime();
    await expect(
      executeSystemAgentOperation({ kind: "delete-agent", agentId: "forge" }, runtime, {
        approved: true,
        deps: { deleteWorker: mocks.deleteWorker },
      }),
    ).rejects.toThrow("cleanup is still pending");
    expect(mocks.appendAudit).not.toHaveBeenCalled();
    expect(lines.join("\n")).not.toContain("[openclaw] done");
  });
});
