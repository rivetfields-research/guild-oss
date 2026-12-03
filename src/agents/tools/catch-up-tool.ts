/**
 * Read-only "what did I miss" digest for the Chief (issue #35).
 *
 * Gathers what already exists, through the same reads the owner's other tools use:
 * worker sessions (the sessions_list tool, so its visibility rules apply), schedule runs
 * and upcoming jobs (cron.runs / cron.list), and what is waiting on the owner (pending
 * approvals and questions). The Gateway decides what this caller may see; a source it
 * refuses is reported as unavailable, never guessed. Nothing here changes any state.
 */
import { Type } from "typebox";
import { getRuntimeConfig } from "../../config/config.js";
import {
  resolveControlUiAutomationRunUrl,
  resolveControlUiSessionUrl,
} from "../../config/control-ui-link-base.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { CRON_LATE_START_THRESHOLD_MS, formatLateness } from "../../cron/late-start.js";
import { resolveUserTimezone } from "../date-time.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult, ToolInputError } from "./common.js";
import {
  callAgentToolGatewayRequest,
  type AgentToolGatewayRequestCaller,
} from "./in-process-gateway.js";
import { createSessionsListTool } from "./sessions-list-tool.js";

export const CATCH_UP_TOOL_NAME = "catch_up";

const DEFAULT_WINDOW_HOURS = 24;
const MAX_WINDOW_HOURS = 7 * 24;
const MAX_ITEMS_PER_GROUP = 25;
const MAX_TEXT_CHARS = 160;

const CatchUpToolSchema = Type.Object(
  {
    since: Type.Optional(
      Type.String({
        description:
          "Start of the window, as an ISO time (e.g. 2026-12-02T18:00:00-06:00). Defaults to 24 hours ago.",
      }),
    ),
    hours: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: MAX_WINDOW_HOURS,
        description: "Look back this many hours instead of giving `since`.",
      }),
    ),
  },
  { additionalProperties: false },
);

type Rec = Record<string, unknown>;

export type CatchUpSources = {
  sessions?: readonly unknown[];
  cronRuns?: readonly unknown[];
  cronRunsTruncated?: boolean;
  cronJobs?: readonly unknown[];
  approvals?: readonly unknown[];
  questions?: readonly unknown[];
  unavailable: Array<{ source: string; reason: string }>;
};

export type CatchUpLinks = {
  session?: (sessionKey: string, agentId?: string) => string | undefined;
  run?: (jobId: string, runId?: string) => string | undefined;
};

const asRec = (value: unknown): Rec | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const clip = (value: string | undefined): string | undefined =>
  value && value.length > MAX_TEXT_CHARS ? `${value.slice(0, MAX_TEXT_CHARS - 1)}…` : value;
const iso = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString());

function compact<T extends Rec>(item: T): T {
  return Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)) as T;
}

/** Milliseconds from `nowMs` to the next local midnight in `timeZone`. */
export function msUntilLocalMidnight(nowMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(nowMs));
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  const elapsedMs =
    ((part("hour") % 24) * 3600 + part("minute") * 60 + part("second")) * 1000 + (nowMs % 1000);
  return Math.max(0, 24 * 3600 * 1000 - elapsedMs);
}

const SESSION_FINISHED = new Set(["done"]);
const SESSION_FAILED = new Set(["failed", "timeout", "killed", "interrupted"]);
const SESSION_RUNNING = new Set(["running", "queued"]);
const NON_WORKER_KINDS = new Set(["cron", "hook", "node"]);

function workerSessions(params: {
  rows: readonly unknown[];
  sinceMs: number;
  callerAgentId?: string;
  callerSessionKey?: string;
  links: CatchUpLinks;
}) {
  const finished: Rec[] = [];
  const failed: Rec[] = [];
  const running: Rec[] = [];
  const updated: Rec[] = [];
  for (const raw of params.rows) {
    const row = asRec(raw);
    const key = str(row?.key);
    if (!row || !key || key === params.callerSessionKey) {
      continue;
    }
    if (NON_WORKER_KINDS.has(str(row.kind) ?? "")) {
      continue; // Schedule runs are reported from the run history instead.
    }
    const agentId = str(row.agentId);
    // The owner's own chats with the Chief are not delegated work; its spawned children are.
    if (agentId && agentId === params.callerAgentId && !str(row.parentSessionKey)) {
      continue;
    }
    const updatedAt = num(row.updatedAt);
    if (updatedAt !== undefined && updatedAt < params.sinceMs) {
      continue;
    }
    const status = str(row.status);
    const item = compact({
      agentId,
      title: clip(str(row.label) ?? str(row.displayName) ?? str(row.derivedTitle)),
      status,
      lastMessage: clip(str(row.lastMessagePreview)),
      abortedLastRun: row.abortedLastRun === true ? true : undefined,
      updatedAt: iso(updatedAt),
      sessionKey: key,
      link: params.links.session?.(key, agentId),
    });
    const bucket = SESSION_FINISHED.has(status ?? "")
      ? finished
      : SESSION_FAILED.has(status ?? "") || row.abortedLastRun === true
        ? failed
        : SESSION_RUNNING.has(status ?? "")
          ? running
          : updated;
    bucket.push(item);
  }
  return { finished, failed, running, updated };
}

