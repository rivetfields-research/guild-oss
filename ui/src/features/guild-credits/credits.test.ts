import { describe, expect, it, vi } from "vitest";
import {
  GUILD_PLANS,
  createUpgradeIntent,
  planPoints,
  plansForSale,
  readGuildCredits,
  takeUpgradeIntent,
  tokenCount,
} from "./credits.ts";

// The three-plan usage reply (#177), as the server sends it.
const PLANS = {
  available: true,
  mode: "sandbox",
  items: [
    {
      key: "starter",
      name: "Starter",
      amountUsd: "15.00",
      creditUsd: "15.00",
      interval: "month",
      workers: 5,
      schedules: 5,
    },
    {
      key: "pro",
      name: "Pro",
      amountUsd: "36.00",
      creditUsd: "36.00",
      interval: "month",
      workers: 15,
      schedules: 20,
      recommended: true,
    },
    {
      key: "max",
      name: "Max",
      amountUsd: "200.00",
      creditUsd: "200.00",
      interval: "month",
      workers: 50,
      schedules: 100,
    },
  ],
};
const PRO_OFFER = { available: true, amountUsd: "36.00", creditUsd: "36.00", interval: "month" };

const usage = (creditUsage: object, extra: object = {}) => ({
  creditUsage,
  topUp: { available: false },
  ...extra,
});
const full = { issuedUnits: 5_000_000, availableUnits: 5_000_000 };

