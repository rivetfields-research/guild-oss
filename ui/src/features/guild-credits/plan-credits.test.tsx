/* @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { GuildPlanCredits } from "./plan-credits.tsx";

const CHECKOUT = "https://checkout.stripe.com/c/pay/cs_test_fixture";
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
const usage = (extra: object) => ({
  usage: {
    plan: "free",
    creditUsage: { issuedUnits: 0, availableUnits: 0 },
    topUp: { available: true, amountUsd: "20.00", creditUsd: "20.00" },
    ...extra,
  },
});

let calls: { call: string; body?: string }[];
function serve(reply: object) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push({ call: `${init?.method ?? "GET"} ${path}`, body: init?.body as string });
      const body = path.endsWith("/subscribe")
        ? { subscription: { checkoutUrl: CHECKOUT } }
        : reply;
      return Response.json(body);
    }),
  );
}
const subscribeBodies = () =>
  calls
    .filter((entry) => entry.call === "POST /v1/workspace/billing/subscribe")
    .map((entry) => JSON.parse(entry.body!) as Record<string, unknown>);
const mount = () => mountSolid(() => <GuildPlanCredits />);
const cards = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>(".guild-plan__card")];

afterEach(() => {
  cleanupSolid();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows three plans with their prices, Pro recommended, and no Free plan", async () => {
  serve(usage({ plans: PLANS, proOffer: { available: true, amountUsd: "36.00" } }));
  const view = mount();
  await view.findByRole("button", { name: "Get Pro" });
  expect(view.getByText("No plan yet")).toBeTruthy();
  expect(
    cards(view.container).map((card) => [
      card.dataset.plan,
      card.querySelector(".guild-plan__card-price")?.textContent,
      card.classList.contains("guild-plan__card--recommended"),
    ]),
  ).toEqual([
    ["starter", "$15 / month", false],
    ["pro", "$36 / month", true],
    ["max", "$200 / month", false],
  ]);
  expect(view.getByText("Up to 50 workers and 100 schedules")).toBeTruthy();
  expect(view.getAllByText("Top up any time")).toHaveLength(3);
  expect(view.container.textContent).not.toMatch(/\bFree\b|\$5\b/);
});

it("each plan's button starts checkout for that plan", async () => {
  serve(usage({ plans: PLANS }));
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const view = mount();
  for (const name of ["Starter", "Pro", "Max"]) {
    (await view.findByRole("button", { name: `Get ${name}` })).click();
  }
  await waitForFast(() => expect(subscribeBodies()).toHaveLength(3));
  expect(subscribeBodies().map((body) => body.plan)).toEqual(["starter", "pro", "max"]);
  await waitForFast(() => expect(open).toHaveBeenCalledWith(CHECKOUT, "_blank", "noopener"));
});

it("shows the plans disabled as Coming soon when the server doesn't sell them", async () => {
  serve(usage({ plans: { available: false, items: [] } }));
  const view = mount();
  const buttons = (await view.findAllByRole("button", {
    name: "Coming soon",
  })) as HTMLButtonElement[];
  expect(buttons).toHaveLength(3);
  expect(buttons.every((button) => button.disabled)).toBe(true);
});

it("names a subscribed workspace's plan and marks it current", async () => {
  serve(
    usage({
      plan: "pro",
      pro: { key: "max", name: "Max", cancelAtPeriodEnd: false },
      plans: PLANS,
    }),
  );
  const view = mount();
  await view.findByText("Max · $200 of usage every month");
  expect(view.getByRole("button", { name: "Manage plan" })).toBeTruthy();
  // Plans stay folded away until asked for; switching goes through the portal.
  expect(cards(view.container)).toHaveLength(0);
  view.getByRole("button", { name: "Change plan" }).click();
  await waitForFast(() => expect(cards(view.container)).toHaveLength(3));
  expect((view.getByRole("button", { name: "Current plan" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

it("an older server with no plans list falls back to its single Pro offer", async () => {
  serve(usage({ proOffer: { available: true, amountUsd: "20.00", creditUsd: "20.00" } }));
  const view = mount();
  (await view.findByRole("button", { name: "Get Pro" })).click();
  expect(cards(view.container).map((card) => card.dataset.plan)).toEqual(["pro"]);
  await waitForFast(() => expect(subscribeBodies()).toHaveLength(1));
  // Today's request: no plan key, which that server reads as Pro.
  expect(subscribeBodies()[0]).not.toHaveProperty("plan");
});
