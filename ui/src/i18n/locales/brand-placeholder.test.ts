import { describe, expect, it } from "vitest";
import { t } from "../index.ts";
import { registerModelControlsEnglish } from "./en-model-controls.ts";
import { registerNewSessionSetupEnglish } from "./en-new-session-setup.ts";
import { en } from "./en.ts";

function brandKeys(map: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(map).flatMap(([key, value]) =>
    typeof value === "string"
      ? value.includes("{brand}")
        ? [`${prefix}${key}`]
        : []
      : value && typeof value === "object"
        ? brandKeys(value as Record<string, unknown>, `${prefix}${key}.`)
        : [],
  );
}

describe("{brand} in English copy", () => {
  registerNewSessionSetupEnglish();
  registerModelControlsEnglish();
  const keys = brandKeys(en as unknown as Record<string, unknown>);

  it("covers the native CLI copy the founder saw", () => {
    expect(keys).toContain("newSession.nativeTerminalHint");
    expect(t("newSession.nativeTerminalHint")).toBe(
      "Start the native CLI on the selected machine using its own account and configuration. This does not create a Guild chat.",
    );
  });

  it("is never shown literally, with or without other params", () => {
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) {
      expect(t(key), key).not.toContain("{brand}");
      expect(t(key, { unrelated: "x" }), key).not.toContain("{brand}");
    }
  });
});
