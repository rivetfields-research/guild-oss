import { describe, expect, it } from "vitest";
import { SessionCanonicalKeyMigrationRequiredError } from "../../config/sessions/session-canonical-key-error.js";
import { formatCronCreatorSessionError } from "./cron-input-validation.js";

const damagedRow = () =>
  new SessionCanonicalKeyMigrationRequiredError(
    "invalid persisted session row requires repair for agent:main:dashboard:abc",
  );

describe("formatCronCreatorSessionError", () => {
  it("tells Guild users to make the schedule from a new chat instead of running a CLI repair", () => {
    const error = damagedRow();
    const message = formatCronCreatorSessionError(error, error.message, { GUILD_DESKTOP: "1" });
    expect(message).toContain("Start a new chat");
    expect(message).not.toContain("openclaw");
  });

  it("recognizes the error after a worker hands it back as a plain Error", () => {
    const original = damagedRow();
    const plain = new Error(original.message);
    expect(
      formatCronCreatorSessionError(plain, plain.message, { GUILD_DESKTOP: "1" }),
    ).not.toContain("openclaw");
  });

  it("keeps the engine's own wording outside Guild", () => {
    const error = damagedRow();
    expect(formatCronCreatorSessionError(error, error.message, {})).toBe(error.message);
  });

  it("passes other errors through unchanged", () => {
    const error = new Error("delivery channel is not configured");
    expect(formatCronCreatorSessionError(error, error.message, { GUILD_DESKTOP: "1" })).toBe(
      error.message,
    );
  });
});
