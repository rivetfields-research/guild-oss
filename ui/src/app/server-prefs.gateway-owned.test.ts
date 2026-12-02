/* @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStorageMock } from "../test-helpers/storage.ts";
import { applyServerUiPrefs, gatewayOwnedPatch } from "./server-prefs-reconcile.ts";
import { configWithPrefs } from "./server-prefs.test-support.ts";
import { resetServerUiPrefsSync } from "./server-prefs.ts";
import { loadSettings, patchSettings } from "./settings.ts";

beforeEach(() => {
  vi.stubGlobal("localStorage", createStorageMock());
  resetServerUiPrefsSync();
});
afterEach(() => {
  resetServerUiPrefsSync();
  vi.unstubAllGlobals();
});

it("a Gateway-owned pref follows the Gateway even when the last-seen record already has it", () => {
  const config = configWithPrefs({ simpleModelPicker: true });
  applyServerUiPrefs(config, { onApplied: () => {} });
  expect(loadSettings().simpleModelPicker).toBe(true);
  // The local settings lose the value while the last-seen record keeps it (as on the
  // founder's Mac): the next snapshot, unchanged, still puts it back.
  patchSettings({ simpleModelPicker: undefined });
  expect(loadSettings().simpleModelPicker).toBeUndefined();
  const patches: unknown[] = [];
  applyServerUiPrefs(configWithPrefs({ simpleModelPicker: true }), {
    onApplied: (patch) => patches.push(patch),
  });
  expect(loadSettings().simpleModelPicker).toBe(true);
  expect(patches).toContainEqual({ simpleModelPicker: true });
});

it("a Gateway-owned pref turns off when the Gateway no longer sets it, and is left alone when it matches", () => {
  applyServerUiPrefs(configWithPrefs({ simpleModelPicker: true }), { onApplied: () => {} });
  applyServerUiPrefs(configWithPrefs({}), { onApplied: () => {} });
  expect(loadSettings().simpleModelPicker).not.toBe(true);
  expect(gatewayOwnedPatch({}, loadSettings())).toBeNull();
  expect(gatewayOwnedPatch({ simpleModelPicker: true }, loadSettings())).toEqual({
    simpleModelPicker: true,
  });
});
