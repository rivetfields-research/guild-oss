import { describe, expect, it } from "vitest";
import {
  appendCronRunInspectionLink,
  normalizeDirectCronDeliveryPayloads,
} from "../cron/isolated-agent/delivery-payload-normalization.js";
import { appendCronUnattendedRunPreamble } from "../cron/isolated-agent/run-prepare-runtime.js";
import { buildCronCommandBody } from "../cron/run-prompt.js";
import { buildSourceLinksPromptSection, SOURCE_LINKS_RULE } from "./source-links-prompt.js";
import { buildAgentSystemPrompt } from "./system-prompt.js";

const BRIEFING = [
  "Daily AI & Defensive Cybersecurity Insights",
  "- New exploit kit targets VPN appliances ([vendor advisory](https://example.com/advisory/42))",
  "- Model card for a new open model: https://example.org/models/card?id=7#evals",
  "- Rumored acquisition of a SIEM vendor (unverified: only one blog post reports this) https://example.net/post",
].join("\n");

describe("source links rule", () => {
  it("asks for inline links, inline unverified notes, and links kept on delivery", () => {
    const section = buildSourceLinksPromptSection().join("\n");
    expect(section).toContain("## Sources");
    expect(section).toContain("every item links to the source it came from");
    expect(section).toContain("say so on that item");
    expect(section).toContain("not in a separate note or extra bullet");
    expect(section).toContain("keep every link as written");

    expect(SOURCE_LINKS_RULE).toContain("link every item to its source inline");
    expect(SOURCE_LINKS_RULE).toContain("unverified on that same item");
    expect(SOURCE_LINKS_RULE).toContain("keep every link");
  });

  it("is part of the full and minimal agent system prompts", () => {
    for (const promptMode of ["full", "minimal"] as const) {
      const prompt = buildAgentSystemPrompt({ workspaceDir: "/tmp/openclaw", promptMode });
      expect(prompt).toContain("## Sources");
      expect(prompt).toContain("every item links to the source it came from");
    }
  });

  it("is part of every unattended scheduled run", async () => {
    for (const externalHook of [false, true]) {
      expect(
        appendCronUnattendedRunPreamble("[cron:j Brief] Morning briefing", { externalHook }),
      ).toContain(SOURCE_LINKS_RULE);
    }
    const { commandBody } = await buildCronCommandBody({
      job: {
        id: "brief",
        name: "AI & Defensive Cybersecurity Insights",
        payload: { kind: "agentTurn", message: "Research today's news and send a briefing." },
      },
      cfg: {},
      message: "Research today's news and send a briefing.",
      baseSessionKey: "agent:main:cron:brief",
      formattedTime: "2026-12-03 08:00",
      timeLine: "Current time: 2026-12-03 08:00",
    });
    expect(commandBody).toContain(SOURCE_LINKS_RULE);
  });

  it("keeps a briefing's links intact through scheduled delivery", () => {
    const outcome = normalizeDirectCronDeliveryPayloads({
      deliveryPayloads: [{ text: BRIEFING }],
      outputText: BRIEFING,
    });
    expect(outcome.kind).toBe("deliver");
    if (outcome.kind !== "deliver") {
      return;
    }
    const delivered = appendCronRunInspectionLink(
      outcome.payload,
      "http://127.0.0.1:18789/cron/brief",
    );
    const text = delivered.map((payload) => payload.text ?? "").join("\n");
    expect(text).toContain("[vendor advisory](https://example.com/advisory/42)");
    expect(text).toContain("https://example.org/models/card?id=7#evals");
    expect(text).toContain(
      "(unverified: only one blog post reports this) https://example.net/post",
    );
  });
});