function scheduleRuns(params: {
  entries: readonly unknown[];
  sinceMs: number;
  links: CatchUpLinks;
}) {
  const runs = params.entries
    .map(asRec)
    .filter((entry): entry is Rec =>
      Boolean(entry && str(entry.jobId) && num(entry.ts) !== undefined),
    )
    .toSorted((a, b) => num(a.ts)! - num(b.ts)!);
  const previousNextRun = new Map<string, number>();
  const ok: Rec[] = [];
  const failed: Rec[] = [];
  const late: Rec[] = [];
  for (const entry of runs) {
    const jobId = str(entry.jobId)!;
    const ts = num(entry.ts)!;
    const startedAtMs = num(entry.runAtMs) ?? ts - (num(entry.durationMs) ?? 0);
    const runId = str(entry.runId);
    // The slot a run was due in is the next-run time the job's previous run recorded.
    const slotMs = previousNextRun.get(jobId);
    const nextRunAtMs = num(entry.nextRunAtMs);
    if (nextRunAtMs !== undefined) {
      previousNextRun.set(jobId, nextRunAtMs);
    }
    if (ts < params.sinceMs) {
      continue;
    }
    const status = str(entry.status);
    const item = compact({
      jobId,
      job: clip(str(entry.jobName)),
      status,
      startedAt: iso(startedAtMs),
      summary: clip(str(entry.summary)),
      error: clip(str(entry.error)),
      delivery:
        str(entry.deliveryStatus) === "not-delivered"
          ? clip(`not delivered${str(entry.deliveryError) ? `: ${str(entry.deliveryError)}` : ""}`)
          : undefined,
      sessionKey: str(entry.sessionKey),
      link: params.links.run?.(jobId, runId),
    });
    (status === "error" ? failed : ok).push(item);
    const manual = runId?.startsWith("manual:") === true;
    if (!manual && slotMs !== undefined && startedAtMs - slotMs > CRON_LATE_START_THRESHOLD_MS) {
      late.push(
        compact({
          ...item,
          scheduledFor: iso(slotMs),
          late: formatLateness(startedAtMs - slotMs),
          why: "Schedules run only while Guild is open and the Mac is awake.",
        }),
      );
    }
  }
  return { ok: ok.toReversed(), failed: failed.toReversed(), late: late.toReversed() };
}

function upcomingToday(params: {
  jobs: readonly unknown[];
  nowMs: number;
  untilMs: number;
  links: CatchUpLinks;
}) {
  return params.jobs
    .map(asRec)
    .flatMap((job) => {
      const id = str(job?.id);
      const nextRunAtMs = num(job?.nextRunAtMs) ?? num(asRec(job?.state)?.nextRunAtMs);
      if (!job || !id || job.enabled === false || nextRunAtMs === undefined) {
        return [];
      }
      if (nextRunAtMs < params.nowMs || nextRunAtMs >= params.untilMs) {
        return [];
      }
      return [
        {
          nextRunAtMs,
          item: compact({
            jobId: id,
            job: clip(str(job.displayName) ?? str(job.name)),
            agentId: str(job.agentId),
            at: iso(nextRunAtMs),
            link: params.links.run?.(id),
          }),
        },
      ];
    })
    .toSorted((a, b) => a.nextRunAtMs - b.nextRunAtMs)
    .map(({ item }) => item);
}

function waitingApprovals(approvals: readonly unknown[], links: CatchUpLinks) {
  return approvals.flatMap((raw) => {
    const record = asRec(raw);
    const request = asRec(record?.request);
    const id = str(record?.id);
    if (!record || !id || !request) {
      return [];
    }
    const sessionKey = str(request.sessionKey);
    const agentId = str(request.agentId);
    return [
      compact({
        id,
        kind: str(record.approvalKind),
        what: clip(str(request.title) ?? str(request.commandPreview) ?? str(request.command)),
        agentId,
        askedAt: iso(num(record.createdAtMs)),
        expiresAt: iso(num(record.expiresAtMs)),
        sessionKey,
        link: sessionKey ? links.session?.(sessionKey, agentId) : undefined,
      }),
    ];
  });
}

