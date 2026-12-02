/* @vitest-environment jsdom */

import { describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../api/gateway.ts";
import { setupSidebarTest } from "../test-helpers/app-sidebar-setup.ts";
import { createGatewayHarness, createSessions, mountSidebar } from "../test-helpers/app-sidebar.ts";

await import("./app-sidebar.tsx");

setupSidebarTest();

describe("AppSidebar signed-in account", () => {
  it("keeps the local identity and skips hosted requests in the Mac workspace", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("guildApp", {});
    vi.stubGlobal("fetch", fetch);
    try {
      const { sidebar } = await mountSidebar(
        createGatewayHarness({ instanceId: "self-instance" } as GatewayBrowserClient).gateway,
        createSessions("main", ["agent:main:main"]),
      );
      sidebar.connected = true;
      await sidebar.updateComplete;
      const card = () => sidebar.querySelector<HTMLButtonElement>(".sidebar-identity-card")!;
      expect(card().textContent).toContain("Owner");
      card().click();
      await sidebar.updateComplete;
      const menu = sidebar.querySelector<HTMLElement>(".sidebar-identity-menu")!;
      expect(menu.querySelector(".sidebar-identity-menu__name")?.textContent).toBe("Owner");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