describe("Guild usage lines", () => {
  it("shows a fresh account's $5 of usage with no nudge", () => {
    const view = readGuildCredits(usage(full));
    expect(view).toMatchObject({
      left: "$5",
      summary: "$5 left",
      percentLeft: 100,
      low: false,
    });
    expect(view?.nudge).toBeUndefined();
    expect(view?.tokensUsed).toBeUndefined();
  });

  it("shows money left and tokens used this month, never a message count", () => {
    const view = readGuildCredits(
      usage(
        { issuedUnits: 5_000_000, availableUnits: 4_200_000 },
        {
          tokenUsage: { tokens: 1_234_567, since: "2026-11-01T00:00:00.000Z" },
          limits: {
            messagesPerDay: 50,
            messagesLeftToday: 50,
            resetsAt: "2026-11-21T00:00:00.000Z",
          },
        },
      ),
    );
    expect(view?.summary).toBe("$4.20 left · 1.2M tokens used this month");
    expect(view?.tokensUsed).toBe("1.2M");
    expect(JSON.stringify(view)).not.toMatch(/message/i);
    // An impossible token total is left out, not shown as 0.
    expect(readGuildCredits(usage(full, { tokenUsage: { tokens: -3 } }))?.summary).toBe("$5 left");
  });

  it("formats token counts short", () => {
    expect(tokenCount(0)).toBe("0");
    expect(tokenCount(950)).toBe("950");
    expect(tokenCount(1_500)).toBe("1.5K");
    expect(tokenCount(350_000)).toBe("350K");
    expect(tokenCount(999_600)).toBe("1M");
    expect(tokenCount(1_200_000)).toBe("1.2M");
    expect(tokenCount(14_200_000)).toBe("14.2M");
    expect(tokenCount(250_000_000)).toBe("250M");
  });

  it("rounds down to the cent and nudges under a dollar", () => {
    expect(
      readGuildCredits(usage({ issuedUnits: 5_000_000, availableUnits: 4_995_694 }))?.left,
    ).toBe("$4.99");
    const low = readGuildCredits(
      usage({ issuedUnits: 5_000_000, availableUnits: 800_000, warningAt80Percent: true }),
    );
    expect(low?.left).toBe("$0.80");
    expect(low?.nudge).toBe("Under $1 of usage left");
  });

  it("keeps the daily cap hidden until it is reached, then names it plainly", () => {
    const limits = (left: number) => ({
      limits: { messagesPerDay: 50, messagesLeftToday: left, resetsAt: "2026-11-21T00:00:00.000Z" },
    });
    expect(readGuildCredits(usage(full, limits(43)))?.nudge).toBeUndefined();
    expect(readGuildCredits(usage(full, limits(1)))?.nudge).toBeUndefined();
    expect(readGuildCredits(usage(full, limits(0)))?.nudge).toMatch(
      /^You've reached today's safety limit\. It resets at \d.*\.$/,
    );
    // Money speaks first: under a dollar left beats the safety limit.
    expect(
      readGuildCredits(usage({ issuedUnits: 5_000_000, availableUnits: 500_000 }, limits(0)))
        ?.nudge,
    ).toBe("Under $1 of usage left");
  });

  it("treats a missing or impossible balance as unknown, never zero", () => {
    expect(readGuildCredits(undefined)).toBeUndefined();
    expect(readGuildCredits(usage({ issuedUnits: 5_000_000 }))).toBeUndefined();
    expect(readGuildCredits(usage({ issuedUnits: 1, availableUnits: 2 }))).toBeUndefined();
    expect(readGuildCredits(usage({ issuedUnits: 5_000_000, availableUnits: -1 }))).toBeUndefined();
  });

  it("flags an empty balance", () => {
    expect(readGuildCredits(usage({ issuedUnits: 5_000_000, availableUnits: 0 }))).toMatchObject({
      empty: true,
      low: true,
      left: "$0",
      nudge: "You're out of usage.",
    });
  });

  it("offers adding usage only when the server says so, with its amounts", () => {
    expect(
      readGuildCredits(usage({ issuedUnits: 5_000_000, availableUnits: 0 }))?.topUp,
    ).toBeUndefined();
    const open = readGuildCredits({
      creditUsage: full,
      topUp: { available: true, amountUsd: "20.00", creditUsd: "20.00" },
    });
    expect(open?.topUp).toEqual({ price: "$20", credit: "$20" });
    const odd = readGuildCredits({
      creditUsage: full,
      topUp: { available: true, amountUsd: "<b>", creditUsd: "20.00" },
    });
    expect(odd?.topUp).toBeUndefined();
  });

  it("names the plan: none yet, or the plan with its usage and renewal or end date", () => {
    expect(readGuildCredits(usage(full))?.plan).toBe("No plan yet");
    expect(readGuildCredits(usage(full, { plan: "free" }))?.pro).toBe(false);
    const fresh = readGuildCredits(usage(full, { plan: "free", plans: PLANS }));
    expect(JSON.stringify([fresh?.plan, fresh?.planName, fresh?.plans])).not.toMatch(/Free|\$5\b/);
    for (const [key, name, line] of [
      ["starter", "Starter", "Starter · $15 of usage every month"],
      ["pro", "Pro", "Pro · $36 of usage every month"],
      ["max", "Max", "Max · $200 of usage every month"],
      ["pro-legacy", "Pro (legacy $20)", "Pro (legacy $20) · $20 of usage every month"],
    ]) {
      const view = readGuildCredits(
        usage(full, { plan: "pro", pro: { key, name, cancelAtPeriodEnd: false }, plans: PLANS }),
      );
      expect(view).toMatchObject({ pro: true, planKey: key, planName: name, plan: line });
      expect(plansForSale(view)).toBe(false);
    }
    // A server that names the plan in `plan` and keeps the terms in `currentPlan`.
    expect(
      readGuildCredits(usage(full, { plan: "max", currentPlan: { key: "max", name: "Max" } }))
        ?.planName,
    ).toBe("Max");
    const renewing = readGuildCredits(
      usage(full, {
        plan: "pro",
        pro: { cancelAtPeriodEnd: false, renewsAt: "2026-12-20T12:00:00.000Z" },
      }),
    );
    expect(renewing?.pro).toBe(true);
    // An older server's Pro (no key) is the $20 plan.
    expect(renewing?.plan).toMatch(/^Pro · \$20 of usage every month · renews \S+/);
    const ending = readGuildCredits(
      usage(full, {
        plan: "pro",
        pro: { cancelAtPeriodEnd: true, endsAt: "2026-12-20T12:00:00.000Z" },
      }),
    );
    expect(ending?.plan).toMatch(/^Pro · \$20 of usage every month · ends \S+/);
  });

  it("reads the three plans with their prices, usage and caps", () => {
    const view = readGuildCredits(usage(full, { plan: "free", plans: PLANS, proOffer: PRO_OFFER }));
    expect(view?.plans).toEqual({ available: true, items: GUILD_PLANS });
    expect(view?.plans?.items.map((item) => [item.key, item.price, item.recommended])).toEqual([
      ["starter", "$15", false],
      ["pro", "$36", true],
      ["max", "$200", false],
    ]);
    // With plans listed, the older single offer is ignored.
    expect(view?.proOffer).toBeUndefined();
    expect(plansForSale(view)).toBe(true);
    // An unknown or malformed item is left out, never guessed.
    const odd = readGuildCredits(
      usage(full, {
        plans: {
          available: true,
          items: [
            { key: "free", amountUsd: "0.00", creditUsd: "5.00" },
            { key: "max", amountUsd: "<b>", creditUsd: "200.00" },
          ],
        },
      }),
    );
    expect(odd?.plans?.items).toEqual([]);
    expect(plansForSale(odd)).toBe(false);
  });

  it("marks plans unavailable when the server doesn't sell them", () => {
    const view = readGuildCredits(usage(full, { plans: { available: false, items: [] } }));
    expect(view?.plans).toEqual({ available: false, items: [] });
    expect(plansForSale(view)).toBe(false);
  });

  it("falls back to an older server's Pro offer when it lists no plans", () => {
    const offered = usage(full, {
      plan: "free",
      proOffer: { available: true, amountUsd: "20.00", creditUsd: "20.00", interval: "month" },
    });
    expect(readGuildCredits(offered)?.plans).toBeUndefined();
    expect(readGuildCredits(offered)?.proOffer).toEqual({ price: "$20", credit: "$20" });
    expect(plansForSale(readGuildCredits(offered))).toBe(true);
    expect(readGuildCredits({ ...offered, plan: "pro" })?.proOffer).toBeUndefined();
    // The server's switch is off by default: no offer, no button.
    expect(
      readGuildCredits(usage(full, { proOffer: { available: false } }))?.proOffer,
    ).toBeUndefined();
    expect(readGuildCredits(usage(full))?.proOffer).toBeUndefined();
    expect(plansForSale(readGuildCredits(usage(full)))).toBe(false);
  });

  it("lists each plan's usage, caps and top-ups without message counts, rollover or Free", () => {
    expect(GUILD_PLANS.map(planPoints)).toEqual([
      ["$15 of AI usage each month", "Up to 5 workers and 5 schedules", "Top up any time"],
      ["$36 of AI usage each month", "Up to 15 workers and 20 schedules", "Top up any time"],
      ["$200 of AI usage each month", "Up to 50 workers and 100 schedules", "Top up any time"],
    ]);
    expect(JSON.stringify(GUILD_PLANS.map(planPoints))).not.toMatch(
      /message|rollover|roll over|Free|\$5\b/i,
    );
  });
});