function waitingQuestions(questions: readonly unknown[], links: CatchUpLinks) {
  return questions.flatMap((raw) => {
    const record = asRec(raw);
    const id = str(record?.id);
    if (!record || !id || (str(record.status) ?? "pending") !== "pending") {
      return [];
    }
    const first = Array.isArray(record.questions) ? asRec(record.questions[0]) : undefined;
    const sessionKey = str(record.sessionKey);
    const agentId = str(record.agentId);
    return [
      compact({
        id,
        question: clip(str(first?.question) ?? str(first?.header)),
        agentId,
        askedAt: iso(num(record.createdAtMs)),
        expiresAt: iso(num(record.expiresAtMs)),
        sessionKey,
        link: sessionKey ? links.session?.(sessionKey, agentId) : undefined,
      }),
    ];
  });
}

function capped(items: Rec[]) {
  return items.length > MAX_ITEMS_PER_GROUP
    ? { items: items.slice(0, MAX_ITEMS_PER_GROUP), more: items.length - MAX_ITEMS_PER_GROUP }
    : { items };
}

/** Builds the digest from already-read sources. Pure, so it is tested without a Gateway. */
export function buildCatchUpDigest(params: {
  sinceMs: number;
  nowMs: number;
  timeZone: string;
  callerAgentId?: string;
  callerSessionKey?: string;
  sources: CatchUpSources;
  links?: CatchUpLinks;
}) {
  const links = params.links ?? {};
  const { sources } = params;
  const workers = workerSessions({
    rows: sources.sessions ?? [],
    sinceMs: params.sinceMs,
    callerAgentId: params.callerAgentId,
    callerSessionKey: params.callerSessionKey,
    links,
  });
  const runs = scheduleRuns({ entries: sources.cronRuns ?? [], sinceMs: params.sinceMs, links });
  const upcoming = upcomingToday({
    jobs: sources.cronJobs ?? [],
    nowMs: params.nowMs,
    untilMs: params.nowMs + msUntilLocalMidnight(params.nowMs, params.timeZone),
    links,
  });
  const approvals = waitingApprovals(sources.approvals ?? [], links);
  const questions = waitingQuestions(sources.questions ?? [], links);
  return {
    window: { since: iso(params.sinceMs), now: iso(params.nowMs), timeZone: params.timeZone },
    finished: { workers: capped(workers.finished), schedules: capped(runs.ok) },
    problems: {
      failedWorkers: capped(workers.failed),
      failedSchedules: capped(runs.failed),
      lateSchedules: capped(runs.late),
      ...(sources.cronRunsTruncated ? { scheduleHistoryTruncated: true } : {}),
    },
    stillRunning: capped(workers.running),
    otherActivity: capped(workers.updated),
    waitingOnOwner: { approvals: capped(approvals), questions: capped(questions) },
    comingUpToday: capped(upcoming),
    unavailable: sources.unavailable,
  };
}

export type CatchUpDigest = ReturnType<typeof buildCatchUpDigest>;

/** Resolves the window start from `since` / `hours`. */
export function resolveCatchUpSince(params: Rec, nowMs: number): number {
  const since = str(params.since);
  const hours = num(params.hours);
  if (since !== undefined && hours !== undefined) {
    throw new ToolInputError("Give either since or hours, not both");
  }
  if (since !== undefined) {
    const parsed = Date.parse(since);
    if (!Number.isFinite(parsed)) {
      throw new ToolInputError(`since is not a time: ${since}`);
    }
    if (parsed > nowMs) {
      throw new ToolInputError("since is in the future");
    }
    return Math.max(parsed, nowMs - MAX_WINDOW_HOURS * 3_600_000);
  }
  const windowHours =
    hours !== undefined
      ? Math.min(Math.max(Math.floor(hours), 1), MAX_WINDOW_HOURS)
      : DEFAULT_WINDOW_HOURS;
  return nowMs - windowHours * 3_600_000;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return clip(text.split("\n")[0]) ?? "unknown error";
}

/** Existing read-only pending-approval lists; the Gateway filters each to what the caller may see. */
const APPROVAL_LIST_METHODS = [
  ["openclaw.approval.list", "setup change"],
  ["exec.approval.list", "command"],
  ["plugin.approval.list", "tool"],
] as const;

const asList = (value: unknown, key: string): unknown[] | undefined => {
  if (Array.isArray(value)) {
    return value;
  }
  const nested = asRec(value)?.[key];
  return Array.isArray(nested) ? nested : undefined;
};

