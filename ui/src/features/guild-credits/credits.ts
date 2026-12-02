/**
 * Guild cloud usage for the signed-in workspace: money left, tokens used this month, and
 * whether usage can be added. Read from the account service on the same site as the hosted
 * workspace. A workspace on someone's own Mac has no such service, so everything here stays
 * empty and nothing is shown. Guild sells work, not messages: no message count is shown.
 */
import { createSignal } from "solid-js";
import { isGuildDesktopWorkspace } from "../../app/guild-presentation.ts";

export type GuildCredits = {
  left: string;
  /** Tokens used since the 1st of the month (or the Pro period start): "1.2M", "350K". */
  tokensUsed?: string;
  /** "$4.20 left · 1.2M tokens used this month". */
  summary: string;
  percentLeft: number;
  low: boolean;
  empty: boolean;
  /** Under a dollar left, or today's safety limit reached: a quiet line by the composer. */
  nudge?: string;
  topUp?: { price: string; credit: string };
  /**
   * The plan line: "No plan yet", or the plan with its monthly usage and renewal or end date:
   * "Pro · $36 of usage every month · renews Dec 20".
   */
  plan: string;
  /** The current plan's key, when the workspace has one. */
  planKey?: GuildPlanKey | "pro-legacy";
  /** The current plan's name: "Starter", "Pro", "Max", "Pro (legacy $20)". */
  planName?: string;
  /** Subscribed to any plan (one subscription per workspace). */
  pro: boolean;
  /**
   * Guild Cloud's three plans, from a server that lists them. `available` false means they
   * are not sold here: the cards show, disabled, as "Coming soon". Undefined on an older
   * server, which only knows `proOffer`.
   */
  plans?: { available: boolean; items: GuildPlanOffer[] };
  /** An older server's single Pro offer (launcher `--pro-offer`), used when it lists no plans. */
  proOffer?: { price: string; credit: string };
};

export type GuildPlanKey = "starter" | "pro" | "max";
export type GuildPlanOffer = {
  key: GuildPlanKey;
  name: string;
  /** "$36" */
  price: string;
  /** "$36": the usage included each month. */
  credit: string;
  workers?: number;
  schedules?: number;
  recommended: boolean;
};

export const PLAN_KEYS: readonly GuildPlanKey[] = ["starter", "pro", "max"];

/** The plans as approved (#177), for cards shown before a server lists them, or not sold. */
export const GUILD_PLANS: readonly GuildPlanOffer[] = [
  {
    key: "starter",
    name: "Starter",
    price: "$15",
    credit: "$15",
    workers: 5,
    schedules: 5,
    recommended: false,
  },
  {
    key: "pro",
    name: "Pro",
    price: "$36",
    credit: "$36",
    workers: 15,
    schedules: 20,
    recommended: true,
  },
  {
    key: "max",
    name: "Max",
    price: "$200",
    credit: "$200",
    workers: 50,
    schedules: 100,
    recommended: false,
  },
];

const PLAN_NAMES: Record<string, string> = {
  starter: "Starter",
  pro: "Pro",
  max: "Max",
  "pro-legacy": "Pro (legacy $20)",
};
const PLAN_CREDIT: Record<string, string> = {
  starter: "$15",
  pro: "$36",
  max: "$200",
  "pro-legacy": "$20",
};

/** What a plan card lists: included usage, caps, and top-ups. Never message counts. */
export function planPoints(plan: Pick<GuildPlanOffer, "credit" | "workers" | "schedules">) {
  return [
    `${plan.credit} of AI usage each month`,
    ...(plan.workers && plan.schedules
      ? [`Up to ${plan.workers} workers and ${plan.schedules} schedules`]
      : []),
    "Top up any time",
  ];
}

const USAGE_PATH = "/v1/workspace/billing/usage";
const TOP_UP_PATH = "/v1/workspace/billing/top-up";
const SUBSCRIBE_PATH = "/v1/workspace/billing/subscribe";
const PORTAL_PATH = "/v1/workspace/billing/portal";
const REFRESH_MS = 60_000;

const units = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

// Credit units are millionths of a dollar, rounded down to the cent: "$5", "$4.99".
export function dollars(value: number) {
  const cents = Math.floor(value / 10_000);
  return "$" + (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2));
}

