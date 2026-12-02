import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readLocalSetup, setLocalSetupComplete } from "./setup-choice.mjs";

test("setup uses one private local owner across launches and ignores legacy account choices", (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "guild-setup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(
    path.join(directory, "setup.json"),
    '{"old-account":{"runs":"guild","plan":"free"}}',
  );
  const setup = readLocalSetup(directory);
  assert.match(setup.ownerId, /^local-[\da-f-]{36}$/u);
  assert.equal(setup.complete, false);
  assert.deepEqual(readLocalSetup(directory), setup);
  assert.equal(statSync(path.join(directory, "local-setup.json")).mode & 0o777, 0o600);
  setLocalSetupComplete(directory, setup, true);
  assert.deepEqual(readLocalSetup(directory), { ownerId: setup.ownerId, complete: true });
  setLocalSetupComplete(directory, setup, false);
  assert.deepEqual(readLocalSetup(directory), setup);
});
