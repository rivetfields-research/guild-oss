import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentDatabaseAdmissionError,
  createAgentDatabaseInspectionRefusal,
} from "./agent-database-admission.js";

function refusalMessage(params: { pending?: boolean; cause?: unknown } = {}): string {
  return new AgentDatabaseAdmissionError(
    createAgentDatabaseInspectionRefusal({
      agentId: "main",
      paths: [],
      reason: "agent database inspection failed",
      ...params,
    }),
  ).message;
}

describe("agent database refusal wording (#81)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("never asks Guild users to run openclaw doctor", () => {
    vi.stubEnv("GUILD_DESKTOP", "1");
    const failed = refusalMessage();
    expect(failed).toContain("Sessions remain unavailable.");
    expect(failed).toContain("Quit and reopen Guild");
    const pending = refusalMessage({ pending: true });
    expect(pending).toContain("Guild is still preparing these chats.");
    const locked = refusalMessage({
      cause: Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }),
    });
    for (const message of [failed, pending, locked]) {
      expect(message).not.toMatch(/openclaw/iu);
    }
  });

  it("keeps the repair command for command-line installs", () => {
    vi.stubEnv("GUILD_DESKTOP", "");
    expect(refusalMessage()).toContain('run "openclaw doctor --fix"');
    expect(refusalMessage({ pending: true })).toContain('run "openclaw doctor --fix"');
  });
});
