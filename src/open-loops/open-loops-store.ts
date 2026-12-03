// Open loops: commitments and follow-ups the Chief tracks for the owner
// ("I'll send the deck Friday", "remind me to follow up with Sam next week").
// Stored in the generic core keyed store (plugin_state rows), not a new table:
// one row per loop, keyed by agent so each agent keeps its own short list.
import { randomUUID } from "node:crypto";
import { createCorePluginStateKeyedStore } from "../plugin-state/plugin-state-store.js";
import { normalizeAgentId } from "../routing/session-key.js";

export const OPEN_LOOPS_OWNER_ID = "core:open-loops";
export const OPEN_LOOPS_NAMESPACE = "loops";
/** Bounded so a runaway turn cannot grow storage; new loops are refused, never silently dropped. */
export const OPEN_LOOPS_MAX_ENTRIES = 1_000;
/** Closed loops stay listable for a month, then expire. Open loops never expire. */
export const CLOSED_OPEN_LOOP_RETENTION_MS = 30 * 24 * 60 * 60_000;

export const OPEN_LOOP_TEXT_MAX_CHARS = 500;
export const OPEN_LOOP_SHORT_TEXT_MAX_CHARS = 200;

export type OpenLoopStatus = "open" | "done" | "cancelled";

export type OpenLoop = {
  version: 1;
  id: string;
  agentId: string;
  /** What has to happen, in the owner's words where possible. */
  what: string;
  /** Who it is owed to or involves ("Sam", "the board"). */
  who?: string;
  /** Due time in epoch ms. */
  dueAt?: number;
  /** Where it came from ("chat, Dec 3", "email from Sam"). */
  source: string;
  /** Session the loop was captured in, when known. */
  sourceSessionKey?: string;
  /** One-shot automation that nudges the owner before the due time. */
  reminderJobId?: string;
  status: OpenLoopStatus;
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
  closeNote?: string;
};

export class OpenLoopError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenLoopError";
  }
}

type StoreOptions = { env?: NodeJS.ProcessEnv };

function openStore(env?: NodeJS.ProcessEnv) {
  return createCorePluginStateKeyedStore<OpenLoop>({
    ownerId: OPEN_LOOPS_OWNER_ID,
    namespace: OPEN_LOOPS_NAMESPACE,
    maxEntries: OPEN_LOOPS_MAX_ENTRIES,
    overflowPolicy: "reject-new",
    env,
  });
}

function storeKey(agentId: string, id: string): string {
  return `${agentId}/${id}`;
}

function requireText(value: unknown, field: string, maxChars: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new OpenLoopError(`${field} is required`);
  }
  return limitText(value, field, maxChars);
}

function limitText(value: string, field: string, maxChars: number): string {
  const trimmed = value.trim().replace(/\s+/gu, " ");
  if (trimmed.length > maxChars) {
    throw new OpenLoopError(`${field} must be at most ${maxChars} characters`);
  }
  return trimmed;
}

function optionalText(value: unknown, field: string, maxChars: number): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new OpenLoopError(`${field} must be a string`);
  }
  return value.trim() ? limitText(value, field, maxChars) : undefined;
}

function validDueAt(value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new OpenLoopError("due must be a valid time");
  }
  return value;
}

/**
 * Accepts an ISO 8601 date-time, or a bare date. A bare date is read as noon UTC so it
 * lands on the same calendar day in every timezone from UTC-11 to UTC+11.
 */
export function parseOpenLoopDue(value: string): number {
  const trimmed = value.trim();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/u.test(trimmed);
  const parsed = Date.parse(dateOnly ? `${trimmed}T12:00:00Z` : trimmed);
  if (!Number.isFinite(parsed)) {
    throw new OpenLoopError(
      "due must be an ISO 8601 date or date-time, for example 2026-12-04T17:00:00-05:00",
    );
  }
  return parsed;
}

function normalizeStored(value: OpenLoop | undefined, agentId: string): OpenLoop | undefined {
  if (
    value?.version !== 1 ||
    value.agentId !== agentId ||
    typeof value.id !== "string" ||
    typeof value.what !== "string" ||
    !["open", "done", "cancelled"].includes(value.status)
  ) {
    return undefined;
  }
  return value;
}

export type AddOpenLoopInput = {
  agentId: string;
  what: string;
  who?: string;
  dueAt?: number;
  source: string;
  sourceSessionKey?: string;
  reminderJobId?: string;
  now?: number;
} & StoreOptions;

export async function addOpenLoop(input: AddOpenLoopInput): Promise<OpenLoop> {
  const agentId = normalizeAgentId(input.agentId);
  const now = input.now ?? Date.now();
  const loop: OpenLoop = {
    version: 1,
    id: `loop_${randomUUID().replaceAll("-", "").slice(0, 10)}`,
    agentId,
    what: requireText(input.what, "what", OPEN_LOOP_TEXT_MAX_CHARS),
    source: requireText(input.source, "source", OPEN_LOOP_SHORT_TEXT_MAX_CHARS),
    status: "open",
    createdAt: now,
    updatedAt: now,
  };
  const who = optionalText(input.who, "who", OPEN_LOOP_SHORT_TEXT_MAX_CHARS);
  const dueAt = validDueAt(input.dueAt);
  const sourceSessionKey = optionalText(input.sourceSessionKey, "sourceSessionKey", 512);
  const reminderJobId = optionalText(input.reminderJobId, "reminderJobId", 200);
  if (who) {
    loop.who = who;
  }
  if (dueAt !== undefined) {
    loop.dueAt = dueAt;
  }
  if (sourceSessionKey) {
    loop.sourceSessionKey = sourceSessionKey;
  }
  if (reminderJobId) {
    loop.reminderJobId = reminderJobId;
  }
  await openStore(input.env).register(storeKey(agentId, loop.id), loop);
  return loop;
}

