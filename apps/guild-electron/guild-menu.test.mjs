import assert from "node:assert/strict";
import test from "node:test";
import { guildMenuItems } from "./guild-menu.mjs";

test("the Guild menu offers Accounts and Models and uses only configured updates", () => {
  const calls = [];
  const on = {
    openAccounts: () => calls.push("accounts"),
    checkForUpdates: () => calls.push("check"),
    restartToUpdate: () => calls.push("restart"),
  };
  const menu = guildMenuItems({ on });
  assert.deepEqual(
    menu.map((item) => item.label ?? item.role ?? item.type),
    [
      "about",
      "separator",
      "Accounts and Models…",
      "Sign Out…",
      "separator",
      "hide",
      "hideOthers",
      "unhide",
      "separator",
      "quit",
    ],
  );
  menu.find(({ label }) => label === "Accounts and Models…").click();
  menu.find(({ label }) => label === "Sign Out…").click();
  guildMenuItems({ on, checkUpdates: true })
    .find(({ label }) => label === "Check for Updates…")
    .click();
  guildMenuItems({ on, checkUpdates: true, updateReady: true })
    .find(({ label }) => label === "Restart to Update")
    .click();
  assert.deepEqual(calls, ["accounts", "accounts", "check", "restart"]);
});
