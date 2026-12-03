import { describe, expect, it } from "vitest";
import { GUILD_REPAIR_HINT, toGuildUserText } from "./guild-user-wording.js";

const guild = { GUILD_DESKTOP: "1" };

describe("toGuildUserText", () => {
  it("replaces the plugin availability repair command", () => {
    const text =
      'Plugin "box" is unavailable: configured plugin payload verification failed (missing-package-dir): Install dir is missing: <plugin-install>. Run `openclaw doctor --fix`.';
    expect(toGuildUserText(text, guild)).toBe(
      `Plugin "box" is unavailable: configured plugin payload verification failed (missing-package-dir): Install dir is missing: <plugin-install>. ${GUILD_REPAIR_HINT}`,
    );
  });

  it("replaces a 'stop the Gateway and run' clause after a semicolon", () => {
    const text =
      "invalid cron.add params: invalid persisted session row requires repair for agent:main:dashboard:abc; stop the Gateway and run openclaw doctor --fix";
    expect(toGuildUserText(text, guild)).toBe(
      `invalid cron.add params: invalid persisted session row requires repair for agent:main:dashboard:abc. ${GUILD_REPAIR_HINT}`,
    );
  });

  it("keeps sentences that follow and adds the hint only once", () => {
    const text =
      "Config needs migration. Run `openclaw doctor --fix`, then restart. Then run openclaw doctor again. Other detail stays.";
    expect(toGuildUserText(text, guild)).toBe(
      `Config needs migration. ${GUILD_REPAIR_HINT} Other detail stays.`,
    );
  });

  it("handles a message that is only the instruction", () => {
    expect(toGuildUserText("Run `openclaw doctor --fix`.", guild)).toBe(GUILD_REPAIR_HINT);
  });

  it("leaves text unchanged outside the Guild app", () => {
    const text = "Run `openclaw doctor --fix`.";
    expect(toGuildUserText(text, {})).toBe(text);
  });

  it("leaves text without a doctor instruction unchanged", () => {
    const text = 'Browser profile "guild" is not running.';
    expect(toGuildUserText(text, guild)).toBe(text);
  });

  it("never mentions the openclaw command in Guild", () => {
    const samples = [
      "Legacy device auth requires migration; stop the Gateway and run `openclaw doctor --fix`.",
      "Could not repair OpenClaw host links: Error: boom. Run openclaw doctor --fix.",
      "Legacy session entry state requires migration; stop the Gateway and run openclaw doctor --fix.",
    ];
    for (const sample of samples) {
      expect(toGuildUserText(sample, guild)).not.toContain("openclaw doctor");
    }
  });
});
