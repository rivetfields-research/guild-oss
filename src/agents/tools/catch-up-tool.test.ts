import { describe, expect, it, vi } from "vitest";
import {
  buildCatchUpDigest,
  createCatchUpTool,
  msUntilLocalMidnight,
  resolveCatchUpSince,
} from "./catch-up-tool.js";

const HOUR = 3_600_000;
// Thu 3 Dec 2026, 08:00 in Chicago (14:00 UTC).
const NOW = Date.parse("2026-12-03T14:00:00Z");
const SINCE = NOW - 16 * HOUR;
const TZ = "America/Chicago";

const links = {
  session: (key: string) => `https://guild.test/chat/${encodeURIComponent(key)}`,
  run: (jobId: string, runId?: string) =>
    `https://guild.test/automations?job=${jobId}${runId ? `&run=${runId}` : ""}`,
};

describe("buildCatchUpDigest", () => {
  it("groups worker sessions by outcome and skips the owner's own chats and old rows", () => {
    const digest = buildCatchUpDigest({
      sinceMs: SINCE,
      nowMs: NOW,
      timeZone: TZ,
      callerAgentId: "main",
      callerSessionKey: "agent:main:main",
      links,
      sources: {
        unavailable: [],
        sessions: [
          { key: "agent:main:main", agentId: "main", status: "done", updatedAt: NOW - HOUR },
          { key: "agent:main:other-chat", agentId: "main", status: "done", updatedAt: NOW - HOUR },
          {
            key: "agent:main:subagent:1",
            agentId: "main",
            parentSessionKey: "agent:main:main",
            label: "Inbox triage",
            status: "done",
            updatedAt: NOW - 2 * HOUR,
          },
          {
            key: "agent:researcher:main",
            agentId: "researcher",
            label: "Competitor scan",
            status: "done",
            lastMessagePreview: "Wrote the brief to briefs/river.md",
            updatedAt: NOW - 3 * HOUR,
          },
          { key: "agent:writer:main", agentId: "writer", status: "timeout", updatedAt: NOW - HOUR },
          { key: "agent:coder:main", agentId: "coder", status: "running", updatedAt: NOW - HOUR },
          { key: "agent:old:main", agentId: "old", status: "done", updatedAt: SINCE - HOUR },
          { key: "agent:main:cron:job-1:run:2", agentId: "main", kind: "cron", status: "done" },
        ],
      },
    });

    expect(digest.finished.workers.items.map((item) => item.sessionKey)).toEqual([
      "agent:main:subagent:1",
      "agent:researcher:main",
    ]);
    expect(digest.finished.workers.items[1]).toMatchObject({
      agentId: "researcher",
      title: "Competitor scan",
      lastMessage: "Wrote the brief to briefs/river.md",
      link: "https://guild.test/chat/agent%3Aresearcher%3Amain",
    });
    expect(digest.problems.failedWorkers.items).toEqual([
      expect.objectContaining({ agentId: "writer", status: "timeout" }),
    ]);
    expect(digest.stillRunning.items).toEqual([expect.objectContaining({ agentId: "coder" })]);
  });

  it("reports schedule runs, failures with their error, and late starts", () => {
    const slot = Date.parse("2026-12-03T13:00:00Z"); // 7:00 AM Chicago
    const digest = buildCatchUpDigest({
      sinceMs: SINCE,
      nowMs: NOW,
      timeZone: TZ,
      links,
      sources: {
        unavailable: [],
        cronRuns: [
          // Newest first, as cron.runs returns them with sortDir desc.
          {
            ts: slot + 2 * HOUR + 5 * 60_000,
            runAtMs: slot + 2 * HOUR,
            jobId: "brief",
            jobName: "Morning brief",
            runId: "r2",
            status: "ok",
            summary: "Sent the brief",
            nextRunAtMs: slot + 24 * HOUR,
          },
          {
            ts: NOW - 5 * HOUR,
            jobId: "sync",
            jobName: "CRM sync",
            runId: "r9",
            status: "error",
            error: "HubSpot token expired",
          },
          // Before the window: only used to know when "brief" was due.
          { ts: slot - 24 * HOUR, jobId: "brief", status: "ok", nextRunAtMs: slot },
        ],
      },
    });

    expect(digest.finished.schedules.items).toEqual([
      expect.objectContaining({
        job: "Morning brief",
        summary: "Sent the brief",
        link: "https://guild.test/automations?job=brief&run=r2",
      }),
    ]);
    expect(digest.problems.failedSchedules.items).toEqual([
      expect.objectContaining({ job: "CRM sync", error: "HubSpot token expired" }),
    ]);
    expect(digest.problems.lateSchedules.items).toEqual([
      expect.objectContaining({
        job: "Morning brief",
        scheduledFor: new Date(slot).toISOString(),
        late: "2 hours",
      }),
    ]);
  });

  it("does not call a manual run late", () => {
    const digest = buildCatchUpDigest({
      sinceMs: SINCE,
      nowMs: NOW,
      timeZone: TZ,
      sources: {
        unavailable: [],
        cronRuns: [
          { ts: NOW - HOUR, runAtMs: NOW - HOUR, jobId: "a", runId: "manual:1", status: "ok" },
          { ts: NOW - 20 * HOUR, jobId: "a", status: "ok", nextRunAtMs: NOW - 10 * HOUR },
        ],
      },
    });
    expect(digest.problems.lateSchedules.items).toEqual([]);
    expect(digest.finished.schedules.items).toHaveLength(1);
  });

  it("lists pending approvals and questions, and schedules due later today only", () => {
    const digest = buildCatchUpDigest({
      sinceMs: SINCE,
      nowMs: NOW,
      timeZone: TZ,
      links,
      sources: {
        unavailable: [{ source: "pending approvals (exec.approval.list)", reason: "denied" }],
        approvals: [
          {
            id: "ap-1",
            approvalKind: "setup change",
            request: {
              title: "Create worker researcher",
              command: "create agent researcher",
              agentId: "main",
              sessionKey: "agent:main:main",
            },
            createdAtMs: NOW - HOUR,
            expiresAtMs: NOW + 9 * 60_000,
          },
        ],
        questions: [
          {
            id: "q-1",
            status: "pending",
            agentId: "writer",
            sessionKey: "agent:writer:main",
            questions: [
              { questionId: "a", header: "Tone", question: "Formal or casual?", options: [] },
            ],
            createdAtMs: NOW - 2 * HOUR,
            expiresAtMs: NOW + HOUR,
          },
          { id: "q-2", status: "answered", questions: [{ question: "Done?" }], createdAtMs: 1 },
        ],
        cronJobs: [
          { id: "late", name: "Evening wrap", enabled: true, nextRunAtMs: NOW + 9 * HOUR },
          { id: "tomorrow", name: "Tomorrow", enabled: true, nextRunAtMs: NOW + 17 * HOUR },
          { id: "off", name: "Off", enabled: false, nextRunAtMs: NOW + HOUR },
          { id: "soon", name: "Standup notes", enabled: true, state: { nextRunAtMs: NOW + HOUR } },
        ],
      },
    });

    expect(digest.waitingOnOwner.approvals.items).toEqual([
      expect.objectContaining({
        id: "ap-1",
        kind: "setup change",
        what: "Create worker researcher",
        link: "https://guild.test/chat/agent%3Amain%3Amain",
      }),
    ]);
    expect(digest.waitingOnOwner.questions.items).toEqual([
      expect.objectContaining({ id: "q-1", question: "Formal or casual?", agentId: "writer" }),
    ]);
    // 8 AM Chicago: 17:00 is today, tomorrow's 01:00 is not.
    expect(digest.comingUpToday.items.map((item) => item.job)).toEqual([
      "Standup notes",
      "Evening wrap",
    ]);
    expect(digest.unavailable).toEqual([
      { source: "pending approvals (exec.approval.list)", reason: "denied" },
    ]);
  });

  it("caps long groups and says how many more there are", () => {
    const sessions = Array.from({ length: 30 }, (_, index) => ({
      key: `agent:w${index}:main`,
      agentId: `w${index}`,
      status: "done",
      updatedAt: NOW - HOUR,
    }));
    const digest = buildCatchUpDigest({
      sinceMs: SINCE,
      nowMs: NOW,
      timeZone: TZ,
      sources: { unavailable: [], sessions },
    });
    expect(digest.finished.workers.items).toHaveLength(25);
    expect(digest.finished.workers.more).toBe(5);
  });
});

