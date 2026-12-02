import { describe, expect, it } from "vitest";
import { createCustodianMessage, isCustodianStartupMessage } from "./transcript.ts";

describe("Chief startup presentation", () => {
  it("hides old generated welcomes while retaining user text, actual questions, and failures", () => {
    const legacy =
      "Hi, I’m OpenClaw. Your configuration is valid. Your default agent is reimbursements.";
    expect(isCustodianStartupMessage(createCustodianMessage(1, "assistant", legacy))).toBe(true);
    expect(isCustodianStartupMessage(createCustodianMessage(2, "user", legacy))).toBe(false);
    expect(
      isCustodianStartupMessage(
        createCustodianMessage(
          3,
          "assistant",
          "I couldn’t connect to your spreadsheet. Please reconnect it.",
        ),
      ),
    ).toBe(false);
    expect(
      isCustodianStartupMessage(
        createCustodianMessage(4, "assistant", legacy, {
          id: "approve-worker",
          question: "Create this worker?",
          options: [{ label: "Create" }],
        }),
      ),
    ).toBe(false);
  });
});