/** A token count in a few characters: "950", "350K", "1.2M". */
export function tokenCount(value: number) {
  const short = (amount: number, unit: string) =>
    (amount >= 100 ? String(Math.round(amount)) : String(Math.round(amount * 10) / 10)) + unit;
  if (value < 1_000) {
    return String(value);
  }
  if (value < 999_500) {
    return short(value / 1_000, "K");
  }
  return short(value / 1_000_000, "M");
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Turns the usage reply into display lines. Anything missing is left out, never shown as 0. */
export function readGuildCredits(raw: unknown): GuildCredits | undefined {
  const usage = record(raw);
  const credit = record(usage.creditUsage);
  const issued = units(credit.issuedUnits);
  const available = units(credit.availableUnits);
  if (issued === undefined || available === undefined || available > issued) return undefined;

  const pack = record(usage.topUp);
  const money = /^[0-9]{1,4}\.[0-9]{2}$/;
  const short = (amount: string) => "$" + amount.replace(/\.00$/, "");
  const topUp =
    pack.available === true &&
    typeof pack.amountUsd === "string" &&
    typeof pack.creditUsd === "string" &&
    money.test(pack.amountUsd) &&
    money.test(pack.creditUsd)
      ? { price: short(pack.amountUsd), credit: short(pack.creditUsd) }
      : undefined;

  // The current plan: `pro` (today's object, with `key` and `name` on a three-plan server) or
  // `currentPlan`; the `plan` string says whether there is one.
  const terms = record(usage.currentPlan ?? usage.pro);
  const keyOf = (value: unknown) =>
    typeof value === "string" && value in PLAN_NAMES
      ? (value as GuildPlanKey | "pro-legacy")
      : undefined;
  const planKey = keyOf(terms.key) ?? keyOf(usage.plan);
  const pro = planKey !== undefined;
  // An older server says only "pro": its Pro is the $20 plan.
  const legacyReply = planKey === "pro" && keyOf(terms.key) === undefined;
  const planName =
    typeof terms.name === "string" && /^[\w ()$.-]{1,40}$/.test(terms.name)
      ? terms.name
      : planKey
        ? PLAN_NAMES[planKey]
        : undefined;
  const day = (value: unknown) => {
    const time = Date.parse(typeof value === "string" ? value : "");
    return Number.isFinite(time)
      ? new Date(time).toLocaleDateString([], { month: "short", day: "numeric" })
      : undefined;
  };
  const ends = terms.cancelAtPeriodEnd === true ? day(terms.endsAt) : undefined;
  const renews = terms.cancelAtPeriodEnd === true ? undefined : day(terms.renewsAt);
  const plan = pro
    ? `${planName} · ${legacyReply ? "$20" : (PLAN_CREDIT[planKey!] ?? "")} of usage every month` +
      (ends ? ` · ends ${ends}` : renews ? ` · renews ${renews}` : "")
    : "No plan yet";

  const listed = usage.plans === undefined ? undefined : record(usage.plans);
  const plans = listed
    ? {
        available: listed.available === true,
        items:
          listed.available === true && Array.isArray(listed.items)
            ? listed.items.flatMap((entry): GuildPlanOffer[] => {
                const item = record(entry);
                const key = PLAN_KEYS.find((known) => known === item.key);
                const count = (value: unknown) =>
                  typeof value === "number" && Number.isSafeInteger(value) && value > 0
                    ? value
                    : undefined;
                if (
                  !key ||
                  typeof item.amountUsd !== "string" ||
                  typeof item.creditUsd !== "string" ||
                  !money.test(item.amountUsd) ||
                  !money.test(item.creditUsd)
                ) {
                  return [];
                }
                return [
                  {
                    key,
                    name: PLAN_NAMES[key] ?? key,
                    price: short(item.amountUsd),
                    credit: short(item.creditUsd),
                    workers: count(item.workers),
                    schedules: count(item.schedules),
                    recommended: item.recommended === true,
                  },
                ];
              })
            : [],
      }
    : undefined;
  const offer = record(usage.proOffer);
  const proOffer =
    !pro &&
    !plans &&
    offer.available === true &&
    typeof offer.amountUsd === "string" &&
    money.test(offer.amountUsd)
      ? {
          price: short(offer.amountUsd),
          credit:
            typeof offer.creditUsd === "string" && money.test(offer.creditUsd)
              ? short(offer.creditUsd)
              : short(offer.amountUsd),
        }
      : undefined;

  const tokens = units(record(usage.tokenUsage).tokens);
  const tokensUsed = tokens === undefined ? undefined : tokenCount(tokens);
  const left = dollars(available);
  const summary =
    `${left} left` + (tokensUsed === undefined ? "" : ` · ${tokensUsed} tokens used this month`);

  // The daily send cap is a hidden safety limit: never shown as a count, only named once
  // this workspace has reached it.
  const limits = record(usage.limits);
  const perDay = units(limits.messagesPerDay);
  const leftToday = units(limits.messagesLeftToday);
  const resets = Date.parse(typeof limits.resetsAt === "string" ? limits.resetsAt : "");
  const atSafetyLimit = Boolean(perDay) && leftToday === 0;
  const resetTime = Number.isFinite(resets)
    ? new Date(resets).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : undefined;

  const empty = available === 0;
  const low = credit.warningAt80Percent === true || empty;
  let nudge: string | undefined;
  if (empty) {
    nudge = "You're out of usage.";
  } else if (available < 1_000_000) {
    nudge = "Under $1 of usage left";
  } else if (atSafetyLimit) {
    nudge =
      "You've reached today's safety limit." + (resetTime ? ` It resets at ${resetTime}.` : "");
  }
  return {
    left,
    tokensUsed,
    summary,
    percentLeft: issued === 0 ? 0 : Math.round((available / issued) * 100),
    low,
    empty,
    nudge,
    topUp,
    plan,
    planKey,
    planName,
    pro,
    plans,
    proOffer,
  };
}

/** Plans can be bought here: listed and on sale, or an older server's Pro offer. */
export function plansForSale(view: GuildCredits | undefined): boolean {
  if (!view || view.pro) {
    return false;
  }
  return view.plans ? view.plans.available && view.plans.items.length > 0 : Boolean(view.proOffer);
}

const [credits, setCredits] = createSignal<GuildCredits | undefined>(undefined);
let timer: ReturnType<typeof setInterval> | undefined;
let readers = 0;
let unsupported = false;

async function refresh() {
  if (unsupported || isGuildDesktopWorkspace()) return;
  // Read (and strip) the address before the first reply, so a reload never sees it again.
  settleUpgradeIntent(undefined);
  try {
    const response = await fetch(USAGE_PATH, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (response.status === 404 || !response.headers.get("content-type")?.includes("json")) {
      // Not a Guild cloud workspace: stop asking.
      unsupported = true;
      setCredits(undefined);
      return;
    }
    if (!response.ok) return;
    const view = readGuildCredits(record(await response.json()).usage);
    setCredits(view);
    settleUpgradeIntent(view);
  } catch {
    // Offline or blocked: keep what was shown.
  }
}

/** Starts reading credit while a view needs it. Returns the reader and a stop function. */
export function useGuildCredits() {
  if (isGuildDesktopWorkspace()) {
    return { credits: () => undefined, refresh, stop() {} };
  }
  readers += 1;
  if (readers === 1) {
    void refresh();
    timer = setInterval(() => void refresh(), REFRESH_MS);
  }
  let stopped = false;
  return {
    credits,
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      readers -= 1;
      if (readers === 0 && timer) {
        clearInterval(timer);
        timer = undefined;
      }
    },
  };
}

/**
 * Posts to a billing route and opens the Stripe page it returns, on that Stripe host only.
 * A click opens it in a new tab; `sameTab` goes there in this tab, for starts that follow no
 * click (a new tab would be blocked as a popup).
 */
async function openStripePage(
  path: string,
  body: object,
  reply: (value: Record<string, unknown>) => unknown,
  host: string,
  sameTab = false,
): Promise<boolean> {
  if (isGuildDesktopWorkspace()) {
    return false;
  }
  try {
    const response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) return false;
    const target = reply(record(await response.json()));
    const url = typeof target === "string" ? new URL(target) : undefined;
    if (url?.protocol !== "https:" || url.hostname !== host) return false;
    if (sameTab) {
      window.location.assign(url.href);
    } else {
      window.open(url.href, "_blank", "noopener");
    }
    return true;
  } catch {
    return false;
  }
}

