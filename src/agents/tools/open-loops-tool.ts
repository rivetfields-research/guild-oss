import { Type } from "typebox";
import {
  addOpenLoop,
  closeOpenLoop,
  listOpenLoops,
  OpenLoopError,
  parseOpenLoopDue,
  suggestOpenLoopNudgeAt,
  updateOpenLoop,
  type OpenLoop,
  type OpenLoopStatus,
} from "../../open-loops/open-loops-store.js";
import { stringEnum } from "../schema/typebox.js";
import { AUTOMATIONS_TOOL_NAME } from "./automations-tool-name.js";
import {
  type AnyAgentTool,
  asToolParamsRecord,
  jsonResult,
  readToolStringParam,
  ToolInputError,
} from "./common.js";

export const OPEN_LOOPS_TOOL_NAME = "open_loops";
export const OPEN_LOOPS_TOOL_DISPLAY_SUMMARY = "Track the owner's commitments and follow-ups";

const OPEN_LOOP_ACTIONS = ["add", "list", "update", "complete", "cancel"] as const;
const OPEN_LOOP_LIST_STATUSES = ["open", "done", "cancelled", "all"] as const;
const MAX_DUE_WITHIN_HOURS = 24 * 366;

const OpenLoopsToolSchema = Type.Object(
  {
    action: stringEnum(OPEN_LOOP_ACTIONS, {
      description: "add | list | update | complete | cancel.",
    }),
    id: Type.Optional(Type.String({ description: "Loop id (update, complete, cancel)." })),
    what: Type.Optional(
      Type.String({
        description: "What has to happen, short, in the owner's words (add, update).",
      }),
    ),
    who: Type.Optional(
      Type.Union([Type.String(), Type.Null()], {
        description: "Person or group it involves or is owed to. null clears (update).",
      }),
    ),
    due: Type.Optional(
      Type.Union([Type.String(), Type.Null()], {
        description:
          "ISO 8601 date-time with the owner's UTC offset, e.g. 2026-12-04T17:00:00-05:00. null clears (update).",
      }),
    ),
    source: Type.Optional(
      Type.String({
        description:
          'Where it came from, short: "chat", "email from Sam", "Monday standup" (required for add).',
      }),
    ),
    reminder_job_id: Type.Optional(
      Type.Union([Type.String(), Type.Null()], {
        description: `Id of the one-shot ${AUTOMATIONS_TOOL_NAME} job that nudges the owner. null clears (update).`,
      }),
    ),
    status: Type.Optional(
      stringEnum(OPEN_LOOP_LIST_STATUSES, { description: "list filter; default open." }),
    ),
    due_within_hours: Type.Optional(
      Type.Number({
        minimum: 0,
        description: "list: only loops due within this many hours, overdue included.",
      }),
    ),
    note: Type.Optional(
      Type.String({ description: "Short note on how it closed (complete, cancel)." }),
    ),
  },
  { additionalProperties: false },
);

export type OpenLoopsToolOptions = {
  agentSessionKey?: string;
  runSessionKey?: string;
  sessionAgentId?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
};

function iso(ms: number | undefined): string | undefined {
  return ms === undefined ? undefined : new Date(ms).toISOString();
}

function viewLoop(loop: OpenLoop, now: number) {
  return {
    id: loop.id,
    what: loop.what,
    ...(loop.who ? { who: loop.who } : {}),
    ...(loop.dueAt !== undefined
      ? { due: iso(loop.dueAt), overdue: loop.status === "open" && loop.dueAt < now }
      : {}),
    source: loop.source,
    status: loop.status,
    ...(loop.reminderJobId ? { reminderJobId: loop.reminderJobId } : {}),
    createdAt: iso(loop.createdAt),
    ...(loop.closedAt !== undefined ? { closedAt: iso(loop.closedAt) } : {}),
    ...(loop.closeNote ? { closeNote: loop.closeNote } : {}),
  };
}

function nudgeGuidance(loop: OpenLoop, now: number) {
  if (loop.dueAt === undefined || loop.reminderJobId) {
    return {};
  }
  const nudgeAt = suggestOpenLoopNudgeAt(loop.dueAt, now);
  if (nudgeAt === undefined) {
    return {};
  }
  return {
    suggestedNudgeAt: iso(nudgeAt),
    nextAction: `To nudge the owner before it is due, add a one-shot ${AUTOMATIONS_TOOL_NAME} job (schedule {kind:"at",at:"${iso(nudgeAt)}"}, target "current", agentTurn message naming the loop id ${loop.id} and what is due), then call ${OPEN_LOOPS_TOOL_NAME} update with id ${loop.id} and reminder_job_id. Skip if the owner declined reminders.`,
  };
}

function readOptionalNullableString(params: Record<string, unknown>, key: string) {
  if (params[key] === null) {
    return null;
  }
  if (params[key] !== undefined && typeof params[key] !== "string") {
    throw new ToolInputError(`${key} must be a string or null`);
  }
  return readToolStringParam(params, key, { allowEmpty: true });
}

