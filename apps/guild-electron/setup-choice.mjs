import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const localId = /^local-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
const setupFile = (directory) => path.join(directory, "local-setup.json");

function writeLocalSetup(directory, setup) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = setupFile(directory);
  const temporary = file + ".new";
  writeFileSync(temporary, JSON.stringify(setup, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, file);
}

/** One local owner for this macOS user. The Electron single-instance lock serializes writes. */
export function readLocalSetup(directory) {
  const file = setupFile(directory);
  try {
    const info = lstatSync(file);
    if (info.isFile() && info.uid === process.getuid() && (info.mode & 0o022) === 0) {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (localId.test(saved?.ownerId ?? "")) {
        return { ownerId: saved.ownerId, complete: saved.complete === true };
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  const setup = { ownerId: "local-" + randomUUID(), complete: false };
  writeLocalSetup(directory, setup);
  return setup;
}

export function setLocalSetupComplete(directory, setup, complete) {
  const next = { ownerId: setup.ownerId, complete };
  writeLocalSetup(directory, next);
  return next;
}
