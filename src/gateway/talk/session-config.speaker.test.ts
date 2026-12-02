import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../../test/helpers/temp-dir.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  buildRealtimeInstructions,
  resolveTalkRealtimeProviderInstructions,
  resolveTalkRealtimeSpeakerInstructions,
} from "./session-config.js";

const tempDirs = useAutoCleanupTempDirTracker(afterEach);
const guildSoul = [
  "<!-- guild:identity -->",
  "You are the Chief of Staff in Guild, the owner's private workspace on their Mac.",
  "Never introduce yourself as ChatGPT, Claude or an AI assistant from another company; you are Guild's Chief of Staff.",
  "<!-- /guild:identity -->",
  "",
].join("\n");

describe("realtime Talk session instructions", () => {
  it("speak as the agent that owns the session, with its persona file", async () => {
    const workspace = tempDirs.make("openclaw-talk-speaker-");
    await fs.writeFile(path.join(workspace, "SOUL.md"), guildSoul);
    const config: OpenClawConfig = {
      agents: {
        defaults: { workspace },
        entries: { main: { name: "Chief of Staff", identity: { name: "Chief of Staff" } } },
      },
    };
    const provider = await resolveTalkRealtimeProviderInstructions({
      config,
      agentId: "main",
      sessionKey: "agent:main:main",
      warn: () => {},
    });
    // What the realtime provider receives (the browser Talk session path).
    const instructions = buildRealtimeInstructions(provider);
    expect(instructions).toContain(
      "You are Chief of Staff. When you introduce yourself or are asked who you are, answer as Chief of Staff, never as the underlying model or its maker's assistant (for example ChatGPT or Claude).",
    );
    expect(instructions).toContain("You are the Chief of Staff in Guild");
    expect(instructions).not.toContain("OpenClaw's realtime voice interface");
    // The speaker comes before the agent framing and profile files.
    expect(provider.indexOf("You are Chief of Staff.")).toBe(0);
    // Substantive turns go to the agent, as in agent-proxy voice (shared consult policy).
    expect(instructions).toContain("Call openclaw_agent_consult before every substantive answer.");
  });

  it("uses a worker's own name, and adds nothing for an agent without one", () => {
    const config: OpenClawConfig = {
      agents: { entries: { main: {}, stoney: { name: "Stoney" } } },
    };
    expect(resolveTalkRealtimeSpeakerInstructions(config, "stoney")).toMatch(/^You are Stoney\./);
    expect(resolveTalkRealtimeSpeakerInstructions(config, "main")).toBeUndefined();
  });
});
