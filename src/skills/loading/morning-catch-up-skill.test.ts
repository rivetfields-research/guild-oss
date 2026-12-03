// The bundled morning-catch-up skill (#35): it parses, it is listed, and it names real tools.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { withEnvAsync } from "../../test-utils/env.js";
import { parseSkillFrontmatter } from "./frontmatter.js";
import { loadWorkspaceSkills } from "./workspace-skill-loader.js";
import { buildSkillSnapshot } from "./workspace-skill-prompt.js";

vi.mock("./plugin-skills.js", () => ({
  resolvePluginSkillRoots: () => [],
}));

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const bundledSkillsDir = path.join(repoRoot, "skills");
const skill = readFileSync(path.join(bundledSkillsDir, "morning-catch-up/SKILL.md"), "utf8");
const tempRoot = mkdtempSync(path.join(os.tmpdir(), "guild-morning-catch-up-"));

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("morning-catch-up bundled skill", () => {
  it("has valid frontmatter that fires on the owner's words", () => {
    const frontmatter = parseSkillFrontmatter(skill);
    expect(frontmatter.name).toBe("morning-catch-up");
    expect(frontmatter.description).toContain("what did I miss");
    expect(frontmatter.description).toContain("catch me up");
  });

  it("is loaded from the bundled skills and listed in the agent's skill prompt", async () => {
    const workspaceDir = path.join(tempRoot, "workspace");
    const options = {
      bundledSkillsDir,
      managedSkillsDir: path.join(tempRoot, "managed"),
      pluginSkillsDir: path.join(tempRoot, "plugins"),
    };
    await withEnvAsync({ HOME: tempRoot }, async () => {
      const entry = loadWorkspaceSkills(workspaceDir, options).find(
        (candidate) => candidate.skill.name === "morning-catch-up",
      );
      expect(entry?.skill.description).toContain("catch me up");
      const { prompt } = await buildSkillSnapshot(workspaceDir, options);
      expect(prompt).toContain("morning-catch-up");
    });
  });

  it("states the writing rules", () => {
    expect(skill).toContain("leave out any section that is empty");
    expect(skill).toContain("Every item linked");
    expect(skill).toContain("Never make up a URL");
    expect(skill).toContain("Nothing invented");
    expect(skill).toContain("Couldn't check");
  });

  it("names tools that exist", () => {
    const read = (relative: string) => readFileSync(path.join(repoRoot, relative), "utf8");
    expect(skill).toContain("`catch_up`");
    expect(read("src/agents/tools/catch-up-tool.ts")).toContain(
      'export const CATCH_UP_TOOL_NAME = "catch_up";',
    );
    expect(skill).toContain("`automations`");
    expect(read("src/agents/tools/automations-tool-name.ts")).toContain(
      'AUTOMATIONS_TOOL_NAME = "automations"',
    );
    expect(skill).toContain("`sessions_list` with `activeMinutes`");
  });

  it("offers the daily schedule instead of creating one unasked", () => {
    expect(skill).toContain("offering to send it every morning at 8:00 AM");
    expect(skill).toContain("If they say yes");
    expect(skill).toContain("`0 8 * * *`");
  });
});
