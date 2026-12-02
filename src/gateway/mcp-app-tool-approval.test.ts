import { expectDefined } from "@openclaw/normalization-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "../../test/helpers/promise.js";
import type { McpAppViewLease } from "../agents/mcp-ui-resource.js";
import { createExecApprovalRecord } from "./exec-approval-registration.js";
import { requestMcpAppToolApproval } from "./mcp-app-tool-approval.js";
import type {
  GatewayRequestContext,
  GatewayRequestHandlerOptions,
} from "./server-methods/types.js";

type PluginApprovalManager = NonNullable<GatewayRequestContext["pluginApprovalManager"]>;
const mocks = vi.hoisted(() => ({ deliver: vi.fn(), bind: vi.fn() }));
vi.mock("./server-methods/approval-request-delivery.js", () => ({
  handlePendingApprovalRequestWithDelivery: mocks.deliver,
}));
vi.mock("./server-methods/approval-shared.js", () => ({
  bindApprovalRequesterMetadata: mocks.bind,
}));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.deliver.mockResolvedValue(undefined);
});

describe("MCP App view-lifetime preauthorization", () => {
  it.each(["Atlas", undefined])(
    "describes human cloud computer control with simple choices (worker: %s)",
    async (agentName) => {
      const f = fixture(Promise.resolve("allow-always"));
      await requestMcpAppToolApproval({
        ...f.params,
        agentName,
        serverName: "box",
        toolName: "computer_act",
        input: { box: "synthetic-computer" },
        view: {} as McpAppViewLease,
        authorizeOnly: true,
      });
      const payload = f.manager.create.mock.calls[0]![0];
      expect(payload.title).toBe(
        agentName
          ? "Use the cloud computer in Atlas's session?"
          : "Use the cloud computer in this session?",
      );
      expect(payload.description).toBe(
        "You can click and type until you hand back control or close this panel. Worker actions keep their own approvals.",
      );
      expect(payload.actions).toEqual([
        { kind: "decision", decision: "allow-always", label: "Allow", command: "allow-always" },
        { kind: "decision", decision: "deny", label: "Don't allow", command: "deny" },
      ]);
      expect(JSON.parse(expectDefined(payload.detail, "approval detail"))).toEqual({
        server: "box",
        tool: "computer_act",
        arguments: { box: "synthetic-computer" },
      });
      expect(payload.agentId).toBe("main");
      expect(payload.sessionKey).toBe("agent:main:app");
      expect(payload.allowedDecisions).toEqual(["allow-always", "deny"]);
    },
  );

  it("grants only the exact requester and tool on this view, without consuming a single action", async () => {
    const f = fixture(Promise.resolve("allow-always"));
    const view = {} as McpAppViewLease;
    const request = { ...f.params, view, requesterId: "alice", authorizeOnly: true };
    await requestMcpAppToolApproval(request);
    const payload = f.manager.create.mock.calls[0]![0];
    expect(payload.allowedDecisions).toEqual(["allow-always", "deny"]);
    expect(payload.actions?.map((action) => action.decision)).toEqual(["allow-always", "deny"]);
    expect(payload.description).toContain("No action runs until you use its controls");
    expect(f.manager.consumeAllowOnce).not.toHaveBeenCalled();
    await requestMcpAppToolApproval({ ...request, authorizeOnly: false });
    expect(f.manager.create).toHaveBeenCalledTimes(1);
    await requestMcpAppToolApproval({ ...request, toolName: "other" });
    await requestMcpAppToolApproval({ ...request, requesterId: "bob" });
    await requestMcpAppToolApproval({ ...request, view: {} as McpAppViewLease });
    expect(f.manager.create).toHaveBeenCalledTimes(4);
  });

  it.each(["deny", "allow-once", undefined])(
    "does not grant view input after %s",
    async (decision) => {
      const f = fixture(Promise.resolve(decision as string));
      const view = {} as McpAppViewLease;
      await expect(
        requestMcpAppToolApproval({ ...f.params, view, authorizeOnly: true }),
      ).rejects.toThrow("denied");
      expect(view.toolApprovalGrants).toBeUndefined();
      expect(f.manager.consumeAllowOnce).not.toHaveBeenCalled();
    },
  );

  it("requires a current view and rejects revocation before adding its grant", async () => {
    const f = fixture(Promise.resolve("allow-always"));
    await expect(requestMcpAppToolApproval({ ...f.params, authorizeOnly: true })).rejects.toThrow(
      "current MCP App view",
    );
    expect(f.manager.create).not.toHaveBeenCalled();
    const view = {} as McpAppViewLease;
    mocks.deliver.mockImplementation(async () => {
      f.assertCurrent.mockImplementation(() => {
        throw new Error("revoked");
      });
    });
    await expect(
      requestMcpAppToolApproval({ ...f.params, view, authorizeOnly: true }),
    ).rejects.toThrow("revoked");
    expect(view.toolApprovalGrants).toBeUndefined();
  });
});
function fixture(decision = Promise.resolve("allow-once")) {
  const manager = {
    create: vi.fn<PluginApprovalManager["create"]>(createExecApprovalRecord),
    register: vi.fn(async () => ({ decision })),
    consumeAllowOnce: vi.fn(async () => true),
    projectDecisionIfActive: vi.fn((_id, value) => value),
  };
  const assertCurrent = vi.fn();
  const options = {
    context: { pluginApprovalManager: manager },
    client: { connId: "viewer" },
    signal: new AbortController().signal,
  } as unknown as GatewayRequestHandlerOptions;
  const params = {
    options,
    agentId: "main",
    sessionKey: "agent:main:app",
    serverName: "demo",
    toolName: "save",
    input: { value: 1 },
    assertCurrent,
  };
  return { manager, params, assertCurrent };
}
describe("MCP App one-shot approvals", () => {
  it("waits for the review decision instead of treating request registration as approval", async () => {
    const decision = createDeferred<string>();
    const delivered = createDeferred();
    mocks.deliver.mockImplementation(async () => {
      delivered.resolve();
    });
    const f = fixture(decision.promise);
    const pending = requestMcpAppToolApproval(f.params);
    await delivered.promise;
    expect(f.manager.consumeAllowOnce).not.toHaveBeenCalled();
    decision.resolve("allow-once");
    await pending;
    const record = f.manager.create.mock.results[0]!.value;
    expect(record.request).toMatchObject({
      pluginId: "bundle-mcp",
      sessionKey: "agent:main:app",
      allowedDecisions: ["allow-once", "deny"],
    });
    expect(record.request).not.toHaveProperty("mcpTool");
    expect(mocks.bind).toHaveBeenCalledWith({ record, client: f.params.options.client });
    expect(mocks.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ manager: f.manager, record, twoPhase: false }),
    );
    expect(f.manager.consumeAllowOnce).toHaveBeenCalledExactlyOnceWith(
      record.id,
      "mcp.app:" + record.request.toolCallId,
    );
  });
  it("does not consume denied approvals", async () => {
    const f = fixture(Promise.resolve("deny"));
    await expect(requestMcpAppToolApproval(f.params)).rejects.toThrow("denied");
    expect(f.manager.consumeAllowOnce).not.toHaveBeenCalled();
  });
  it("rejects requester revocation during review", async () => {
    const f = fixture();
    mocks.deliver.mockImplementation(async () => {
      f.assertCurrent.mockImplementation(() => {
        throw new Error("revoked");
      });
    });
    await expect(requestMcpAppToolApproval(f.params)).rejects.toThrow("revoked");
    expect(f.manager.consumeAllowOnce).not.toHaveBeenCalled();
  });
  it("rejects a consumed or stale approval without granting tool execution", async () => {
    const f = fixture();
    f.manager.consumeAllowOnce.mockResolvedValue(false);
    await expect(requestMcpAppToolApproval(f.params)).rejects.toThrow("no longer available");
  });
});
