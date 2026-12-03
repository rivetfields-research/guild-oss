// The bundled guild-help skill states facts about Guild for Mac; keep them tied to the code.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isPersistentSystemAgentOperation,
  parseSystemAgentOperation,
} from "../../system-agent/operations-parse.js";
import { parseSkillFrontmatter, resolveSkillManifestMetadata } from "./frontmatter.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const read = (relative: string) => readFileSync(path.join(repoRoot, relative), "utf8");
const skill = read("skills/guild-help/SKILL.md");

describe("guild-help bundled skill", () => {
  it("has valid frontmatter for macOS", () => {
    const frontmatter = parseSkillFrontmatter(skill);
    expect(frontmatter.name).toBe("guild-help");
    expect(frontmatter.description).toContain("troubleshoot");
    expect(resolveSkillManifestMetadata(frontmatter)?.os).toEqual(["darwin"]);
  });

  it("states the evidence-first rule", () => {
    expect(skill).toContain("Read the exact error text first");
    expect(skill).toContain("Never offer a string of guesses");
    expect(skill).toContain("say exactly what you found");
  });

  it("lists only openclaw messages that read without approval", () => {
    const line = skill
      .split("\n")
      .find((entry) => entry.includes("only reads and needs no approval"));
    const messages = [...(line ?? "").matchAll(/`([^`]+)`/g)]
      .map((match) => match[1])
      .filter((message) => message !== "openclaw");
    expect(messages).toEqual([
      "status",
      "health",
      "gateway status",
      "channels",
      "models",
      "agents",
      "plugins list",
      "audit",
    ]);
    for (const message of messages) {
      const operation = parseSystemAgentOperation(message);
      expect(operation.kind, message).not.toBe("none");
      expect(operation.kind, message).not.toMatch(/doctor|setup/);
      expect(isPersistentSystemAgentOperation(operation), message).toBe(false);
    }
  });

  it("names log files and errors that exist in the code", () => {
    const engineSetup = read("apps/guild-electron/engine-setup.mjs");
    expect(engineSetup).toContain('logDir: path.join(state, "logs")');
    expect(engineSetup).toContain('"gateway.out.log"');
    expect(engineSetup).toContain('"gateway.err.log"');
    expect(skill).toContain("~/Library/Application Support/Guild/");
    expect(skill).toContain("state/logs/gateway.out.log");

    expect(read("src/agents/tools/presence-tool-authority.ts")).toContain(
      "Gateway caller authority is no longer active.",
    );
    expect(read("apps/guild-electron/guild-menu.mjs")).toContain('"Accounts and Models…"');
    const desktopMain = read("apps/guild-electron/desktop-main.mjs");
    expect(desktopMain).toContain('"Allow Computer Control…"');
    expect(desktopMain).toContain('"Screen Recording"');
    expect(desktopMain).toContain('"Accessibility"');
  });
});
