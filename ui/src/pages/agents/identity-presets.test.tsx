import { describe, expect, it, vi } from "vitest";
import { mountSolid } from "../../test-helpers/solid-render.tsx";
import { createAgentViewTestProps } from "./agents-view.test-helpers.ts";
import { workerIdentityAvatar, workerIdentityNames } from "./identity-presets.tsx";
import { Agents } from "./view.tsx";

describe("worker identity catalog", () => {
  it("offers named faces and sends the choice through the existing identity draft without saving", () => {
    const props = createAgentViewTestProps();
    const fieldChange = vi.fn();
    const avatarSelect = vi.fn();
    const save = vi.fn();
    const container = document.createElement("div");
    const mounted = mountSolid(
      Agents,
      {
        ...props,
        overview: {
          ...props.overview,
          onIdentityFieldChange: fieldChange,
          onIdentityAvatarSelect: avatarSelect,
          onIdentitySave: save,
        },
      },
      container,
    );
    try {
      expect(container.querySelectorAll(".worker-identity-presets__option")).toHaveLength(
        workerIdentityNames.length,
      );
      container
        .querySelector<HTMLButtonElement>('[aria-label="Use Sage name and avatar"]')!
        .click();
      expect(fieldChange).not.toHaveBeenCalled();
      expect(avatarSelect.mock.calls[0]?.[1]).toBe("Sage");
      const file = avatarSelect.mock.calls[0]?.[0];
      expect(file).toBeInstanceOf(File);
      expect(file.name).toBe("sage.svg");
      expect(file.type).toBe("image/svg+xml");
      expect(save).not.toHaveBeenCalled();
    } finally {
      mounted.dispose();
    }
  });

  it("blocks choices while identity is saving or cannot be edited", () => {
    const props = createAgentViewTestProps();
    const select = vi.fn();
    const container = document.createElement("div");
    const mounted = mountSolid(
      Agents,
      {
        ...props,
        overview: { ...props.overview, identitySaving: true, onIdentityAvatarSelect: select },
      },
      container,
    );
    try {
      container.querySelector<HTMLButtonElement>(".worker-identity-presets__option")!.click();
      expect(select).not.toHaveBeenCalled();
      expect(
        container.querySelector<HTMLFieldSetElement>(".worker-identity-presets")!.disabled,
      ).toBe(true);
    } finally {
      mounted.dispose();
    }
  });

  it("creates small self-contained existing artwork, not remote avatar dependencies", async () => {
    const file = workerIdentityAvatar("Sage");
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(file);
    });
    expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(text).toContain('width="96"');
    expect(text).not.toMatch(/<(image|script|foreignObject)\b/);
    expect(file.size).toBeLessThan(5000);
  });
});
