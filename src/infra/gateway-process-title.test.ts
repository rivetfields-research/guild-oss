import { describe, expect, it } from "vitest";
import { resolveGatewayProcessTitle } from "./gateway-process-title.js";

describe("resolveGatewayProcessTitle", () => {
  it("shows the engine as guild-engine inside the Guild app (#63)", () => {
    expect(resolveGatewayProcessTitle({ GUILD_DESKTOP: "1" })).toBe("guild-engine");
  });

  it("keeps openclaw-gateway for command-line installs", () => {
    expect(resolveGatewayProcessTitle({})).toBe("openclaw-gateway");
    expect(resolveGatewayProcessTitle({ GUILD_DESKTOP: "0" })).toBe("openclaw-gateway");
  });
});