describe("Upgrade intent (#upgrade=<plan>)", () => {
  const address = (hash: string) => {
    const location = { hash, pathname: "/app/chat/main", search: "?x=1" };
    const replaced: string[] = [];
    const history = {
      state: null,
      replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
        replaced.push(String(url));
        location.hash = String(url).includes("#") ? "#" + String(url).split("#")[1] : "";
      },
    };
    return { scope: { location, history }, replaced };
  };
  const noPlan = readGuildCredits(usage(full, { plan: "free", plans: PLANS, proOffer: PRO_OFFER }));
  const subscribed = readGuildCredits(
    usage(full, { plan: "pro", pro: { key: "starter", name: "Starter" }, plans: PLANS }),
  );
  const notSold = readGuildCredits(usage(full, { plans: { available: false, items: [] } }));
  const oldServer = readGuildCredits(
    usage(full, { proOffer: { available: true, amountUsd: "20.00" } }),
  );

  it("strips the intent at once, keeping the rest of the address", () => {
    const { scope, replaced } = address("#upgrade=pro&tab=usage");
    expect(takeUpgradeIntent(scope)).toBe("pro");
    expect(replaced).toEqual(["/app/chat/main?x=1#tab=usage"]);
    expect(takeUpgradeIntent(scope)).toBeUndefined();
    for (const plan of ["starter", "max", "plans"]) {
      const plain = address(`#upgrade=${plan}`);
      expect(takeUpgradeIntent(plain.scope)).toBe(plan);
      expect(plain.replaced).toEqual(["/app/chat/main?x=1"]);
    }
  });

  it("leaves an address without a known intent alone", () => {
    for (const hash of ["#upgrade=team", "#upgrade=free", ""]) {
      const { scope, replaced } = address(hash);
      expect(takeUpgradeIntent(scope)).toBeUndefined();
      expect(replaced).toEqual([]);
    }
  });

  it("starts that plan's checkout once for a workspace with no plan when plans are sold", () => {
    for (const plan of ["starter", "pro", "max"]) {
      const { scope, replaced } = address(`#upgrade=${plan}`);
      const start = vi.fn(async (_plan: string | undefined) => true);
      const settle = createUpgradeIntent(scope, start);
      // Before the first usage reply: stripped, not started.
      expect(settle(undefined)).toBe(false);
      expect(replaced).toHaveLength(1);
      expect(start).not.toHaveBeenCalled();
      expect(settle(noPlan)).toBe(true);
      // Later refreshes never start it again.
      expect(settle(noPlan)).toBe(false);
      expect(start.mock.calls).toEqual([[plan]]);
    }
  });

  it("opens the picker for #upgrade=plans", () => {
    const { scope } = address("#upgrade=plans");
    const start = vi.fn(async () => true);
    const pick = vi.fn();
    expect(createUpgradeIntent(scope, start, pick)(noPlan)).toBe(false);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it("drops the intent for a subscribed workspace or when plans aren't sold", () => {
    for (const view of [subscribed, notSold]) {
      const { scope } = address("#upgrade=max");
      const start = vi.fn(async () => true);
      const pick = vi.fn();
      const settle = createUpgradeIntent(scope, start, pick);
      expect(settle(view)).toBe(false);
      expect(settle(noPlan)).toBe(false);
      expect(start).not.toHaveBeenCalled();
      expect(pick).not.toHaveBeenCalled();
    }
  });

  it("on an older server, #upgrade=pro starts today's Pro checkout with no plan key", () => {
    const { scope } = address("#upgrade=pro");
    const start = vi.fn(async (_plan: string | undefined) => true);
    expect(createUpgradeIntent(scope, start)(oldServer)).toBe(true);
    expect(start.mock.calls).toEqual([[undefined]]);
    // Starter or Max there shows what it sells instead of the wrong plan.
    const other = address("#upgrade=max");
    const pick = vi.fn();
    const startOther = vi.fn(async () => true);
    expect(createUpgradeIntent(other.scope, startOther, pick)(oldServer)).toBe(false);
    expect(startOther).not.toHaveBeenCalled();
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("does nothing without the intent", () => {
    const { scope } = address("");
    const start = vi.fn(async () => true);
    expect(createUpgradeIntent(scope, start)(noPlan)).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });
});
