import { expect, it } from "vitest";
import {
  controlUiBundledSettingsStorageKey,
  controlUiSessionUrl,
  installMockGateway,
  startControlUiE2eServer,
} from "../test-helpers/control-ui-e2e.ts";
import { createControlUiTeamScaleFixture } from "../test-helpers/control-ui-team-scale-fixture.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";

const suite = createControlUiE2eSuite({
  name: "Sidebar Worker chats header",
  startServer: () => startControlUiE2eServer(undefined, { source: true }),
});

suite.define(() => {
  // #32: the owner picker wraps under "Worker chats"; the header must grow, not overlap the first row.
  it("keeps the owner picker above the first worker row", async () => {
    const fixture = createControlUiTeamScaleFixture({ baseUrl: suite.server.baseUrl });
    await suite.withPage(
      { serviceWorkers: "block", viewport: { width: 1280, height: 800 } },
      async ({ page, context }) => {
        await context.addInitScript(
          ({ key }) => {
            localStorage.setItem(key, JSON.stringify({ sidebarAgentsMode: "roster" }));
          },
          { key: controlUiBundledSettingsStorageKey(suite.server.baseUrl) },
        );
        await installMockGateway(page, fixture.scenario);
        await page.goto(
          controlUiSessionUrl(suite.server.baseUrl, fixture.selectedSessionKey, "chat"),
        );
        const owner = page.locator(".sidebar--unified .sidebar-session-toolbar__owner");
        const firstGroup = page.locator(".sidebar--unified .sidebar-agent-roster__group").first();
        await owner.locator(".sidebar-session-owner-filter").waitFor();
        await firstGroup.waitFor();
        const ownerBox = await owner.boundingBox();
        const header = await page.locator(".sidebar--unified .sidebar-session-toolbar").boundingBox();
        const groupBox = await firstGroup.boundingBox();
        expect(ownerBox && header && groupBox).toBeTruthy();
        expect(header!.y + header!.height).toBeGreaterThanOrEqual(ownerBox!.y + ownerBox!.height);
        expect(groupBox!.y).toBeGreaterThanOrEqual(ownerBox!.y + ownerBox!.height);
      },
    );
  });
});