describe("resolveCatchUpSince", () => {
  it("defaults to 24 hours and accepts hours or an ISO time", () => {
    expect(resolveCatchUpSince({}, NOW)).toBe(NOW - 24 * HOUR);
    expect(resolveCatchUpSince({ hours: 12 }, NOW)).toBe(NOW - 12 * HOUR);
    expect(resolveCatchUpSince({ since: "2026-12-02T18:00:00-06:00" }, NOW)).toBe(
      Date.parse("2026-12-03T00:00:00Z"),
    );
  });

  it("rejects bad input and clamps to a week", () => {
    expect(() => resolveCatchUpSince({ since: "yesterday-ish" }, NOW)).toThrow(/not a time/);
    expect(() => resolveCatchUpSince({ since: "2027-01-01T00:00:00Z" }, NOW)).toThrow(/future/);
    expect(() => resolveCatchUpSince({ since: "2026-12-01T00:00:00Z", hours: 3 }, NOW)).toThrow();
    expect(resolveCatchUpSince({ since: "2020-01-01T00:00:00Z" }, NOW)).toBe(NOW - 168 * HOUR);
  });
});

describe("msUntilLocalMidnight", () => {
  it("counts to the owner's midnight, not UTC's", () => {
    expect(msUntilLocalMidnight(NOW, TZ)).toBe(16 * HOUR);
    expect(msUntilLocalMidnight(NOW, "UTC")).toBe(10 * HOUR);
  });
});

