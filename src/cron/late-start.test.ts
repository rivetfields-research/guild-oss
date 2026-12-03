import { describe, expect, it } from "vitest";
import { formatCronLateStartLine, formatLateness, withCronLateStartLine } from "./late-start.js";

const cfg = { agents: { defaults: { userTimezone: "America/New_York" } } };
// 8:00 AM in New York on Dec 3 2026 (EST, UTC-5).
const eight = Date.parse("2026-12-03T13:00:00Z");
const minutes = (n: number) => n * 60_000;

describe("formatCronLateStartLine", () => {
  it("says when, how late and why in the user's time zone", () => {
    expect(
      formatCronLateStartLine({
        scheduledAtMs: eight,
        startedAtMs: eight + minutes(182),
        cfg,
        timeFormat: "12",
      }),
    ).toBe(
      "Late start: this run was scheduled for 8:00 AM but started at 11:02 AM, 3 hours late, " +
        "most likely because Guild wasn't running (or this computer was asleep) at 8:00 AM. " +
        "Say so plainly at the top of your reply.",
    );
  });

  it("stays quiet for on-time, slightly late, hand-started and unscheduled runs", () => {
    const base = { cfg, timeFormat: "12" as const };
    expect(formatCronLateStartLine({ ...base, scheduledAtMs: eight, startedAtMs: eight })).toBe(
      undefined,
    );
    expect(
      formatCronLateStartLine({ ...base, scheduledAtMs: eight, startedAtMs: eight + minutes(10) }),
    ).toBe(undefined);
    expect(
      formatCronLateStartLine({ ...base, scheduledAtMs: eight + minutes(60), startedAtMs: eight }),
    ).toBe(undefined);
    expect(formatCronLateStartLine({ ...base, scheduledAtMs: undefined, startedAtMs: eight })).toBe(
      undefined,
    );
    expect(formatCronLateStartLine({ ...base, scheduledAtMs: 0, startedAtMs: eight })).toBe(
      undefined,
    );
  });

  it("names the day when the run slipped past midnight", () => {
    const line = formatCronLateStartLine({
      scheduledAtMs: eight,
      startedAtMs: eight + minutes(24 * 60 + 30),
      cfg,
      timeFormat: "24",
    });
    expect(line).toContain(
      "scheduled for Thu 08:00 but started at Fri 08:30, 24 hours 30 minutes late",
    );
  });

  it("appends to the current-time block only when late", () => {
    const timeLine = "Current time: x (UTC)\nReference UTC: 2026-12-03 13:00 UTC";
    expect(withCronLateStartLine(timeLine, { scheduledAtMs: eight, startedAtMs: eight, cfg })).toBe(
      timeLine,
    );
    expect(
      withCronLateStartLine(timeLine, {
        scheduledAtMs: eight,
        startedAtMs: eight + minutes(45),
        cfg,
      }),
    ).toMatch(/^Current time: x \(UTC\)\nReference UTC: .+\nLate start: .+45 minutes late/);
  });
});

describe("formatLateness", () => {
  it("rounds to words a person would use", () => {
    expect(formatLateness(minutes(1))).toBe("1 minute");
    expect(formatLateness(minutes(25))).toBe("25 minutes");
    expect(formatLateness(minutes(60))).toBe("1 hour");
    expect(formatLateness(minutes(182))).toBe("3 hours");
    expect(formatLateness(minutes(160))).toBe("2 hours 40 minutes");
    expect(formatLateness(minutes(178))).toBe("3 hours");
  });
});

describe("buildCronCommandBody", () => {
  it("adds the late-start line after the current time for a late scheduled run", async () => {
    const { buildCronCommandBody } = await import("./run-prompt.js");
    const job = {
      id: "brief",
      name: "Morning briefing",
      payload: { kind: "agentTurn", message: "Brief me" },
      state: { nextRunAtMs: eight },
    } as unknown as Parameters<typeof buildCronCommandBody>[0]["job"];
    const build = (startedAtMs?: number) =>
      buildCronCommandBody({
        job,
        cfg: cfg as never,
        message: "Brief me",
        baseSessionKey: "agent:main:cron:brief",
        formattedTime: "now",
        timeLine: "Current time: now (America/New_York)",
        startedAtMs,
      });
    const late = (await build(eight + minutes(182))).commandBody;
    expect(late).toContain(
      "Current time: now (America/New_York)\nLate start: this run was scheduled for",
    );
    expect(late).toContain("3 hours late");
    expect((await build(eight + minutes(2))).commandBody).not.toContain("Late start");
    expect((await build()).commandBody).not.toContain("Late start");
  });
});
