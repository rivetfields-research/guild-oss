import { describe, expect, it, vi } from "vitest";
import { buildNewAgentWelcome } from "./new-agent-welcome.js";

describe("buildNewAgentWelcome", () => {
  it("asks for one worker's job and preserves approval without a catalog of examples", async () => {
    const noteAssistantMessage = vi.fn();

    const welcome = await buildNewAgentWelcome({ engine: { noteAssistantMessage } });
    expect(welcome).toContain("one worker");
    expect(welcome).not.toContain("A small team");
    expect(welcome.split("\n")).toHaveLength(1);
    expect(welcome).toContain("approval");
    expect(noteAssistantMessage).toHaveBeenCalledWith(welcome);
    expect(noteAssistantMessage).toHaveBeenCalledOnce();
  });
});
