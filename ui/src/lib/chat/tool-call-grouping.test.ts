import { describe, expect, it } from "vitest";
import {
  rememberWorkerNames,
  summarizeTeamWork,
  summarizeToolGroup,
} from "./tool-call-grouping.ts";

type ToolGroupSummaryInput = Parameters<typeof summarizeToolGroup>[0][number];

describe("summarizeToolGroup", () => {
  const prepared = (
    itemId: string,
    title: string,
    extra: Partial<ToolGroupSummaryInput> = {},
  ): ToolGroupSummaryInput => ({
    itemId,
    title,
    kind: "tool",
    phase: "end",
    status: "completed",
    ...extra,
  });

  it("counts launched subagents apart from the launcher's other operations", () => {
    const launches = ["story", "puzzle", "cafe"].map((id) =>
      prepared(`tool:${id}`, "Sub-agent", { name: "sessions_spawn", toolCallId: id }),
    );
    expect(
      summarizeToolGroup([prepared("search", "Find notes", { name: "custom_tool" }), ...launches]),
    ).toBe("1 other operation · 3 subagents");
    expect(summarizeToolGroup(launches.slice(0, 1))).toBe("1 subagent");
    // A launch that opened a session in its own right is not a subagent.
    expect(summarizeToolGroup(launches, { ownSessionLaunches: new Set(["story"]) })).toBe(
      "1 other operation · 2 subagents",
    );
    // A refused launch started no subagent.
    const refused = prepared("tool:refused", "Sub-agent", {
      name: "sessions_spawn",
      toolCallId: "refused",
      status: "failed",
    });
    expect(summarizeToolGroup([...launches, refused])).toBe(
      "1 other operation · 3 subagents · 1 failed",
    );
  });

  it("replaces running state with the same operation's outcome without counting suppressed siblings", () => {
    expect(
      summarizeToolGroup([
        prepared("tool:call", "Inspect", { toolCallId: "call", status: "running", phase: "start" }),
        prepared("tool:call", "Inspect", { toolCallId: "call", status: "failed" }),
        prepared("command:call", "Command", { toolCallId: "call", suppressChannelProgress: true }),
      ]),
    ).toBe("1 other operation · 1 failed");
  });

  it("keeps failure, approval, skipped, and unknown outcomes while quiet work stays out", () => {
    expect(
      summarizeToolGroup([
        prepared("quiet", "Wait", { hideFromChannelProgress: true }),
        prepared("failure", "Check process", { status: "failed" }),
        prepared("approval", "Write report", { status: "blocked" }),
        prepared("steering", "Read context", { status: "skipped" }),
        prepared("unknown", "Outcome unknown", { status: undefined }),
      ]),
    ).toBe("4 other operations · 1 failed · 1 blocked · 1 skipped · 1 unknown");
  });

  it("keeps the diagnostic disclosure label when all prepared work is quiet", () => {
    expect(summarizeToolGroup([])).toBe(
      summarizeToolGroup([prepared("quiet", "Wait", { hideFromChannelProgress: true })]),
    );
    expect(summarizeToolGroup([])).not.toBe("");
  });
});

describe("summarizeTeamWork", () => {
  it("names the skill and the workers a run used", () => {
    expect(
      summarizeTeamWork([
        { name: "read", args: { path: "/app/skills/slideshow/SKILL.md" } },
        { name: "exec", args: { code: "text(await skills.read('slideshow'))" } },
        {
          name: "exec",
          args: {
            code: "const [spawn] = await catalog.search('sessions_spawn'); await spawn({agentId:'forge'}); await spawn({ agentId: \"lens\" })",
          },
        },
        { name: "sessions_spawn", args: { agentId: "atlas" } },
      ]),
    ).toBe("Used slideshow · Forge, Lens, Atlas");
  });

  it("falls back to the counted summary when no skill or worker was used", () => {
    expect(
      summarizeTeamWork([
        { name: "read", args: { path: "notes.md" } },
        { name: "exec", args: { command: "ls" } },
      ]),
    ).toBeNull();
    expect(summarizeTeamWork([{ name: "sessions_spawn", args: { agentId: "scout" } }])).toBe(
      "Worked with Scout",
    );
  });

  it("names workers reached through sessions_send by their roster name", () => {
    rememberWorkerNames([{ id: "scout", name: "Trend Scout" }]);
    try {
      expect(
        summarizeTeamWork([
          {
            name: "exec",
            args: {
              code: "const [t] = await catalog.search('sessions_send'); await t({sessionKey:'agent:scout:subagent:1', message:'hi'})",
            },
          },
          { name: "sessions_send", args: { sessionKey: "agent:slide-forge:main" } },
          { name: "sessions_send", args: { sessionKey: "agent:main:main" } },
        ]),
      ).toBe("Worked with Trend Scout, Slide Forge");
    } finally {
      rememberWorkerNames([]);
    }
  });
});

describe("summarizeTeamWork usage", () => {
  it("adds the hand-off's time and cost to the activity line", () => {
    expect(
      summarizeTeamWork([
        {
          name: "sessions_send",
          args: { sessionKey: "agent:scout:main" },
          details: {
            status: "ok",
            usage: { worker: "Scout", durationMs: 130_000, costUsd: 0.0412 },
          },
        },
      ]),
    ).toBe("Worked with Scout · 2m 10s · $0.04");
  });

  it("sums several hand-offs and shows time alone when nothing was priced", () => {
    expect(
      summarizeTeamWork([
        { name: "sessions_spawn", args: { agentId: "scout" } },
        { name: "sessions_send", details: { usage: { durationMs: 60_000, costUsd: 0 } } },
        { name: "sessions_send", details: { usage: { durationMs: 10_000 } } },
        { name: "exec", details: { usage: { durationMs: 99_000, costUsd: 5 } } },
      ]),
    ).toBe("Worked with Scout · 1m 10s");
    expect(
      summarizeTeamWork([
        {
          name: "sessions_spawn",
          args: { agentId: "scout" },
          details: { usage: { costUsd: 0.004 } },
        },
      ]),
    ).toBe("Worked with Scout · <$0.01");
  });

  it("keeps the line unchanged when no hand-off reported usage", () => {
    expect(
      summarizeTeamWork([
        { name: "sessions_spawn", args: { agentId: "scout" }, details: { status: "accepted" } },
      ]),
    ).toBe("Worked with Scout");
  });
});
