/**
 * What Guild Cloud actually charged this workspace, read from Guild's billing ledger.
 *
 * Hosted Guild models are billed by Guild's meter, not priced in the engine's model catalog,
 * so the engine's own usage cost reads $0.00 while the balance goes down. On Guild Cloud the
 * Usage page therefore shows the ledger's charge for the selected days and hides the engine's
 * per-model cost figures. Guild for Mac uses the engine's cost for the user's providers.
 */
import { createSignal } from "solid-js";
import { isGuildDesktopWorkspace } from "../../app/guild-presentation.ts";

export type GuildCharges = { chargedUnits: number; macChargedUnits?: number };

const CHARGES_PATH = "/v1/workspace/billing/charges";

const [ledgerCosts, setLedgerCosts] = createSignal(false);
let unsupported = false;

/** True once Guild's billing ledger answered: costs on this page come from the ledger. */
export const guildLedgerCosts = ledgerCosts;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The selected days as a window of instants: the start of `startDate` up to (not including)
 * the start of the day after `endDate`, in the viewer's own time zone or in UTC.
 */
export function chargeWindow(
  startDate: string,
  endDate: string,
  timeZone: "local" | "utc",
): { from: string; to: string } | undefined {
  const start = DATE.exec(startDate);
  const end = DATE.exec(endDate);
  if (!start || !end) {
    return undefined;
  }
  const at = (match: RegExpExecArray, extraDays: number) => {
    const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
    return timeZone === "utc"
      ? new Date(Date.UTC(year, month, day + extraDays))
      : new Date(year, month, day + extraDays);
  };
  const from = at(start, 0);
  const to = at(end, 1);
  if (!Number.isFinite(from.getTime()) || !(to.getTime() > from.getTime())) {
    return undefined;
  }
  return { from: from.toISOString(), to: to.toISOString() };
}

/** Credit units are millionths of a dollar; shown to the cent, rounded down like the balance. */
export function chargedDollars(units: number): string {
  return "$" + (Math.floor(units / 10_000) / 100).toFixed(2);
}

/**
 * Reads what the ledger charged in the window, in credit units. Undefined when there is no
 * Guild billing here or the read failed; a failed read never falls back to the engine's cost.
 */
export async function requestGuildCharges(
  window: { from: string; to: string },
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<GuildCharges | undefined> {
  if (unsupported || isGuildDesktopWorkspace()) {
    return undefined;
  }
  const query = new URLSearchParams({ from: window.from, to: window.to });
  try {
    const response = await (options.fetch ?? fetch)(`${CHARGES_PATH}?${query.toString()}`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (options.signal?.aborted) {
      return undefined;
    }
    if (response.status === 404 || !response.headers.get("content-type")?.includes("json")) {
      // Not a Guild Cloud workspace: stop asking and keep the engine's cost.
      unsupported = true;
      setLedgerCosts(false);
      return undefined;
    }
    // The route exists, so this is Guild Cloud even when this one read fails.
    setLedgerCosts(true);
    if (!response.ok) {
      return undefined;
    }
    const body = (await response.json()) as {
      charges?: { chargedUnits?: unknown; macChargedUnits?: unknown };
    };
    const units = body.charges?.chargedUnits;
    if (typeof units !== "number" || !Number.isSafeInteger(units) || units < 0) {
      return undefined;
    }
    const mac = body.charges?.macChargedUnits;
    return {
      chargedUnits: units,
      ...(typeof mac === "number" && Number.isSafeInteger(mac) && mac >= 0 && mac <= units
        ? { macChargedUnits: mac }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/** Test seam: forget what an earlier read learned about this site. */
export function resetGuildChargesForTest() {
  unsupported = false;
  setLedgerCosts(false);
}
