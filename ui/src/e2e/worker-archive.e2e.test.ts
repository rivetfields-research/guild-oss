import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { expect, it } from "vitest";
import type { AgentsListResult } from "../api/types.ts";
import { createControlUiE2eArtifactDir } from "../test-helpers/control-ui-e2e-artifacts.ts";
import { takeControlUiScreenshotFrame } from "../test-helpers/control-ui-e2e-screenshot.ts";
import { installMockGateway } from "../test-helpers/control-ui-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({ name: "Worker archive", startServerBeforeBrowser: true });
const agentId = "archive-probe";
const archivedAt = 1_799_999_999_000;
const roster = (archived = false): AgentsListResult => ({
  defaultId: "main",
  mainKey: "main",
  scope: "per-sender",
  agents: [
    { id: "main", name: "Chief of Staff", model: { primary: "openai/gpt-4.1" } },
    {
      id: agentId,
      name: "Research worker",
      model: { primary: "openai/gpt-4.1" },
      ...(archived ? { archivedAt } : {}),
    },
  ],
});
const config = {
  agents: {
    entries: { main: { model: "openai/gpt-4.1" }, [agentId]: { model: "openai/gpt-4.1" } },
  },
};
const configResponse = {
  config,
  sourceConfig: config,
  runtimeConfig: config,
  hash: "synthetic-archive",
  raw: JSON.stringify(config),
  issues: [],
  valid: true,
};
const models = [{ id: "gpt-4.1", provider: "openai", name: "GPT-4.1" }];

async function capture(
  page: Page,
  surface: Locator,
  content: Locator[],
  dir: string,
  filename: string,
) {
  const frame = await takeControlUiScreenshotFrame(page, surface, content, {
    animations: "disabled",
  });
  await writeFile(path.join(dir, filename), frame.png);
}

