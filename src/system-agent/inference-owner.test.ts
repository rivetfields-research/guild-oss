import { describe, expect, it } from "vitest";
import { resolveSystemAgentInferenceOwner } from "./inference-owner.js";

describe("Chief inference owner", () => {
  it("uses the Chief's shared defaults for an explicitly empty team", () => {
    expect(
      resolveSystemAgentInferenceOwner({ agents: { ownership: "explicit", entries: {} } }),
    ).toBe("openclaw");
  });

  it("retains explicit request ownership", () => {
    expect(
      resolveSystemAgentInferenceOwner({ agents: { ownership: "explicit", entries: {} } }, "ops"),
    ).toBe("ops");
  });

  it("still requires ownership for multiple workers", () => {
    expect(() =>
      resolveSystemAgentInferenceOwner({
        agents: { ownership: "explicit", entries: { alpha: {}, beta: {} } },
      }),
    ).toThrow();
  });
});