/** Asks for a payment page and opens it. Only Stripe's own checkout page is opened. */
export function startGuildTopUp(): Promise<boolean> {
  return openStripePage(
    TOP_UP_PATH,
    { idempotencyKey: crypto.randomUUID() },
    (value) => record(value.topUp).checkoutUrl,
    "checkout.stripe.com",
  );
}

/**
 * Starts a plan's subscription on Stripe's own checkout page. With no plan (an older server
 * that knows only Pro) the request carries none, and the server subscribes to Pro.
 */
export function startGuildPlan(
  plan?: GuildPlanKey,
  options: { sameTab?: boolean } = {},
): Promise<boolean> {
  return openStripePage(
    SUBSCRIBE_PATH,
    { idempotencyKey: crypto.randomUUID(), ...(plan ? { plan } : {}) },
    (value) => record(value.subscription).checkoutUrl,
    "checkout.stripe.com",
    options.sameTab,
  );
}

/**
 * The upgrade intent: the workspace opened with `#upgrade=<plan>` (onboarding's plan cards,
 * the Mac app). `starter`, `pro` and `max` start that plan's checkout; `plans` opens the plan
 * picker on the Usage page.
 */
export type UpgradeIntent = GuildPlanKey | "plans";
const INTENT = /^upgrade=(starter|pro|max|plans)$/;

