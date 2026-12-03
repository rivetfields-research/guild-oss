/**
 * Tells a scheduled run, in plain words, that it started well after its scheduled time.
 *
 * On a desktop install the Gateway only runs while the app is open, so a job due while the
 * Mac was off, asleep or without Guild running fires when Guild next starts (issue #28).
 */
import { resolveUserTimeFormat, resolveUserTimezone } from "../agents/date-time.js";
import { hasScheduledNextRunAtMs } from "./service/jobs-scheduling.js";

/** A run that starts this much after its slot is called late. */
export const CRON_LATE_START_THRESHOLD_MS = 10 * 60_000;

type LateStartConfig = { agents?: { defaults?: { userTimezone?: string } } };

function clock(ms: number, timeZone: string, use24Hour: boolean, withDay: boolean) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    ...(withDay ? { weekday: "short" as const } : {}),
    hour: use24Hour ? "2-digit" : "numeric",
    minute: "2-digit",
    hourCycle: use24Hour ? "h23" : "h12",
  }).format(new Date(ms));
}

function dayKey(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(ms));
}

/** "25 minutes", "1 hour", "3 hours", "2 hours 40 minutes". */
export function formatLateness(delayMs: number): string {
  const totalMinutes = Math.round(delayMs / 60_000);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (totalMinutes < 60) {
    return plural(totalMinutes, "minute");
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (minutes < 5) {
    return plural(hours, "hour");
  }
  if (minutes > 55) {
    return plural(hours + 1, "hour");
  }
  return `${plural(hours, "hour")} ${plural(minutes, "minute")}`;
}

/**
 * The prompt line for a late run, or undefined when the run is on time (or was started by
 * hand ahead of its slot). `scheduledAtMs` is the job's due slot, `job.state.nextRunAtMs`.
 */
export function formatCronLateStartLine(params: {
  scheduledAtMs: unknown;
  startedAtMs: number;
  cfg?: LateStartConfig;
  timeFormat?: "12" | "24";
}): string | undefined {
  const { scheduledAtMs, startedAtMs } = params;
  if (!hasScheduledNextRunAtMs(scheduledAtMs)) {
    return undefined;
  }
  const delayMs = startedAtMs - scheduledAtMs;
  if (!(delayMs > CRON_LATE_START_THRESHOLD_MS)) {
    return undefined;
  }
  const timeZone = resolveUserTimezone(params.cfg?.agents?.defaults?.userTimezone);
  const use24Hour = (params.timeFormat ?? resolveUserTimeFormat(undefined)) === "24";
  const otherDay = dayKey(scheduledAtMs, timeZone) !== dayKey(startedAtMs, timeZone);
  const due = clock(scheduledAtMs, timeZone, use24Hour, otherDay);
  const ran = clock(startedAtMs, timeZone, use24Hour, otherDay);
  return (
    `Late start: this run was scheduled for ${due} but started at ${ran}, ` +
    `${formatLateness(delayMs)} late, most likely because Guild wasn't running ` +
    `(or this computer was asleep) at ${due}. Say so plainly at the top of your reply.`
  );
}

/** The current-time block followed by the late-start line when the run is late. */
export function withCronLateStartLine(
  timeLine: string,
  params: { scheduledAtMs: unknown; startedAtMs: number; cfg?: LateStartConfig },
): string {
  const late = formatCronLateStartLine(params);
  return late ? `${timeLine}\n${late}` : timeLine;
}
