/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../api/gateway.ts";
import { createAgentCapability } from "../lib/agents/index.ts";
import { createTestGatewayClient } from "../test-helpers/gateway-client.ts";
import { createProfileAppearanceGateway } from "./app-shell-gateway.test-support.ts";

describe("created worker roster visibility", () => {
  afterEach(() => vi.useRealTimers());

  it("refreshes archive status without redirecting an open worker conversation", async () => {
    vi.useFakeTimers();
    let archivedAt: number | undefined;
    const request = vi.fn(async () => ({
      defaultId: "main",
      mainKey: "main",
      scope: "per-sender",
      agents: [
        { id: "main" },
        { id: "researcher", ...(archivedAt !== undefined ? { archivedAt } : {}) },
      ],
    }));
    const client = createTestGatewayClient(request);
    const agents = createAgentCapability({
      snapshot: { client, phase: "connected" },
      subscribe: () => () => {},
    });
    const { context, owner } = createProfileAppearanceGateway(null);
    const set = vi.fn();
    Object.assign(context, {
      agents,
      agentSelection: { state: { selectedId: "researcher" }, set },
      agentIdentity: { invalidate: vi.fn(), ensure: vi.fn() },
    });
    try {
      await agents.ensureList();
      archivedAt = 1;
      owner.handleGatewayEvent({ type: "event", event: "agents.changed", payload: {} });
      await vi.advanceTimersByTimeAsync(100);
      expect(
        agents.state.agentsList?.agents.find((agent) => agent.id === "researcher")?.archivedAt,
      ).toBe(1);
      expect(set).not.toHaveBeenCalled();
    } finally {
      owner.dispose();
      agents.dispose();
    }
  });

  it("publishes an authoritatively created worker after config invalidation without changing selection", async () => {
    vi.useFakeTimers();
    let ids = ["main"];
    const request = vi.fn(async () => ({
      defaultId: "main",
      mainKey: "main",
      scope: "global",
      agents: ids.map((id) => ({ id })),
    }));
    const client = { request } as unknown as GatewayBrowserClient;
    const agents = createAgentCapability({
      snapshot: { client, phase: "connected" },
      subscribe: () => () => {},
    });
    const { context, owner } = createProfileAppearanceGateway(null);
    const set = vi.fn();
    Object.assign(context, {
      agents,
      agentSelection: { state: { selectedId: "main" }, set },
      agentIdentity: { invalidate: vi.fn(), ensure: vi.fn() },
      runtimeConfig: { state: { configFormDirty: true } },
    });
    try {
      await agents.ensureList();
      expect(agents.state.agentsList?.agents.map((agent) => agent.id)).toEqual(["main"]);
      ids = ["main", "researcher"];
      owner.handleGatewayEvent({ type: "event", event: "config.changed", payload: {} });
      await vi.advanceTimersByTimeAsync(100);
      expect(agents.state.agentsList?.agents.map((agent) => agent.id)).toEqual(ids);
      expect(request).toHaveBeenLastCalledWith("agents.list", {
        includeSessionPlacement: true,
        archived: "all",
      });
      expect(set).not.toHaveBeenCalled();
    } finally {
      owner.dispose();
      agents.dispose();
    }
  });
});