export async function getOpenLoop(
  params: { agentId: string; id: string } & StoreOptions,
): Promise<OpenLoop | undefined> {
  const agentId = normalizeAgentId(params.agentId);
  const id = params.id.trim();
  if (!id || id.includes("/")) {
    return undefined;
  }
  return normalizeStored(await openStore(params.env).lookup(storeKey(agentId, id)), agentId);
}

export type ListOpenLoopsInput = {
  agentId: string;
  status?: OpenLoopStatus | "all";
  /** Only loops due before now + this window (overdue included). Loops without a due time are left out. */
  dueWithinMs?: number;
  now?: number;
} & StoreOptions;

/** Open loops first by due time (undated last), then oldest first. */
export async function listOpenLoops(input: ListOpenLoopsInput): Promise<OpenLoop[]> {
  const agentId = normalizeAgentId(input.agentId);
  const status = input.status ?? "open";
  const now = input.now ?? Date.now();
  const prefix = `${agentId}/`;
  const loops: OpenLoop[] = [];
  for (const entry of await openStore(input.env).entries()) {
    if (!entry.key.startsWith(prefix)) {
      continue;
    }
    const loop = normalizeStored(entry.value, agentId);
    if (!loop || (status !== "all" && loop.status !== status)) {
      continue;
    }
    if (
      input.dueWithinMs !== undefined &&
      (loop.dueAt === undefined || loop.dueAt > now + input.dueWithinMs)
    ) {
      continue;
    }
    loops.push(loop);
  }
  return loops.toSorted(
    (a, b) =>
      (a.dueAt ?? Number.POSITIVE_INFINITY) - (b.dueAt ?? Number.POSITIVE_INFINITY) ||
      a.createdAt - b.createdAt,
  );
}

export type UpdateOpenLoopInput = {
  agentId: string;
  id: string;
  what?: string;
  /** null clears. */
  who?: string | null;
  /** null clears. */
  dueAt?: number | null;
  source?: string;
  /** null clears. */
  reminderJobId?: string | null;
  now?: number;
} & StoreOptions;

async function requireOpenLoop(params: { agentId: string; id: string } & StoreOptions) {
  const loop = await getOpenLoop(params);
  if (!loop) {
    throw new OpenLoopError(`No open loop with id ${params.id}. List loops to find the right id.`);
  }
  return loop;
}

export async function updateOpenLoop(input: UpdateOpenLoopInput): Promise<OpenLoop> {
  const agentId = normalizeAgentId(input.agentId);
  const current = await requireOpenLoop({ ...input, agentId });
  if (current.status !== "open") {
    throw new OpenLoopError(
      `Loop ${current.id} is already ${current.status}; add a new one instead.`,
    );
  }
  const next: OpenLoop = { ...current, updatedAt: input.now ?? Date.now() };
  if (input.what !== undefined) {
    next.what = requireText(input.what, "what", OPEN_LOOP_TEXT_MAX_CHARS);
  }
  if (input.source !== undefined) {
    next.source = requireText(input.source, "source", OPEN_LOOP_SHORT_TEXT_MAX_CHARS);
  }
  if (input.who !== undefined) {
    const who = optionalText(input.who, "who", OPEN_LOOP_SHORT_TEXT_MAX_CHARS);
    if (who) {
      next.who = who;
    } else {
      delete next.who;
    }
  }
  if (input.dueAt !== undefined) {
    const dueAt = input.dueAt === null ? undefined : validDueAt(input.dueAt);
    if (dueAt !== undefined) {
      next.dueAt = dueAt;
    } else {
      delete next.dueAt;
    }
  }
  if (input.reminderJobId !== undefined) {
    const reminderJobId = optionalText(input.reminderJobId, "reminderJobId", 200);
    if (reminderJobId) {
      next.reminderJobId = reminderJobId;
    } else {
      delete next.reminderJobId;
    }
  }
  await openStore(input.env).register(storeKey(agentId, next.id), next);
  return next;
}

export async function closeOpenLoop(
  input: {
    agentId: string;
    id: string;
    status: Exclude<OpenLoopStatus, "open">;
    note?: string;
    now?: number;
  } & StoreOptions,
): Promise<OpenLoop> {
  const agentId = normalizeAgentId(input.agentId);
  const current = await requireOpenLoop({ ...input, agentId });
  if (current.status !== "open") {
    return current;
  }
  const now = input.now ?? Date.now();
  const next: OpenLoop = { ...current, status: input.status, updatedAt: now, closedAt: now };
  const note = optionalText(input.note, "note", OPEN_LOOP_TEXT_MAX_CHARS);
  if (note) {
    next.closeNote = note;
  }
  await openStore(input.env).register(storeKey(agentId, next.id), next, {
    ttlMs: CLOSED_OPEN_LOOP_RETENTION_MS,
  });
  return next;
}

/**
 * When to nudge before a due time: a day ahead when there is room, otherwise an
 * hour ahead, otherwise not at all (the loop is due too soon or already overdue).
 */
export function suggestOpenLoopNudgeAt(dueAt: number, now = Date.now()): number | undefined {
  const day = 24 * 60 * 60_000;
  const hour = 60 * 60_000;
  if (dueAt - day > now + hour) {
    return dueAt - day;
  }
  if (dueAt - hour > now + 5 * 60_000) {
    return dueAt - hour;
  }
  return undefined;
}
