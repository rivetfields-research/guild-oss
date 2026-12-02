import { describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../../api/gateway.ts";
import type { ApplicationContext } from "../../app/context.ts";
import { guildPresentation } from "../../app/guild-presentation.ts";
import {
  CatalogTargetDiscovery,
  resolveCreateTarget,
  routeKey,
  routeKeyFromSearch,
} from "./catalog-target.ts";

describe("new-session catalog target", () => {
  it("isolates model-specific drafts while retaining ordinary draft storage keys", () => {
    const plain = {
      agentId: "main",
      requestedAgentId: "main",
      catalogId: "",
      catalogLabel: "",
      startTerminal: false,
    };
    const first = { ...plain, requestedModel: "example/first" };
    const second = { ...plain, requestedModel: "example/second" };
    expect(routeKey(plain)).toBe('["main","",""]');
    expect(routeKey(first)).not.toBe(routeKey(plain));
    expect(routeKey(first)).not.toBe(routeKey(second));
    expect(routeKeyFromSearch("?agent=main&model=example%2Ffirst")).toBe(routeKey(first));
  });

  it("fails closed when the requested creation capability is unavailable", async () => {
    const request = vi.fn(async () => ({
      catalogs: [
        {
          id: "claude",
          label: "Claude Code",
          capabilities: { continueSession: true, archive: false },
          hosts: [],
        },
      ],
    }));

    await expect(
      resolveCreateTarget({ request } as unknown as GatewayBrowserClient, "claude", "research"),
    ).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith("sessions.catalog.list", {
      agentId: "research",
      catalogId: "claude",
      limitPerHost: 1,
    });
  });

  it("resolves native terminal hosts without model-chat eligibility", async () => {
    const request = vi.fn(async () => ({
      catalogs: [
        {
          id: "claude",
          label: "Claude Code",
          capabilities: {
            continueSession: true,
            archive: false,
            startTerminal: true,
          },
          hosts: [
            {
              hostId: "node:dev",
              label: "Dev",
              kind: "node",
              connected: false,
              canStartTerminal: true,
              sessions: [],
            },
          ],
        },
      ],
    }));

    await expect(
      resolveCreateTarget({ request } as unknown as GatewayBrowserClient, "claude", "research"),
    ).resolves.toEqual({
      catalogLabel: "Claude Code",
      startTerminal: true,
      terminalHosts: [{ hostId: "node:dev", label: "Dev" }],
    });
  });

  describe("CLI agents in the model picker", () => {
    const catalogs = (hosts: unknown[]) => ({
      catalogs: [
        {
          id: "claude",
          label: "Claude Code",
          capabilities: { continueSession: true, archive: false, startTerminal: true },
          hosts,
        },
      ],
    });
    const context = (request: ReturnType<typeof vi.fn>) =>
      ({
        gateway: {
          snapshot: {
            phase: "connected",
            client: { request },
            hello: { features: { methods: ["sessions.catalog.list"] } },
          },
        },
      }) as unknown as ApplicationContext;

    async function discover(requireUsableHost: boolean, hosts: unknown[]) {
      const request = vi.fn(async () => catalogs(hosts));
      const discovery = new CatalogTargetDiscovery(() => {}, requireUsableHost);
      discovery.load(context(request), "main", true);
      const loading = discovery.groups();
      await Promise.resolve();
      await Promise.resolve();
      return { request, loading, groups: discovery.groups() };
    }

    it("Guild builds hide the section, loading included, while no host can start a CLI", async () => {
      const { request, loading, groups } = await discover(true, [
        {
          hostId: "node:dev",
          label: "Dev",
          kind: "node",
          connected: false,
          canStartTerminal: true,
          sessions: [],
        },
      ]);
      expect(request).toHaveBeenCalledWith("sessions.catalog.list", {
        agentId: "main",
        limitPerHost: 1,
      });
      expect(loading).toBeUndefined();
      expect(groups).toBeUndefined();
    });

    it("Guild builds list the CLI once a connected host can start it", async () => {
      const { groups } = await discover(true, [
        {
          hostId: "gateway",
          label: "MacBook Pro",
          kind: "gateway",
          connected: true,
          canStartTerminal: true,
          sessions: [],
        },
      ]);
      expect(groups?.[0]?.options).toEqual([{ value: "claude", label: "Claude Code" }]);
    });

    it("other builds keep listing catalog capabilities", async () => {
      const { request, groups } = await discover(false, []);
      expect(request).toHaveBeenCalledWith("sessions.catalog.list", {
        agentId: "main",
        metadataOnly: true,
      });
      expect(groups?.[0]?.options).toEqual([{ value: "claude", label: "Claude Code" }]);
    });

    it("defaults to the Guild behavior", () => {
      expect(guildPresentation.hideNativeCliAgents()).toBe(true);
    });
  });
});
