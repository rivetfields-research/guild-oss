/**
 * Aggregate summaries for a run of consecutive tool calls, e.g.
 * "Ran 13 commands, read 6 files, edited 9 files, created a file".
 */

import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { Value } from "typebox/value";
import {
  AgentActivityItemSchema,
  type AgentActivityItem,
} from "../../../../packages/gateway-protocol/src/schema/logs-chat.js";
import { summarizeAgentActivity } from "../../../../src/agents/agent-activity-presentation.js";
import { t } from "../../i18n/index.ts";
import { formatDurationCompact } from "../format-duration.ts";

export function readPreparedActivity(message: unknown): AgentActivityItem[] {
  const activity = asOptionalRecord(message)?.activity;
  return Array.isArray(activity)
    ? activity.filter((item): item is AgentActivityItem =>
        Value.Check(AgentActivityItemSchema, item),
      )
    : [];
}

type ToolGroupOptions = {
  /** Calls of launches that opened a session in its own right, not a subagent. */
  ownSessionLaunches?: ReadonlySet<string>;
};

export function describeToolGroup(
  items: readonly AgentActivityItem[],
  options: ToolGroupOptions = {},
) {
  const summary = summarizeAgentActivity(items, options);
  const label = Object.entries(summary.counts)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) =>
      t(`chat.toolCards.activity.${kind}${count === 1 ? "One" : "Many"}`, { count: String(count) }),
    )
    .join(" · ");
  const outcomes = Object.entries(summary.outcomes)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => ({
      kind,
      label: t(
        kind === "skipped" ? "chat.toolCards.skippedCount" : `chat.toolCards.activity.${kind}`,
        {
          count: String(count),
        },
      ),
    }));
  return { total: summary.total, label, outcomes };
}

export function summarizeToolGroup(
  items: readonly AgentActivityItem[],
  options: ToolGroupOptions & { includeInlineOutcomes?: boolean } = {},
): string {
  const summary = describeToolGroup(items, options);
  return (
    [
      summary.label,
      ...summary.outcomes
        .filter(
          ({ kind }) =>
            options.includeInlineOutcomes !== false || (kind !== "failed" && kind !== "skipped"),
        )
        .map(({ label }) => label),
    ]
      .filter(Boolean)
      .join(" · ") || t("chat.toolCards.rawDetails")
  );
}

const SKILL_FILE_RE = /(?:^|[\\/])skills[\\/]([\w.-]+)[\\/]SKILL\.md$/i;
const CODE_SKILL_READ_RE = /skills\.read\(\s*["'`]([\w.-]+)["'`]/g;
const CODE_AGENT_ID_RE = /\bagentId\s*:\s*["'`]([\w.-]+)["'`]/g;
// sessions_send names its worker by session key: "agent:<id>:…".
const CODE_SESSION_KEY_RE = /\bsessionKey\s*:\s*["'`]agent:([\w.-]+):/g;
const SESSION_KEY_AGENT_RE = /^agent:([\w.-]+):/;

// Worker display names ("Trend Scout"), kept current by the agent roster. Ids are the fallback.
const workerNames = new Map<string, string>();

export function rememberWorkerNames(agents: readonly { id: string; name?: string | null }[]) {
  workerNames.clear();
  for (const agent of agents) {
    const name = agent.name?.trim();
    if (name) {
      workerNames.set(agent.id, name);
    }
  }
}

function workerLabel(agentId: string) {
  return (
    workerNames.get(agentId) ??
    agentId
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ")
  );
}

/**
 * The skills a run of tool calls used and the workers it handed work to, read from
 * the calls' own arguments: a read of skills/<name>/SKILL.md (or code mode's
 * skills.read("<name>")) and a launch with an agentId. Calls stay listed underneath.
 */
export function describeTeamWork(cards: readonly { name: string; args?: unknown }[]): {
  skills: string[];
  workers: string[];
} {
  const skills = new Set<string>();
  const workers = new Set<string>();
  for (const card of cards) {
    const args = asOptionalRecord(card.args);
    if (!args) {
      continue;
    }
    const path =
      typeof args.path === "string"
        ? args.path
        : typeof args.file_path === "string"
          ? args.file_path
          : "";
    const skill = path ? SKILL_FILE_RE.exec(path.trim())?.[1] : undefined;
    if (skill) {
      skills.add(skill);
    }
    if (typeof args.agentId === "string" && card.name === "sessions_spawn") {
      workers.add(args.agentId);
    }
    if (typeof args.sessionKey === "string" && card.name === "sessions_send") {
      const agentId = SESSION_KEY_AGENT_RE.exec(args.sessionKey)?.[1];
      if (agentId && agentId !== "main") {
        workers.add(agentId);
      }
    }
    if (typeof args.code === "string") {
      for (const match of args.code.matchAll(CODE_SKILL_READ_RE)) {
        skills.add(match[1]!);
      }
      if (args.code.includes("sessions_spawn")) {
        for (const match of args.code.matchAll(CODE_AGENT_ID_RE)) {
          workers.add(match[1]!);
        }
      }
      if (args.code.includes("sessions_send")) {
        for (const match of args.code.matchAll(CODE_SESSION_KEY_RE)) {
          if (match[1] !== "main") {
            workers.add(match[1]!);
          }
        }
      }
    }
  }
  return { skills: [...skills], workers: [...workers] };
}

/** "Used slideshow · Scout, Forge" when a run used a skill or workers; otherwise null. */
export function summarizeTeamWork(
  cards: readonly { name: string; args?: unknown; details?: unknown }[],
): string | null {
  const { skills, workers } = describeTeamWork(cards);
  if (skills.length === 0 && workers.length === 0) {
    return null;
  }
  const names = workers.map(workerLabel).join(", ");
  const usage = names ? summarizeTeamWorkUsage(cards) : null;
  const withUsage = (label: string) => (usage ? `${label} · ${usage}` : label);
  if (skills.length === 0) {
    return withUsage(t("chat.toolCards.activity.workedWith", { workers: names }));
  }
  const used = t("chat.toolCards.activity.usedSkills", { skills: skills.join(", ") });
  return names ? withUsage(`${used} · ${names}`) : used;
}

const HAND_OFF_TOOLS = new Set(["sessions_send", "sessions_spawn"]);

/** "$0.04"; "<$0.01" keeps a tiny priced run visible without four decimals. */
function formatTaskCost(costUsd: number): string {
  return costUsd < 0.01 ? "<$0.01" : `$${costUsd.toFixed(2)}`;
}

/**
 * "2m 10s · $0.04": the worker time and cost a run's hand-offs reported in their
 * results (`details.usage`). Cost appears only when a provider priced it; null when
 * no hand-off reported either.
 */
function summarizeTeamWorkUsage(
  cards: readonly { name: string; details?: unknown }[],
): string | null {
  let durationMs: number | undefined;
  let costUsd: number | undefined;
  for (const card of cards) {
    if (!HAND_OFF_TOOLS.has(card.name)) {
      continue;
    }
    const usage = asOptionalRecord(asOptionalRecord(card.details)?.usage);
    const duration = usage?.durationMs;
    if (typeof duration === "number" && Number.isFinite(duration) && duration >= 0) {
      durationMs = (durationMs ?? 0) + duration;
    }
    const cost = usage?.costUsd;
    if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) {
      costUsd = (costUsd ?? 0) + cost;
    }
  }
  const parts = [
    durationMs === undefined ? undefined : formatDurationCompact(durationMs),
    costUsd === undefined ? undefined : formatTaskCost(costUsd),
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}