type AddressScope = {
  location: Pick<Location, "hash" | "pathname" | "search">;
  history: Pick<History, "replaceState" | "state">;
};

/**
 * The upgrade intent the address carries, if any. Strips it, keeping other fragment parts, so
 * a reload or a shared link never reopens checkout.
 */
export function takeUpgradeIntent(scope: AddressScope): UpgradeIntent | undefined {
  const parts = scope.location.hash.replace(/^#/, "").split("&").filter(Boolean);
  const wanted = parts.map((part) => INTENT.exec(part)?.[1]).find(Boolean) as
    | UpgradeIntent
    | undefined;
  if (!wanted) {
    return undefined;
  }
  const rest = parts.filter((part) => !INTENT.test(part));
  const { pathname, search } = scope.location;
  scope.history.replaceState(
    scope.history.state,
    "",
    pathname + search + (rest.length ? "#" + rest.join("&") : ""),
  );
  return wanted;
}

/**
 * Settles the upgrade intent against the first usage reply. A workspace with no plan, where
 * plans are sold, goes to that plan's checkout once (the same start as Usage → the plan's
 * card), or to the picker for `plans`. A subscribed workspace, or a server not selling plans,
 * drops it. An older server (no `plans`, only `proOffer`) honours `pro` and the picker only.
 * Returns whether checkout was started.
 */
export function createUpgradeIntent(
  scope: AddressScope,
  start: (plan: GuildPlanKey | undefined) => Promise<boolean>,
  pick: () => void = () => {},
) {
  let pending: UpgradeIntent | false | undefined;
  return (view: GuildCredits | undefined): boolean => {
    pending ??= takeUpgradeIntent(scope) ?? false;
    if (!pending || !view) {
      return false;
    }
    const wanted = pending;
    pending = false;
    if (!plansForSale(view)) {
      return false;
    }
    if (wanted === "plans") {
      pick();
      return false;
    }
    if (view.plans) {
      if (!view.plans.items.some((item) => item.key === wanted)) {
        return false;
      }
      void start(wanted);
      return true;
    }
    if (wanted !== "pro") {
      // An older server sells Pro only: show what it has rather than the wrong plan.
      pick();
      return false;
    }
    void start(undefined);
    return true;
  };
}

/** Set when an intent asks for the plan picker; the shell's upgrade entry opens Usage. */
const [pickerWanted, setPickerWanted] = createSignal(0);
export { pickerWanted };
export function requestPlanPicker() {
  setPickerWanted((count) => count + 1);
}

let upgradeIntent: ((view: GuildCredits | undefined) => boolean) | undefined;
function settleUpgradeIntent(view: GuildCredits | undefined) {
  upgradeIntent ??= createUpgradeIntent(
    window,
    (plan) => startGuildPlan(plan, { sameTab: true }),
    requestPlanPicker,
  );
  upgradeIntent(view);
}

/** Opens Stripe's customer portal, where Pro is managed or cancelled. */
export function openGuildBillingPortal(): Promise<boolean> {
  return openStripePage(
    PORTAL_PATH,
    {},
    (value) => record(value.portal).portalUrl,
    "billing.stripe.com",
  );
}
