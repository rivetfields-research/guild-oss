/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { waitForSolid } from "../../test-helpers/solid-settle.ts";
import type { AppUpdateState } from "./app-updates.ts";
import { GuildUpdates } from "./guild-updates.tsx";

const local = vi.hoisted(() => ({ page: true }));
vi.mock(import("./app-updates.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  isLocalPage: () => local.page,
}));

afterEach(() => {
  cleanupSolid();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** The Mac app's bridge into its workspace window, as workspace-preload.cjs passes it. */
function stubMacApp(state: AppUpdateState["state"] = "current") {
  const check = vi.fn();
  vi.stubGlobal("guildApp", {
    updates: {
      state: async () => ({ state, version: "0.6.3" }),
      check,
      restart: () => {},
      onChange: () => () => {},
    },
  });
  return check;
}

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  mountSolid(() => <GuildUpdates />, { container });
  await waitForSolid(() => expect(container.textContent).toContain("Guild app"));
  return container;
}

describe("Settings → Updates in the Mac app", () => {
  it("hides the check when the build has no update source", async () => {
    stubMacApp("unavailable");
    const container = await mount();
    await waitForSolid(() => expect(container.textContent).toContain("Automatic updates are off."));
    expect(container.querySelector("button")).toBeNull();
  });

  it("opens the configured releases page from the check control", async () => {
    const check = stubMacApp("releases");
    const container = await mount();
    await waitForSolid(() =>
      expect(container.textContent).toContain("Check GitHub for new releases."),
    );
    container.querySelector("button")?.click();
    expect(check).toHaveBeenCalledOnce();
  });

  it("explains what keeps running after Quit", async () => {
    local.page = true;
    stubMacApp();
    const container = await mount();
    expect(container.textContent).toContain("After you quit");
    expect(container.textContent).toContain(
      "The local engine keeps running so Guild opens quickly next time.",
    );
  });

  it("says nothing about it in a Guild Cloud workspace", async () => {
    local.page = false;
    stubMacApp();
    const container = await mount();
    expect(container.textContent).not.toContain("After you quit");
  });
});
