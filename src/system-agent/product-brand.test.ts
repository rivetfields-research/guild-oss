import { describe, expect, it } from "vitest";
import { resolveThemeBranding } from "../../packages/gateway-protocol/src/theme.js";
import { SYSTEM_AGENT_GREETING_SYSTEM_PROMPT } from "./assistant-prompts.js";
import { CHIEF_OF_STAFF_WELCOME, PRODUCT_NAME } from "./product-brand.js";

describe("Chief of Staff product name", () => {
  it("is the Control UI's default brand", () => {
    expect(PRODUCT_NAME).toBe(resolveThemeBranding(undefined).brandName);
    expect(PRODUCT_NAME).toBe("Guild");
  });

  it("introduces itself as Guild's Chief of Staff, never as OpenClaw", () => {
    const identity = SYSTEM_AGENT_GREETING_SYSTEM_PROMPT.split("\n")[0];
    expect(identity).toBe(
      "You are Guild's Chief of Staff — caretaker of this machine's gateway, config, channels, and agents.",
    );
    expect(SYSTEM_AGENT_GREETING_SYSTEM_PROMPT).not.toContain("OpenClaw");
  });

  it("opens an empty chat with one welcome shared by the server and the Control UI", async () => {
    const { en } = await import("../../ui/src/i18n/locales/en.js");
    const custodian = en.custodian as { chief: { welcome: string } };
    expect(custodian.chief.welcome).toBe(CHIEF_OF_STAFF_WELCOME);
    expect(CHIEF_OF_STAFF_WELCOME).not.toContain("OpenClaw");
  });
});
