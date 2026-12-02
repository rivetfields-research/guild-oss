import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import "../../test-helpers/load-styles.ts";
import "../../styles/agents.css";
import { mountSolid } from "../../test-helpers/solid-render.tsx";
import { fileToAvatarDataUrl } from "./avatar-image.ts";
import { WorkerIdentityPresets } from "./identity-presets.tsx";

it("shows a compact catalog and permits a choice", async () => {
  const container = document.createElement("div");
  container.style.cssText =
    "width:min(480px,100%);box-sizing:border-box;padding:24px;background:var(--bg);color:var(--text)";
  document.body.append(container);
  const onSelect = vi.fn();
  const mounted = mountSolid(WorkerIdentityPresets, { disabled: false, onSelect }, container);
  try {
    const button = page.getByRole("button", { name: "Use Sage name and avatar", exact: true });
    expect(container.querySelectorAll("svg")).toHaveLength(6);
    expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth);
    await button.click();
    expect(onSelect).toHaveBeenCalledWith("Sage", expect.any(File));
    const converted = await fileToAvatarDataUrl(onSelect.mock.calls[0]![1]);
    expect(converted.ok).toBe(true);
    await page.elementLocator(container).screenshot({
      path: "../../../.vitest/attachments/worker-identity.png",
    });
  } finally {
    mounted.dispose();
    container.remove();
  }
});