function readDue(params: Record<string, unknown>): number | null | undefined {
  const due = readOptionalNullableString(params, "due");
  if (due === null) {
    return null;
  }
  if (!due) {
    return undefined;
  }
  return parseOpenLoopDue(due);
}

function readDueWithinMs(params: Record<string, unknown>): number | undefined {
  const raw = params.due_within_hours;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    throw new ToolInputError("due_within_hours must be a non-negative number");
  }
  return Math.min(raw, MAX_DUE_WITHIN_HOURS) * 60 * 60_000;
}

function resolveScope(options: OpenLoopsToolOptions) {
  const agentId = options.sessionAgentId?.trim();
  if (!agentId) {
    throw new ToolInputError("open loops need an agent; none is bound to this session");
  }
  const sessionKey = options.runSessionKey?.trim() || options.agentSessionKey?.trim();
  return { agentId, ...(sessionKey ? { sessionKey } : {}) };
}

export function createOpenLoopsTool(options: OpenLoopsToolOptions = {}): AnyAgentTool {
  const clock = options.now ?? Date.now;
  return {
    label: "Open Loops",
    name: OPEN_LOOPS_TOOL_NAME,
    displaySummary: OPEN_LOOPS_TOOL_DISPLAY_SUMMARY,
    description: `Short list of the owner's commitments and follow-ups (who, what, by when, where it came from). add only after the owner agreed to track it; never add guesses. list shows open loops by due time (status, due_within_hours filter). update changes fields or links the reminder job. complete when the work is done; cancel when it no longer applies. Nudges are one-shot ${AUTOMATIONS_TOOL_NAME} jobs: add returns suggestedNudgeAt; complete/cancel return the reminder job to remove.`,
    parameters: OpenLoopsToolSchema,
    execute: async (_toolCallId, rawArgs) => {
      const params = asToolParamsRecord(rawArgs);
      const action = readToolStringParam(params, "action", { required: true });
      const scope = resolveScope(options);
      const now = clock();
      const env = options.env;
      try {
        if (action === "list") {
          const statusParam = readToolStringParam(params, "status") ?? "open";
          const status = OPEN_LOOP_LIST_STATUSES.find((entry) => entry === statusParam);
          if (!status) {
            throw new ToolInputError(`status must be one of ${OPEN_LOOP_LIST_STATUSES.join(", ")}`);
          }
          const dueWithinMs = readDueWithinMs(params);
          const loops = await listOpenLoops({
            agentId: scope.agentId,
            status,
            ...(dueWithinMs !== undefined ? { dueWithinMs } : {}),
            now,
            env,
          });
          return jsonResult({
            status: "ok",
            now: iso(now),
            count: loops.length,
            loops: loops.map((loop) => viewLoop(loop, now)),
          });
        }
        if (action === "add") {
          const due = readDue(params);
          const reminderJobId = readOptionalNullableString(params, "reminder_job_id");
          const who = readOptionalNullableString(params, "who");
          const loop = await addOpenLoop({
            agentId: scope.agentId,
            what: readToolStringParam(params, "what", { required: true }),
            source: readToolStringParam(params, "source", { required: true }),
            ...(who ? { who } : {}),
            ...(typeof due === "number" ? { dueAt: due } : {}),
            ...(reminderJobId ? { reminderJobId } : {}),
            ...(scope.sessionKey ? { sourceSessionKey: scope.sessionKey } : {}),
            now,
            env,
          });
          return jsonResult({
            status: "added",
            loop: viewLoop(loop, now),
            ...nudgeGuidance(loop, now),
          });
        }
        const id = readToolStringParam(params, "id", { required: true });
        if (action === "update") {
          const due = readDue(params);
          const loop = await updateOpenLoop({
            agentId: scope.agentId,
            id,
            what: readToolStringParam(params, "what"),
            source: readToolStringParam(params, "source"),
            who: readOptionalNullableString(params, "who"),
            reminderJobId: readOptionalNullableString(params, "reminder_job_id"),
            ...(due !== undefined ? { dueAt: due } : {}),
            now,
            env,
          });
          return jsonResult({
            status: "updated",
            loop: viewLoop(loop, now),
            ...nudgeGuidance(loop, now),
          });
        }
        if (action === "complete" || action === "cancel") {
          const closedStatus: Exclude<OpenLoopStatus, "open"> =
            action === "complete" ? "done" : "cancelled";
          const loop = await closeOpenLoop({
            agentId: scope.agentId,
            id,
            status: closedStatus,
            note: readToolStringParam(params, "note"),
            now,
            env,
          });
          return jsonResult({
            status: loop.status,
            loop: viewLoop(loop, now),
            ...(loop.reminderJobId
              ? {
                  nextAction: `Remove the pending reminder: ${AUTOMATIONS_TOOL_NAME} remove jobId ${loop.reminderJobId} (it may already have run).`,
                }
              : {}),
          });
        }
        throw new ToolInputError(`action must be one of ${OPEN_LOOP_ACTIONS.join(", ")}`);
      } catch (err) {
        if (err instanceof OpenLoopError) {
          throw new ToolInputError(err.message);
        }
        throw err;
      }
    },
  };
}
