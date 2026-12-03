import { afterEach, describe, expect, it } from "vitest";
import { closeOpenClawStateDatabaseAsync } from "../state/openclaw-state-db.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import {
  addOpenLoop,
  closeOpenLoop,
  getOpenLoop,
  listOpenLoops,
  OpenLoopError,
  parseOpenLoopDue,
  suggestOpenLoopNudgeAt,
  updateOpenLoop,
} from "./open-loops-store.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const now = Date.parse("2026-12-03T15:00:00Z");

afterEach(async () => {
  await closeOpenClawStateDatabaseAsync();
});

describe("open loops store", () => {
  it("adds, lists by due time, and survives a reopen", async () => {
    await withOpenClawTestState({ label: "open-loops-add" }, async ({ env }) => {
      const later = await addOpenLoop({
        agentId: "main",
        what: "Send the Q4 deck",
        who: "Sam",
        dueAt: now + 3 * DAY,
        source: "chat",
        sourceSessionKey: "agent:main:main",
        now,
        env,
      });
      const undated = await addOpenLoop({
        agentId: "main",
        what: "Book the offsite venue",
        source: "email from Priya",
        now: now + 1,
        env,
      });
      const sooner = await addOpenLoop({
        agentId: "main",
        what: "Follow up with Sam",
        dueAt: now + DAY,
        source: "chat",
        now: now + 2,
        env,
      });
      expect(later).toMatchObject({
        version: 1,
        agentId: "main",
        status: "open",
        who: "Sam",
        sourceSessionKey: "agent:main:main",
      });
      expect(later.id).toMatch(/^loop_[a-f0-9]{10}$/u);

      await closeOpenClawStateDatabaseAsync();
      const listed = await listOpenLoops({ agentId: "main", now, env });
      expect(listed.map((loop) => loop.id)).toEqual([sooner.id, later.id, undated.id]);
      expect(await getOpenLoop({ agentId: "main", id: later.id, env })).toEqual(later);
    });
  });

  it("keeps each agent's list separate", async () => {
    await withOpenClawTestState({ label: "open-loops-agents" }, async ({ env }) => {
      const mine = await addOpenLoop({ agentId: "main", what: "A", source: "chat", env });
      await addOpenLoop({ agentId: "research", what: "B", source: "chat", env });
      expect((await listOpenLoops({ agentId: "main", env })).map((loop) => loop.id)).toEqual([
        mine.id,
      ]);
      expect(await getOpenLoop({ agentId: "research", id: mine.id, env })).toBeUndefined();
    });
  });

  it("filters to loops due soon, overdue included and undated left out", async () => {
    await withOpenClawTestState({ label: "open-loops-due" }, async ({ env }) => {
      const overdue = await addOpenLoop({
        agentId: "main",
        what: "Overdue",
        dueAt: now - HOUR,
        source: "chat",
        env,
      });
      const soon = await addOpenLoop({
        agentId: "main",
        what: "Soon",
        dueAt: now + 10 * HOUR,
        source: "chat",
        env,
      });
      await addOpenLoop({
        agentId: "main",
        what: "Far",
        dueAt: now + 9 * DAY,
        source: "chat",
        env,
      });
      await addOpenLoop({ agentId: "main", what: "Undated", source: "chat", env });
      const due = await listOpenLoops({ agentId: "main", dueWithinMs: DAY, now, env });
      expect(due.map((loop) => loop.id)).toEqual([overdue.id, soon.id]);
    });
  });

  it("updates fields, clears with null, and refuses closed loops", async () => {
    await withOpenClawTestState({ label: "open-loops-update" }, async ({ env }) => {
      const loop = await addOpenLoop({
        agentId: "main",
        what: "Send deck",
        who: "Sam",
        dueAt: now + DAY,
        source: "chat",
        now,
        env,
      });
      const updated = await updateOpenLoop({
        agentId: "main",
        id: loop.id,
        what: "Send revised deck",
        who: null,
        dueAt: now + 2 * DAY,
        reminderJobId: "job-1",
        now: now + 5,
        env,
      });
      expect(updated).toMatchObject({
        what: "Send revised deck",
        dueAt: now + 2 * DAY,
        reminderJobId: "job-1",
        updatedAt: now + 5,
        createdAt: now,
      });
      expect(updated.who).toBeUndefined();

      const cleared = await updateOpenLoop({ agentId: "main", id: loop.id, dueAt: null, env });
      expect(cleared.dueAt).toBeUndefined();

      await closeOpenLoop({ agentId: "main", id: loop.id, status: "done", env });
      await expect(
        updateOpenLoop({ agentId: "main", id: loop.id, what: "x", env }),
      ).rejects.toBeInstanceOf(OpenLoopError);
      await expect(
        updateOpenLoop({ agentId: "main", id: "loop_missing", what: "x", env }),
      ).rejects.toThrow(/No open loop/u);
    });
  });

  it("closes loops, keeps them listable by status, and closing twice is a no-op", async () => {
    await withOpenClawTestState({ label: "open-loops-close" }, async ({ env }) => {
      const done = await addOpenLoop({ agentId: "main", what: "Done one", source: "chat", env });
      const dropped = await addOpenLoop({ agentId: "main", what: "Dropped", source: "chat", env });
      const closed = await closeOpenLoop({
        agentId: "main",
        id: done.id,
        status: "done",
        note: "sent Dec 4",
        now,
        env,
      });
      expect(closed).toMatchObject({ status: "done", closedAt: now, closeNote: "sent Dec 4" });
      await closeOpenLoop({ agentId: "main", id: dropped.id, status: "cancelled", env });
      const again = await closeOpenLoop({
        agentId: "main",
        id: done.id,
        status: "cancelled",
        now: now + 1,
        env,
      });
      expect(again.status).toBe("done");

      expect(await listOpenLoops({ agentId: "main", env })).toEqual([]);
      expect(
        (await listOpenLoops({ agentId: "main", status: "done", env })).map((l) => l.id),
      ).toEqual([done.id]);
      expect(await listOpenLoops({ agentId: "main", status: "all", env })).toHaveLength(2);
    });
  });

  it("rejects empty or oversized text", async () => {
    await withOpenClawTestState({ label: "open-loops-validate" }, async ({ env }) => {
      await expect(
        addOpenLoop({ agentId: "main", what: " ", source: "chat", env }),
      ).rejects.toThrow("what is required");
      await expect(addOpenLoop({ agentId: "main", what: "x", source: "", env })).rejects.toThrow(
        "source is required",
      );
      await expect(
        addOpenLoop({ agentId: "main", what: "x".repeat(501), source: "chat", env }),
      ).rejects.toThrow("at most 500");
    });
  });
});

describe("open loop due times and nudges", () => {
  it("parses ISO date-times and bare dates", () => {
    expect(parseOpenLoopDue("2026-12-04T17:00:00-05:00")).toBe(Date.parse("2026-12-04T22:00:00Z"));
    expect(parseOpenLoopDue("2026-12-04")).toBe(Date.parse("2026-12-04T12:00:00Z"));
    expect(() => parseOpenLoopDue("next Friday")).toThrow(OpenLoopError);
  });

  it("nudges a day ahead, else an hour ahead, else not at all", () => {
    expect(suggestOpenLoopNudgeAt(now + 3 * DAY, now)).toBe(now + 2 * DAY);
    expect(suggestOpenLoopNudgeAt(now + 5 * HOUR, now)).toBe(now + 4 * HOUR);
    expect(suggestOpenLoopNudgeAt(now + 30 * 60_000, now)).toBeUndefined();
    expect(suggestOpenLoopNudgeAt(now - HOUR, now)).toBeUndefined();
  });
});
