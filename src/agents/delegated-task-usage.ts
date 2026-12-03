/**
 * What one delegated task cost: which worker did it, on which model, how long it
 * took, its tokens, and its cost when the provider has prices. Read from the
 * worker session's latest-run usage snapshot; never makes a network call.
 */
import { asFiniteNumber } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import type { SessionEntry } from "../config/sessions/types.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveAgentEntry } from "./agent-scope-config.js";

export type DelegatedTaskUsage = {
  /** Worker display name, or its agent id when it has none. */
  worker?: string;
  model?: string;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Present only when the provider has prices and the run cost something. */
  costUsd?: number;
};

type UsageEntry = Pick<
  SessionEntry,
  "model" | "inputTokens" | "outputTokens" | "estimatedCostUsd"
>;

/** The worker's configured name ("Trend Scout"), falling back to its agent id. */
export function resolveWorkerDisplayName(
  cfg: OpenClawConfig | undefined,
  agentId: string | undefined,
): string | undefined {
  const id = normalizeOptionalString(agentId);
  if (!id) {
    return undefined;
  }
  const entry = cfg ? resolveAgentEntry(cfg, id) : undefined;
  return (
    normalizeOptionalString(entry?.name) ?? normalizeOptionalString(entry?.identity?.name) ?? id
  );
}

function nonNegative(value: unknown): number | undefined {
  const n = asFiniteNumber(value);
  return n !== undefined && n >= 0 ? n : undefined;
}

/** Collect the usage facts that are known; undefined when nothing is. */
export function resolveDelegatedTaskUsage(params: {
  entry?: UsageEntry;
  worker?: string;
  startedAt?: number;
  endedAt?: number;
}): DelegatedTaskUsage | undefined {
  const startedAt = asFiniteNumber(params.startedAt);
  const endedAt = asFiniteNumber(params.endedAt);
  const cost = nonNegative(params.entry?.estimatedCostUsd);
  const usage: DelegatedTaskUsage = {
    worker: normalizeOptionalString(params.worker),
    model: normalizeOptionalString(params.entry?.model),
    durationMs:
      startedAt !== undefined && endedAt !== undefined
        ? Math.max(0, endedAt - startedAt)
        : undefined,
    inputTokens: nonNegative(params.entry?.inputTokens),
    outputTokens: nonNegative(params.entry?.outputTokens),
    // A zero estimate means no prices (subscriptions, local models), not a free run.
    costUsd: cost !== undefined && cost > 0 ? cost : undefined,
  };
  const known = Object.fromEntries(
    Object.entries(usage).filter(([, value]) => value !== undefined),
  ) as DelegatedTaskUsage;
  return Object.keys(known).length > 0 ? known : undefined;
}
