import { afterEach, describe, expect, it } from "vitest";
import { closeOpenClawStateDatabaseAsync } from "../../state/openclaw-state-db.js";
import { withOpenClawTestState } from "../../test-utils/openclaw-test-state.js";
import { resolveCoreToolFactoryFamily } from "../core-tool-factory-descriptors.js";
import { isMutatingToolCall, isReplaySafeToolCall } from "../tool-mutation.js";
import { AUTOMATIONS_TOOL_NAME } from "./automations-tool-name.js";
import { createOpenLoopsTool, OPEN_LOOPS_TOOL_NAME } from "./open-loops-tool.js";

const now = Date.parse("2026-12-03T15:00:00Z");

afterEach(async () => {
  await closeOpenClawStateDatabaseAsync();
});

function makeTool(env: NodeJS.ProcessEnv, agentId = "main") {
  return createOpenLoopsTool({
    sessionAgentId: agentId,
    runSessionKey: `agent:${agentId}:main`,
    env,
    now: () => now,
  });
}

async function run(tool: ReturnType<typeof makeTool>, args: Record<string, unknown>) {
  const result = await tool.execute("call-1", args);
  return result.details as Record<string, any>;
}

describe("open_loops tool", () => {
  it("adds a loop with source session and suggests a one-shot nudge", async () => {
    await withOpenClawTestState({ label: "open-loops-tool-add" }, async ({ env }) => {
      const tool = makeTool(env);
      const added = await run(tool, {
        action: "add",
        what: "Send the Q4 deck",
        who: "Sam",
        due: "2026-12-05T17:00:00-05:00",
        source: "chat",
      });
      expect(added.status).toBe("added");
      expect(added.loop).toMatchObject({
        what: "Send the Q4 deck",
        who: "Sam",
        due: "2026-12-05T22:00:00.000Z",
        overdue: false,
        source: "chat",
        status: "open",
      });
      expect(added.suggestedNudgeAt).toBe("2026-12-04T22:00:00.000Z");
      expect(added.nextAction).toContain(AUTOMATIONS_TOOL_NAME);
      expect(added.nextAction).toContain('kind:"at"');
      expect(added.nextAction).toContain(added.loop.id);

      const linked = await run(tool, {
        action: "update",
        id: added.loop.id,
        reminder_job_id: "job-42",
      });
      expect(linked.loop.reminderJobId).toBe("job-42");
      expect(linked.nextAction).toBeUndefined();
    });
  });

  it("lists open loops, filters due soon, and closes with reminder cleanup", async () => {
    await withOpenClawTestState({ label: "open-loops-tool-flow" }, async ({ env }) => {
      const tool = makeTool(env);
      const overdue = await run(tool, {
        action: "add",
        what: "Reply to the auditor",
        due: "2026-12-02T12:00:00Z",
        source: "email from Dana",
        reminder_job_id: "job-7",
      });
      expect(overdue.loop.overdue).toBe(true);
      expect(overdue.suggestedNudgeAt).toBeUndefined();
      await run(tool, { action: "add", what: "Book offsite", source: "chat" });
      await run(tool, {
        action: "add",
        what: "Quarterly review",
        due: "2026-12-20",
        source: "chat",
      });

      const all = await run(tool, { action: "list" });
      expect(all.count).toBe(3);
      expect(all.loops.map((loop: { what: string }) => loop.what)).toEqual([
        "Reply to the auditor",
        "Quarterly review",
        "Book offsite",
      ]);
      const soon = await run(tool, { action: "list", due_within_hours: 48 });
      expect(soon.loops.map((loop: { what: string }) => loop.what)).toEqual([
        "Reply to the auditor",
      ]);

      const done = await run(tool, { action: "complete", id: overdue.loop.id, note: "replied" });
      expect(done.status).toBe("done");
      expect(done.loop.closeNote).toBe("replied");
      expect(done.nextAction).toContain(`${AUTOMATIONS_TOOL_NAME} remove jobId job-7`);
      expect((await run(tool, { action: "list" })).count).toBe(2);
      expect((await run(tool, { action: "list", status: "done" })).count).toBe(1);

      const cancelled = await run(tool, {
        action: "cancel",
        id: all.loops[2].id,
      });
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.nextAction).toBeUndefined();
    });
  });

  it("keeps loops per agent and reports bad input as tool input errors", async () => {
    await withOpenClawTestState({ label: "open-loops-tool-errors" }, async ({ env }) => {
      const chief = makeTool(env, "main");
      const worker = makeTool(env, "research");
      const added = await run(chief, { action: "add", what: "A", source: "chat" });
      expect((await run(worker, { action: "list" })).count).toBe(0);
      await expect(run(worker, { action: "complete", id: added.loop.id })).rejects.toThrow(
        /No open loop/u,
      );
      await expect(run(chief, { action: "add", what: "A" })).rejects.toThrow("source required");
      await expect(
        run(chief, { action: "add", what: "A", source: "chat", due: "next Friday" }),
      ).rejects.toThrow(/ISO 8601/u);
      await expect(run(chief, { action: "list", status: "later" })).rejects.toThrow(/status/u);
      await expect(run(chief, { action: "archive", id: added.loop.id })).rejects.toThrow(/action/u);
      await expect(
        createOpenLoopsTool({ env }).execute("call-1", { action: "list" }),
      ).rejects.toThrow(/agent/u);
    });
  });

  it("is a registered core tool whose list action is read-only", () => {
    expect(resolveCoreToolFactoryFamily(OPEN_LOOPS_TOOL_NAME)).toBe("openclaw");
    expect(isMutatingToolCall(OPEN_LOOPS_TOOL_NAME, { action: "list" })).toBe(false);
    expect(isReplaySafeToolCall(OPEN_LOOPS_TOOL_NAME, { action: "list" })).toBe(true);
    expect(isMutatingToolCall(OPEN_LOOPS_TOOL_NAME, { action: "add" })).toBe(true);
    expect(isMutatingToolCall(OPEN_LOOPS_TOOL_NAME, { action: "complete" })).toBe(true);
  });
});
