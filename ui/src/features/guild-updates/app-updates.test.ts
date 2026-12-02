import { describe, expect, it } from "vitest";
import {
  appUpdateBridge,
  describeAppUpdate,
  isLocalPage,
  readAppUpdateState,
} from "./app-updates.ts";

describe("Guild app updates", () => {
  it("reads only well-formed states from the app", () => {
    expect(readAppUpdateState({ state: "ready", version: "0.5.7", next: "0.5.8" })).toEqual({
      state: "ready",
      version: "0.5.7",
      next: "0.5.8",
    });
    expect(readAppUpdateState({ state: "current", version: "0.5.7", next: "<b>" })).toEqual({
      state: "current",
      version: "0.5.7",
    });
    expect(readAppUpdateState({ state: "hacked", version: "0.5.7" })).toBeUndefined();
    expect(readAppUpdateState({ state: "idle", version: "x" })).toBeUndefined();
    expect(readAppUpdateState(null)).toBeUndefined();
  });

  it("finds the bridge only when the app provides all of it", () => {
    const fn = () => {};
    const full = { state: async () => ({}), check: fn, restart: fn, onChange: () => fn };
    expect(appUpdateBridge({ guildApp: { updates: full } })).toBe(full);
    expect(appUpdateBridge({ guildApp: { updates: { check: fn } } })).toBeUndefined();
    expect(appUpdateBridge({})).toBeUndefined();
  });

  it("says plainly where an update stands", () => {
    expect(describeAppUpdate({ state: "ready", version: "0.5.7", next: "0.5.8" })).toBe(
      "Guild 0.5.8 is ready. Restart to finish.",
    );
    expect(describeAppUpdate({ state: "current", version: "0.5.7" })).toBe(
      "You're on the latest version.",
    );
  });

  it("tells a page on this device from Guild Cloud", () => {
    expect(isLocalPage("127.0.0.1")).toBe(true);
    expect(isLocalPage("guild.rivetfields.com")).toBe(false);
  });
});
