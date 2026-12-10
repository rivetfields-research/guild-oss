import { describe, expect, it } from "vitest";
import { GUILD_REPAIR_HINT, GUILD_SETTINGS_HINT, toGuildUserText } from "./guild-user-wording.js";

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

  it("replaces other engine commands with Guild's Settings", () => {
    const text =
      "Inference is unavailable. Run `openclaw onboard` and complete a live model check.";
    expect(toGuildUserText(text, guild)).toBe(`Inference is unavailable. ${GUILD_SETTINGS_HINT}`);
  });

  it("names Guild instead of the engine", () => {
    expect(
      toGuildUserText(
        "The configured CLI runtime cannot enforce OpenClaw's tool restrictions.",
        guild,
      ),
    ).toBe("The configured CLI runtime cannot enforce Guild's tool restrictions.");
    expect(
      toGuildUserText(
        "Could not repair OpenClaw host links: Error: boom. Run openclaw doctor --fix.",
        guild,
      ),
    ).toBe(`Could not repair Guild host links: Error: boom. ${GUILD_REPAIR_HINT}`);
  });

  it("keeps identifiers that only contain the engine name", () => {
    const text = "Saved to ~/.openclaw/openclaw.json by OpenClawKit.";
    expect(toGuildUserText(text, guild)).toBe(text);
  });

  it("leaves other commands and the engine name alone outside the Guild app", () => {
    const text = "OpenClaw needs a model. Run `openclaw onboard`.";
    expect(toGuildUserText(text, {})).toBe(text);
  });
});
