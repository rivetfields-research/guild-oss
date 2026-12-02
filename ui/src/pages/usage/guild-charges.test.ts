import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyCostUsageTotals } from "../../../../src/infra/session-cost-usage-totals.js";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { flush, waitForSolid } from "../../test-helpers/solid-settle.ts";
import { chargeWindow, chargedDollars, resetGuildChargesForTest } from "./guild-charges.ts";
import { createUsageProps, projectUsageData, usageSession } from "./view.test-support.ts";
import { renderUsage } from "./view.tsx";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function mountToday() {
  const base = createUsageProps();
  // 338.9K tokens of Guild's metered models: the engine has no price for them, so $0.
  const session = usageSession("chief", "main", "guild-metered-provider", {
    ...createEmptyCostUsageTotals(),
    totalTokens: 338_900,
    totalCost: 0,
  });
  const container = document.createElement("div");
  mountSolid(
    () =>
      renderUsage({
        ...base,
        data: { ...base.data, ...projectUsageData([session]) },
        filters: { ...base.filters, startDate: "2026-11-22", endDate: "2026-11-22" },
      }),
    { container },
  );
  flush();
  return container;
}

const badges = (container: ParentNode) =>
  [...container.querySelectorAll(".usage-metric-badge")].map((node) =>
    node.textContent?.replace(/\s+/g, " ").trim(),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  resetGuildChargesForTest();
});

describe("Guild Cloud usage cost", () => {
  it("turns the selected days into a window in the chosen time zone", () => {
    expect(chargeWindow("2026-11-22", "2026-11-22", "utc")).toEqual({
      from: "2026-11-22T00:00:00.000Z",
      to: "2026-11-23T00:00:00.000Z",
    });
    expect(chargeWindow("2026-11-01", "2026-11-30", "local")).toEqual({
      from: new Date(2026, 10, 1).toISOString(),
      to: new Date(2026, 11, 1).toISOString(),
    });
    expect(chargeWindow("2026-11-23", "2026-11-22", "utc")).toBeUndefined();
    expect(chargeWindow("bad", "2026-11-22", "utc")).toBeUndefined();
    expect(chargedDollars(740_000)).toBe("$0.74");
    expect(chargedDollars(9_999)).toBe("$0.00");
  });

  it("shows what the ledger charged today instead of the engine's $0.00", async () => {
    const fetch = vi.fn(async (_url: string) =>
      json(200, {
        charges: {
          currency: "usd",
          creditUnitUsdMicros: 1,
          from: "2026-11-22T05:00:00.000Z",
          to: "2026-11-23T05:00:00.000Z",
          chargedUnits: 740_000,
        },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const container = mountToday();
    await waitForSolid(() => expect(badges(container)).toContain("$0.74 Charged"));
    expect(badges(container)).toEqual(["338.9K Tokens", "$0.74 Charged", "1 session"]);
    expect(container.textContent).not.toContain("$0.00");
    const asked = new URL(fetch.mock.calls[0]![0], "https://guild.example.test");
    expect(asked.pathname).toBe("/v1/workspace/billing/charges");
    expect(Object.fromEntries(asked.searchParams)).toEqual(
      chargeWindow("2026-11-22", "2026-11-22", "local"),
    );
  });

  it("shows historical Mac charges in the hosted ledger", async () => {
    vi.stubGlobal("fetch", async () =>
      json(200, { charges: { chargedUnits: 800_000, macChargedUnits: 320_000 } }),
    );
    const container = mountToday();
    await waitForSolid(() => expect(badges(container)).toContain("$0.32 Mac"));
    expect(badges(container)).toContain("$0.80 Charged");
  });

  it("never falls back to the engine's cost when the ledger read fails on Guild Cloud", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(503, { error: "billing_unavailable" })),
    );
    const container = mountToday();
    await waitForSolid(() => expect(badges(container)).toContain("— Charged"));
    expect(container.textContent).not.toContain("$0.00");
  });

  it("uses the engine's cost in the Mac workspace without a billing request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("guildApp", {});
    vi.stubGlobal("fetch", fetch);
    const container = mountToday();
    await waitForSolid(() =>
      expect(badges(container)).toEqual(["338.9K Tokens", "$0.00 Cost", "1 session"]),
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