type CatchUpToolOptions = {
  callGateway?: AgentToolGatewayRequestCaller;
  config?: OpenClawConfig;
  agentId?: string;
  agentSessionKey?: string;
  sandboxed?: boolean;
  sessionLinkBase?: string;
  /** Tests inject this; by default worker sessions are read through the caller's own sessions_list. */
  sessionsListTool?: Pick<AnyAgentTool, "execute"> | null;
  now?: () => number;
};

export function createCatchUpTool(opts: CatchUpToolOptions): AnyAgentTool {
  const gatewayCall = opts.callGateway ?? callAgentToolGatewayRequest;
  // Listing through sessions_list keeps its session-visibility rules for this caller.
  const sessionsListTool =
    opts.sessionsListTool === undefined
      ? createSessionsListTool({
          agentSessionKey: opts.agentSessionKey,
          requesterAgentIdOverride: opts.agentId,
          sandboxed: opts.sandboxed,
          config: opts.config,
          callGateway: gatewayCall,
          sessionLinkBase: opts.sessionLinkBase,
        })
      : opts.sessionsListTool;
  return {
    name: CATCH_UP_TOOL_NAME,
    label: "Catch up",
    displaySummary: "Read what workers and schedules did, and what waits on the owner",
    description:
      "Read-only digest for a morning catch-up or 'what did I miss': worker sessions that finished, failed or are still running; schedule runs that succeeded, failed or started late; pending approvals and questions waiting on the owner; and schedules due later today. Each item carries a link or session key when one exists. Sources the Gateway would not read are listed under `unavailable`; say so instead of guessing. Changes nothing.",
    parameters: CatchUpToolSchema,
    execute: async (_toolCallId, rawArgs, signal) => {
      const params = asRec(rawArgs) ?? {};
      const nowMs = opts.now?.() ?? Date.now();
      const sinceMs = resolveCatchUpSince(params, nowMs);
      const cfg = opts.config ?? getRuntimeConfig();
      const timeZone = resolveUserTimezone(cfg?.agents?.defaults?.userTimezone);
      const sources: CatchUpSources = { unavailable: [] };
      const read = async (source: string, run: () => Promise<void>) => {
        try {
          await run();
        } catch (error) {
          signal?.throwIfAborted();
          sources.unavailable.push({ source, reason: errorText(error) });
        }
      };
      const call = <T>(method: string, callParams: Rec) =>
        gatewayCall<T>({ method, params: callParams, ...(signal ? { signal } : {}) });

      await read("worker sessions", async () => {
        if (!sessionsListTool) {
          throw new Error("sessions_list is not available to this agent");
        }
        const result = await sessionsListTool.execute(
          "catch_up:sessions",
          {
            activeMinutes: Math.max(1, Math.ceil((nowMs - sinceMs) / 60_000)),
            limit: 100,
            includeLastMessage: true,
          },
          signal,
        );
        sources.sessions = asList(result.details, "sessions") ?? [];
      });
      await read("schedule runs", async () => {
        const page = await call<Rec>("cron.runs", { scope: "all", sortDir: "desc", limit: 200 });
        const entries = asList(page, "entries") ?? [];
        sources.cronRuns = entries;
        const oldest = entries.map((entry) => num(asRec(entry)?.ts)).at(-1);
        sources.cronRunsTruncated =
          page?.hasMore === true && oldest !== undefined && oldest >= sinceMs;
      });
      await read("upcoming schedules", async () => {
        const page = await call<Rec>("cron.list", {
          includeDisabled: false,
          sortBy: "nextRunAtMs",
          sortDir: "asc",
          limit: 200,
        });
        sources.cronJobs = asList(page, "jobs") ?? [];
      });
      const approvals: unknown[] = [];
      for (const [method, kind] of APPROVAL_LIST_METHODS) {
        await read(`pending approvals (${method})`, async () => {
          const listed = asList(await call<unknown>(method, {}), "approvals") ?? [];
          for (const record of listed) {
            approvals.push(Object.assign({}, asRec(record), { approvalKind: kind }));
          }
        });
      }
      sources.approvals = approvals;
      await read("pending questions", async () => {
        sources.questions = asList(await call<unknown>("question.list", {}), "questions") ?? [];
      });

      const digest = buildCatchUpDigest({
        sinceMs,
        nowMs,
        timeZone,
        callerAgentId: opts.agentId,
        callerSessionKey: opts.agentSessionKey,
        sources,
        links: {
          session: (sessionKey, agentId) =>
            resolveControlUiSessionUrl(cfg, { sessionKey, fallbackAgentId: agentId }),
          run: (jobId, runId) => resolveControlUiAutomationRunUrl(cfg, { jobId, runId }),
        },
      });
      return jsonResult(digest);
    },
  };
}
