import { describe, expect, it } from "vitest";
import { fitsSystemAgentApprovalDescription } from "../infra/approval-presentation.js";
import { describeSystemAgentPersistentOperation } from "./operations-parse.js";

const root = "/Users/someone/Library/Application Support/Guild/workspace/agents";

function team(workspaceFor: (id: string) => string) {
  return {
    kind: "create-agents" as const,
    requesterAgentId: "main",
    agents: [
      ["scout", "Scout", "Research what's working on TikTok and hand creative briefs to Forge and Atlas."],
      ["forge", "Forge", "Make slideshows from Scout's research and send every slide to Lens for review."],
      ["lens", "Lens", "Check every slide for quality, readability and accuracy before it goes out."],
      ["atlas", "Atlas", "Plan the posting calendar and schedule approved posts with the owner's OK."],
    ].map(([agentId, name, purpose]) => ({ agentId, name, purpose, workspace: workspaceFor(agentId) })),
  };
}

describe("create-agents approval description", () => {
  it("names a shared workspace parent once so a four-worker team fits on one card", () => {
    const description = describeSystemAgentPersistentOperation(team((id) => `${root}/${id}`));
    expect(description.split("\n")[0]).toBe(
      `create 4 agents, requested by agent main, workspaces in ${JSON.stringify(root)}`,
    );
    for (const id of ["scout", "forge", "lens", "atlas"]) {
      expect(description).toMatch(new RegExp(`^- ${id} \\(".+"\\)\\. Purpose ".+", workspace "${id}"$`, "m"));
    }
    expect(fitsSystemAgentApprovalDescription(description)).toBe(true);
  });

  it("keeps full paths when workers live in different places", () => {
    const description = describeSystemAgentPersistentOperation(
      team((id) => (id === "atlas" ? "/srv/atlas" : `${root}/${id}`)),
    );
    expect(description.split("\n")[0]).toBe("create 4 agents, requested by agent main");
    expect(description).toContain('workspace "/srv/atlas"');
    expect(description).toContain(`workspace ${JSON.stringify(`${root}/scout`)}`);
  });
});
