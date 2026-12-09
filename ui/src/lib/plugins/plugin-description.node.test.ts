// @vitest-environment node

import { describe, expect, it } from "vitest";
import { presentPluginText } from "./plugin-description.ts";

describe("presentPluginText (#81)", () => {
  it("drops a leading engine name from bundled plugin descriptions", () => {
    expect(presentPluginText("OpenClaw Brave Search provider plugin for web search.")).toBe(
      "Brave Search provider plugin for web search.",
    );
    expect(presentPluginText("OpenClaw ClickClack channel plugin.")).toBe(
      "ClickClack channel plugin.",
    );
  });

  it("names the product for other mentions", () => {
    expect(presentPluginText("Manage OpenClaw's dedicated browser (Chrome/Chromium)")).toBe(
      "Manage Guild's dedicated browser (Chrome/Chromium)",
    );
    expect(presentPluginText("Advertise the local OpenClaw gateway over Bonjour/mDNS.")).toBe(
      "Advertise the local Guild gateway over Bonjour/mDNS.",
    );
  });

  it("leaves other text, identifiers and engine-named builds unchanged", () => {
    expect(presentPluginText(undefined)).toBeUndefined();
    expect(presentPluginText("Slack channel plugin.")).toBe("Slack channel plugin.");
    expect(presentPluginText("Uses OpenClawKit resources.")).toBe("Uses OpenClawKit resources.");
    expect(presentPluginText("OpenClaw Baseten provider plugin.", "OpenClaw")).toBe(
      "OpenClaw Baseten provider plugin.",
    );
  });
});
