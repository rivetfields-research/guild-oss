/* @vitest-environment jsdom */
// Its own file: the intent is read once per page load, i.e. once per module instance.
import { afterEach, expect, it, vi } from "vitest";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { useGuildCredits } from "./credits.ts";
import { GuildUpgradeEntry } from "./upgrade-entry.tsx";

const CHECKOUT = "https://checkout.stripe.com/c/pay/cs_test_fixture";
const usage = {
  usage: {
    plan: "free",
    creditUsage: { issuedUnits: 0, availableUnits: 0 },
    topUp: { available: false },
    plans: {
      available: true,
      items: [
        { key: "starter", amountUsd: "15.00", creditUsd: "15.00" },
        { key: "pro", amountUsd: "36.00", creditUsd: "36.00", recommended: true },
        { key: "max", amountUsd: "200.00", creditUsd: "200.00" },
      ],
    },
    proOffer: { available: true, amountUsd: "36.00", creditUsd: "36.00" },
  },
};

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
const subscribes = () =>
  calls.filter((entry) => entry.call === "POST /v1/workspace/billing/subscribe");

afterEach(() => {
  cleanupSolid();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("starts Max checkout once from #upgrade=max, in this tab, and strips the intent", async () => {
  history.replaceState(null, "", "/app/chat/main?x=1#upgrade=max");
  serve(usage);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  mountSolid(() => <GuildUpgradeEntry />);
  expect(location.pathname + location.search + location.hash).toBe("/app/chat/main?x=1");
  await waitForFast(() => expect(subscribes()).toHaveLength(1));
  expect(JSON.parse(subscribes()[0].body!)).toMatchObject({ plan: "max" });
  expect(open).not.toHaveBeenCalled();
  // Later usage reads (the Usage page, the minute refresh) never start it again.
  const reader = useGuildCredits();
  await reader.refresh();
  reader.stop();
  expect(subscribes()).toHaveLength(1);
});
