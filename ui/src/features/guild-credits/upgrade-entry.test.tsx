/* @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { GuildUpgradeEntry } from "./upgrade-entry.tsx";

const PLANS = {
  available: true,
  items: [
    { key: "starter", amountUsd: "15.00", creditUsd: "15.00", workers: 5, schedules: 5 },
    {
      key: "pro",
      amountUsd: "36.00",
      creditUsd: "36.00",
      workers: 15,
      schedules: 20,
      recommended: true,
    },
    { key: "max", amountUsd: "200.00", creditUsd: "200.00", workers: 50, schedules: 100 },
  ],
};
const usage = (plan: "free" | "pro", extra: object) => ({
  usage: {
    plan,
    creditUsage: { issuedUnits: 5_000_000, availableUnits: 5_000_000 },
    topUp: { available: false },
    ...extra,
  },
});

let calls: string[];
function serve(reply: object) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      return Response.json(reply);
    }),
  );
}

afterEach(() => {
  cleanupSolid();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("hides the entry for subscribed workspaces and when plans aren't sold", async () => {
  for (const reply of [
    usage("pro", { pro: { key: "pro", name: "Pro" }, plans: PLANS }),
    usage("free", { plans: { available: false, items: [] } }),
    usage("free", { proOffer: { available: false } }),
  ]) {
    serve(reply);
    const view = mountSolid(() => <GuildUpgradeEntry />);
    await waitForFast(() => expect(calls).toContain("GET /v1/workspace/billing/usage"));
    await new Promise((done) => {
      setTimeout(done, 5);
    });
    expect(view.queryByRole("button")).toBeNull();
    cleanupSolid();
  }
});

it("shows Choose a plan with no plan while plans are sold, and opens the picker", async () => {
  for (const reply of [
    usage("free", { plans: PLANS }),
    // An older server that lists no plans, only Pro.
    usage("free", { proOffer: { available: true, amountUsd: "20.00" } }),
  ]) {
    serve(reply);
    const onChoose = vi.fn();
    const view = mountSolid(() => <GuildUpgradeEntry onChoose={onChoose} />);
    const button = await view.findByRole("button", { name: "Choose a plan" });
    button.click();
    expect(onChoose).toHaveBeenCalledTimes(1);
    // The entry opens the picker; it never starts a checkout by itself.
    expect(calls.filter((call) => call.startsWith("POST"))).toEqual([]);
    cleanupSolid();
  }
});