suite.define(() => {
  it("explains archive, reports busy refusal, and restores the retained worker from Archived", async () => {
    const proof = createControlUiE2eArtifactDir("worker-archive-after");
    await suite.withPage(
      { locale: "en-US", serviceWorkers: "block", viewport: { width: 1280, height: 900 } },
      async ({ page }) => {
        const gateway = await installMockGateway(page, {
          agentModel: "openai/gpt-4.1",
          models,
          featureMethods: ["agents.archive", "agents.restore"],
          methodResponses: {
            "agents.list": roster(),
            "config.get": configResponse,
            "agents.archive": {
              __mockError: {
                code: "UNAVAILABLE",
                message: "Worker has queued work. Finish or cancel it before archiving.",
              },
            },
            "agents.restore": { ok: true, agentId },
          },
        });
        await page.goto(`${suite.server.baseUrl}settings/agents/${agentId}/overview`);
        const management = page.locator("openclaw-agents-page");
        const archive = management.getByRole("button", { name: "Archive worker", exact: true });
        await archive.waitFor();
        await capture(page, management, [archive], proof, "management-active.png");
        await archive.click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText(/Identity, instructions, workspace, history/).waitFor();
        expect(await dialog.textContent()).toContain("a busy worker is left unchanged");
        expect(await dialog.textContent()).toContain(
          "Restore does not unarchive conversations, sign in or refresh credentials",
        );
        await capture(
          page,
          dialog,
          [dialog.getByRole("button", { name: "Archive worker", exact: true })],
          proof,
          "archive-confirmation.png",
        );
        await dialog.getByRole("button", { name: "Archive worker", exact: true }).click();
        await management
          .getByRole("alert")
          .getByText(/Worker has queued work/)
          .waitFor();
        expect(
          await management.getByRole("button", { name: "Restore worker", exact: true }).count(),
        ).toBe(0);
        const refused = await gateway.waitForRequest("agents.archive");
        expect(refused.params).toEqual({ agentId });

        await gateway.setMethodResponse("agents.archive", { ok: true, agentId, archivedAt });
        await gateway.setMethodResponse("agents.list", roster(true));
        await archive.click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Archive worker", exact: true })
          .click();
        const restore = management.getByRole("button", { name: "Restore worker", exact: true });
        await restore.waitFor();
        await management.getByText(/This worker is archived/).waitFor();
        await capture(
          page,
          management,
          [restore, management.getByText(/This worker is archived/)],
          proof,
          "management-archived.png",
        );
        const listRequests = await gateway.getRequests("agents.list");
        expect(
          listRequests.every(
            (request) =>
              request.params &&
              typeof request.params === "object" &&
              "archived" in request.params &&
              request.params.archived === "all",
          ),
        ).toBe(true);

        await page.goto(`${suite.server.baseUrl}agents`);
        const team = page.locator("openclaw-agents-home-page");
        await team.getByRole("radio", { name: "Archived", exact: true }).check();
        const card = team.locator(`[data-agent-id="${agentId}"]`);
        await card.getByRole("link", { name: "Browse history", exact: true }).waitFor();
        expect(await team.locator('[data-agent-id="main"]').count()).toBe(0);
        await capture(
          page,
          team,
          [card.getByRole("button", { name: "Restore Research worker" })],
          proof,
          "team-archived.png",
        );
        await card.getByRole("link", { name: "Browse history", exact: true }).click();
        await gateway.waitForRequest("sessions.list", { match: { agentId, archived: "all" } });
        expect(new URL(page.url()).pathname).toContain("sessions");
        expect(await gateway.getRequests("chat.history")).toHaveLength(0);
        await page.goto(`${suite.server.baseUrl}agents`);
        await team.getByRole("radio", { name: "Archived", exact: true }).check();
        await card.getByRole("button", { name: "Restore Research worker" }).waitFor();
        await gateway.setMethodResponse("agents.list", roster());
        await card.getByRole("button", { name: "Restore Research worker" }).click();
        const restored = await gateway.waitForRequest("agents.restore");
        expect(restored.params).toEqual({ agentId });
        await team
          .getByRole("status")
          .getByText(/Worker restored/)
          .waitFor();
        await team.getByRole("radio", { name: "Active", exact: true }).check();
        await team.locator(`[data-agent-id="${agentId}"]`).waitFor();
        const defaultArchive = team
          .locator('[data-agent-id="main"]')
          .getByRole("button", { name: "Archive Chief of Staff" });
        expect(await defaultArchive.isDisabled()).toBe(true);
        expect(await defaultArchive.getAttribute("title")).toBe(
          "Set a different default worker before archiving this one",
        );
        await capture(page, team, [defaultArchive], proof, "team-restored.png");
        await page.goto(`${suite.server.baseUrl}settings/agents/main/overview`);
        const defaultManagementArchive = management.getByRole("button", {
          name: "Archive worker",
          exact: true,
        });
        await defaultManagementArchive.waitFor();
        expect(await defaultManagementArchive.isDisabled()).toBe(true);
        expect(await defaultManagementArchive.getAttribute("title")).toBe(
          "Set a different default worker before archiving this one",
        );
        expect(await gateway.getRequests("agents.create")).toHaveLength(0);
        expect(await gateway.getRequests("agents.delete")).toHaveLength(0);
        expect(await gateway.getRequests("chat.send")).toHaveLength(0);
        expect(await gateway.getRequests("models.auth.refresh")).toHaveLength(0);
      },
    );
  });

  it("keeps archived-worker history readable across reload and blocks the composer without changing worker", async () => {
    const proof = createControlUiE2eArtifactDir("worker-archive-history");
    await suite.withPage(
      { locale: "en-US", serviceWorkers: "block", viewport: { width: 1280, height: 900 } },
      async ({ page }) => {
        const sessionKey = `agent:${agentId}:webchat:11111111-2222-4333-8444-555555555555`;
        const gateway = await installMockGateway(page, {
          sessionKey,
          sessions: [
            {
              key: sessionKey,
              sessionId: "11111111-2222-4333-8444-555555555555",
              kind: "direct",
              updatedAt: 1_799_999_000_000,
              model: "gpt-4.1",
              modelProvider: "openai",
            },
          ],
          assistantAgentId: agentId,
          assistantName: "Research worker",
          agentModel: "openai/gpt-4.1",
          models,
          featureMethods: ["agents.archive", "agents.restore"],
          historyMessages: [
            {
              role: "assistant",
              content: [{ type: "text", text: "Synthetic research result: blue." }],
              timestamp: 1_799_999_000_000,
            },
          ],
          methodResponses: { "agents.list": roster(true), "config.get": configResponse },
        });
        await page.goto(`${suite.server.baseUrl}agents`);
        const team = page.locator("openclaw-agents-home-page");
        await team.getByRole("radio", { name: "Archived", exact: true }).check();
        await team
          .locator(`[data-agent-id="${agentId}"]`)
          .getByRole("link", { name: "Read history", exact: true })
          .click();
        const history = page.getByText("Synthetic research result: blue.", { exact: true });
        const notice = page.getByText(/This worker is archived. You can read its history/);
        await history.waitFor();
        await notice.waitFor();
        expect((await gateway.waitForRequest("chat.startup")).params).toMatchObject({ sessionKey });
        const composer = page.locator(".agent-chat__composer-combobox textarea");
        expect(await composer.isDisabled()).toBe(true);
        expect(await page.locator(".chat-send-btn--talk-mode").count()).toBe(0);
        await capture(
          page,
          page.locator(".chat").first(),
          [history, notice],
          proof,
          "archived-history.png",
        );
        await page.reload();
        await history.waitFor();
        await notice.waitFor();
        expect((await gateway.waitForRequest("chat.startup")).params).toMatchObject({ sessionKey });
        expect(await composer.isDisabled()).toBe(true);
        expect(new URL(page.url()).pathname).toContain(agentId);
        expect(await gateway.getRequests("chat.send")).toHaveLength(0);
      },
    );
  });
});
