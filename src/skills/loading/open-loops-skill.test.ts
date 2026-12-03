// The bundled open-loops skill drives the open_loops tool; keep its words tied to the tool.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUTOMATIONS_TOOL_NAME } from "../../agents/tools/automations-tool-name.js";
import { createOpenLoopsTool, OPEN_LOOPS_TOOL_NAME } from "../../agents/tools/open-loops-tool.js";
import { parseSkillFrontmatter, resolveSkillManifestMetadata } from "./frontmatter.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const skill = readFileSync(path.join(repoRoot, "skills/open-loops/SKILL.md"), "utf8");
const schema = createOpenLoopsTool().parameters as {
  properties: Record<string, { enum?: string[]; anyOf?: unknown[] }>;
};

describe("open-loops bundled skill", () => {
  it("has valid frontmatter that triggers on commitments and briefings", () => {
    const frontmatter = parseSkillFrontmatter(skill);
    expect(frontmatter.name).toBe("open-loops");
    expect(frontmatter.description).toContain("commitments");
    expect(frontmatter.description).toContain("morning briefing");
    expect(resolveSkillManifestMetadata(frontmatter)?.emoji).toBe("📌");
  });

  it("says to ask before tracking and only for clear commitments", () => {
    expect(skill).toContain("Always ask before tracking.");
    expect(skill).toContain("Add it only after a yes.");
    expect(skill).toContain("Offer only for a clear commitment");
    expect(skill).toContain("Never add loops in a scheduled or unattended run");
  });

  it("names only tools, actions and parameters that exist", () => {
    expect(skill).toContain(`\`${OPEN_LOOPS_TOOL_NAME}\``);
    expect(skill).toContain(`\`${AUTOMATIONS_TOOL_NAME}\``);
    const actions = schema.properties.action?.enum ?? [];
    const named = [...skill.matchAll(/`(add|list|update|complete|cancel|remove)`/gu)].map(
      (match) => match[1],
    );
    for (const action of named.filter((entry) => entry !== "remove")) {
      expect(actions).toContain(action);
    }
    for (const param of [
      "what",
      "who",
      "due",
      "source",
      "reminder_job_id",
      "due_within_hours",
      "note",
    ]) {
      expect(schema.properties, param).toHaveProperty(param);
    }
    expect(skill).toContain("`due_within_hours: 48`");
    expect(skill).toContain("`suggestedNudgeAt`");
  });

  it("covers nudges, showing the list, closing, and the morning briefing", () => {
    expect(skill).toContain("## Nudges");
    expect(skill).toContain('{kind:"at", at:<suggestedNudgeAt>}');
    expect(skill).toContain("## Showing the list");
    expect(skill).toContain("## Closing loops");
    expect(skill).toContain("## Morning briefing and catch-up");
  });
});