describe("catch_up tool", () => {
  it("reads only list methods and reports sources it could not read", async () => {
    const calls: string[] = [];
    const callGateway = vi.fn(async ({ method }: { method: string }) => {
      calls.push(method);
      switch (method) {
        case "cron.runs":
          return { entries: [{ ts: NOW - HOUR, jobId: "j", jobName: "Digest", status: "ok" }] };
        case "cron.list":
          return { jobs: [] };
        case "exec.approval.list":
          throw new Error("missing scope: operator.approvals");
        case "question.list":
          return { questions: [] };
        default:
          return [];
      }
    });
    const sessionsListTool = {
      execute: vi.fn(async () => ({
        content: [],
        details: {
          sessions: [{ key: "agent:w:main", agentId: "w", status: "done", updatedAt: NOW - HOUR }],
        },
      })),
    };
    const tool = createCatchUpTool({
      sessionsListTool,
      callGateway: callGateway as never,
      agentId: "main",
      agentSessionKey: "agent:main:main",
      config: {},
      now: () => NOW,
    });

    const result = await tool.execute("call-1", { hours: 16 });
    const details = result.details as ReturnType<typeof buildCatchUpDigest>;

    expect(sessionsListTool.execute).toHaveBeenCalledWith(
      "catch_up:sessions",
      { activeMinutes: 16 * 60, limit: 100, includeLastMessage: true },
      undefined,
    );
    expect(calls.toSorted()).toEqual(
      [
        "cron.list",
        "cron.runs",
        "exec.approval.list",
        "openclaw.approval.list",
        "plugin.approval.list",
        "question.list",
      ].toSorted(),
    );
    expect(calls.every((method) => /\.(list|runs)$/.test(method))).toBe(true);
    expect(details.finished.workers.items).toEqual([expect.objectContaining({ agentId: "w" })]);
    expect(details.finished.schedules.items).toEqual([expect.objectContaining({ job: "Digest" })]);
    expect(details.unavailable).toEqual([
      {
        source: "pending approvals (exec.approval.list)",
        reason: "missing scope: operator.approvals",
      },
    ]);
  });

  it("says worker sessions are unavailable without sessions_list", async () => {
    const tool = createCatchUpTool({
      sessionsListTool: null,
      callGateway: (async () => ({})) as never,
      config: {},
      now: () => NOW,
    });
    const result = await tool.execute("call-2", {});
    const details = result.details as ReturnType<typeof buildCatchUpDigest>;
    expect(details.unavailable).toContainEqual({
      source: "worker sessions",
      reason: "sessions_list is not available to this agent",
    });
  });
});
