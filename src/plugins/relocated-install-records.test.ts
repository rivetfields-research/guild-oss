import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginInstallRecord } from "../config/types.plugins.js";
import { rebaseRelocatedPluginInstallRecords } from "./relocated-install-records.js";

const roots: string[] = [];

function makeStateDir(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "guild-relocated-plugin-"));
  roots.push(root);
  return root;
}

function writePackage(dir: string, name: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "0.1.1" }));
}

function clawhubRecord(installPath: string, clawhubPackage = "@simular-ai/openclaw-box") {
  return {
    source: "clawhub",
    spec: `clawhub:${clawhubPackage}@0.1.1`,
    installPath,
    clawhubPackage,
  } as PluginInstallRecord;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("rebaseRelocatedPluginInstallRecords", () => {
  it("follows a plugin whose state directory moved", () => {
    const stateDir = makeStateDir();
    const current = path.join(stateDir, "extensions", "box");
    writePackage(current, "@simular-ai/openclaw-box");
    const stale = path.join(stateDir, "old-location", "state", "extensions", "box");
    const env = { OPENCLAW_STATE_DIR: stateDir };

    const result = rebaseRelocatedPluginInstallRecords({
      records: { box: clawhubRecord(stale) },
      env,
    });

    expect(result.records.box?.installPath).toBe(current);
    expect(result.records.box?.clawhubPackage).toBe("@simular-ai/openclaw-box");
    expect(result.relocated).toEqual([{ pluginId: "box", from: stale, to: current }]);
  });

  it("keeps records whose recorded directory still exists", () => {
    const stateDir = makeStateDir();
    const elsewhere = path.join(stateDir, "custom", "box");
    writePackage(elsewhere, "@simular-ai/openclaw-box");
    writePackage(path.join(stateDir, "extensions", "box"), "@simular-ai/openclaw-box");
    const records = { box: clawhubRecord(elsewhere) };

    const result = rebaseRelocatedPluginInstallRecords({
      records,
      env: { OPENCLAW_STATE_DIR: stateDir },
    });

    expect(result.records.box?.installPath).toBe(elsewhere);
    expect(result.relocated).toEqual([]);
  });

  it("does not adopt a different package that happens to use the same folder", () => {
    const stateDir = makeStateDir();
    writePackage(path.join(stateDir, "extensions", "box"), "@someone-else/box");
    const stale = path.join(stateDir, "gone", "box");

    const result = rebaseRelocatedPluginInstallRecords({
      records: { box: clawhubRecord(stale) },
      env: { OPENCLAW_STATE_DIR: stateDir },
    });

    expect(result.records.box?.installPath).toBe(stale);
    expect(result.relocated).toEqual([]);
  });

  it("leaves a missing payload missing so verification still reports it", () => {
    const stateDir = makeStateDir();
    const stale = path.join(stateDir, "gone", "box");

    const result = rebaseRelocatedPluginInstallRecords({
      records: { box: clawhubRecord(stale) },
      env: { OPENCLAW_STATE_DIR: stateDir },
    });

    expect(result.records.box?.installPath).toBe(stale);
    expect(result.relocated).toEqual([]);
  });

  it("ignores sources that are not installed into the extensions folder", () => {
    const stateDir = makeStateDir();
    writePackage(path.join(stateDir, "extensions", "linked"), "linked");
    const record = {
      source: "path",
      installPath: path.join(stateDir, "gone"),
    } as PluginInstallRecord;

    const result = rebaseRelocatedPluginInstallRecords({
      records: { linked: record },
      env: { OPENCLAW_STATE_DIR: stateDir },
    });

    expect(result.records.linked).toBe(record);
  });
});
