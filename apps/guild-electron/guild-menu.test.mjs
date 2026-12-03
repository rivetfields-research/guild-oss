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

test("the Guild menu offers Open Guild at Login as a checkbox when the app can set it", () => {
  const set = [];
  const on = { openAccounts() {}, setOpenAtLogin: (value) => set.push(value) };
  assert.equal(
    guildMenuItems({ on }).some(({ label }) => label === "Open Guild at Login"),
    false,
  );
  const off = guildMenuItems({ on, openAtLogin: false }).find(
    ({ label }) => label === "Open Guild at Login",
  );
  assert.equal(off.type, "checkbox");
  assert.equal(off.checked, false);
  // Electron flips the checkbox before calling click with the item.
  off.click({ checked: true });
  const onItem = guildMenuItems({ on, openAtLogin: true }).find(
    ({ label }) => label === "Open Guild at Login",
  );
  assert.equal(onItem.checked, true);
  onItem.click({ checked: false });
  assert.deepEqual(set, [true, false]);
  // It sits with the account items, above Hide.
  const labels = guildMenuItems({ on, openAtLogin: true }).map((item) => item.label ?? item.role ?? item.type);
  assert.ok(labels.indexOf("Open Guild at Login") > labels.indexOf("Sign Out…"));
  assert.ok(labels.indexOf("Open Guild at Login") < labels.indexOf("hide"));
});
