import { describe, expect, it, vi } from "vitest";
import { resolveThemeBranding } from "../../../packages/gateway-protocol/src/theme.ts";
import { setCurrentThemeBranding } from "../app/theme-branding.ts";
import { createTestGatewayClient } from "../test-helpers/gateway-client.ts";
import {
  filterCommandPaletteItems,
  getStaticCommandPaletteCatalogItems,
  loadCommandPaletteCatalogItems,
} from "./command-palette-catalog-search.ts";

describe("command palette catalog search", () => {
  it("leaves out Automations when the runtime can't serve it", () => {
    const search = (query: string, hiddenRouteIds?: Array<"cron" | "memory">) => [
      ...filterCommandPaletteItems({
        query,
        includeSlashCommands: false,
        sessionItems: [],
        catalogItems: [],
        desktopAvailable: false,
        custodianAvailable: false,
        hiddenRouteIds,
      }).map((item) => item.action),
      ...getStaticCommandPaletteCatalogItems(true, null, hiddenRouteIds).map((item) => item.action),
    ];
    expect(search("automations")).toContain("nav:cron");
    expect(search("automations", ["cron", "memory"])).not.toContain("nav:cron");
  });

  it("opens meeting transcripts from search without querying agent chat history", () => {
    const items = filterCommandPaletteItems({
      query: "meeting",
      includeSlashCommands: false,
      sessionItems: [],
      catalogItems: [],
      desktopAvailable: false,
      custodianAvailable: false,
    });
    expect(items).toContainEqual(
      expect.objectContaining({ label: "Meetings", action: "nav:meetings" }),
    );
  });
  it("exposes app cards and permission-filtered settings sections without RPCs", () => {
    const regular = getStaticCommandPaletteCatalogItems(false);
    const admin = getStaticCommandPaletteCatalogItems(true);

    expect(regular).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: "settings", action: "nav:profile" }),
      ]),
    );
    // Guild hides OpenClaw's companion apps; a theme that shows the community lists them.
    expect(regular.some((item) => item.category === "apps")).toBe(false);
    setCurrentThemeBranding(resolveThemeBranding({ communityLinks: true }));
    try {
      expect(getStaticCommandPaletteCatalogItems(false)).toEqual(
        expect.arrayContaining([expect.objectContaining({ category: "apps", label: "iPhone" })]),
      );
    } finally {
      setCurrentThemeBranding(resolveThemeBranding(undefined));
    }
    expect(regular.some((item) => item.action === "nav:security")).toBe(false);
    expect(admin.some((item) => item.action === "nav:security")).toBe(true);
    expect(regular.some((item) => item.label === "Meeting capture")).toBe(false);
    expect(admin).toContainEqual(
      expect.objectContaining({
        label: "Meeting capture",
        action: "nav:communications",
        search: "?section=transcripts",
      }),
    );
  });

  it("loads bounded name and description catalogs in parallel", async () => {
    const request = vi.fn(async (method: string) => {
      switch (method) {
        case "cron.list":
          return {
            jobs: [
              {
                id: "nightly",
                name: "Nightly invoices",
              },
            ],
          };
        case "skills.status":
          return {
            skills: [
              {
                skillKey: "forecast-brief",
                name: "Forecast brief",
                description: "Summarizes the weather",
                source: "workspace",
              },
            ],
          };
        case "plugins.list":
          return {
            plugins: [
              {
                id: "weather-helper",
                name: "Weather helper",
                description: "Adds forecast tools",
                packageName: "@openclaw/weather-helper",
              },
            ],
          };
        default:
          throw new Error(`Unexpected method: ${method}`);
      }
    });

    const items = await loadCommandPaletteCatalogItems({
      client: createTestGatewayClient(request),
      agentId: "main",
      agents: async () => ({
        defaultId: "main",
        mainKey: "main",
        scope: "global",
        agents: [{ id: "main", name: "Main assistant", workspace: "/workspace" }],
      }),
      methodAvailable: () => true,
    });

    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: "agents", label: "Main assistant" }),
        expect.objectContaining({ category: "automations", label: "Nightly invoices" }),
        expect.objectContaining({ category: "skills", label: "Forecast brief" }),
        expect.objectContaining({ category: "plugins", label: "Weather helper", icon: "plug" }),
      ]),
    );
    expect(request).toHaveBeenCalledWith(
      "cron.list",
      expect.objectContaining({ includeDisabled: true, limit: 200, offset: 0, compact: true }),
    );
    expect(request).toHaveBeenCalledWith("skills.status", { agentId: "main" });
    expect(request).toHaveBeenCalledWith("plugins.list", {});
    expect(request).not.toHaveBeenCalledWith("models.list", expect.anything());
  });
});
