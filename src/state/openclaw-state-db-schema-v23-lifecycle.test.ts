import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import { setAgentArchived } from "./agent-lifecycle-state.js";
import { readAgentLifecycleStateInDatabase } from "./agent-lifecycle-state.read.js";
import {
  closeOpenClawStateDatabaseAsync,
  closeOpenClawStateDatabaseForTest,
  openOpenClawStateDatabase,
} from "./openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "./openclaw-state-db.paths.js";
import { OPENCLAW_STATE_SCHEMA_SQL } from "./openclaw-state-schema.js";

const tempDirs = useAutoCleanupTempDirTracker(afterEach);
afterEach(() => closeOpenClawStateDatabaseForTest());

it("upgrades v22 in place, preserves saved state, and retains archive state across reopen", async () => {
  const stateDir = tempDirs.make("worker-lifecycle-v23-");
  const env = { OPENCLAW_STATE_DIR: stateDir };
  const pathname = resolveOpenClawStateSqlitePath(env);
  fs.mkdirSync(path.dirname(pathname), { recursive: true });
  const old = new DatabaseSync(pathname);
  try {
    old.exec(OPENCLAW_STATE_SCHEMA_SQL);
    old.exec(`
      DROP TABLE agent_lifecycle;
      DROP TABLE cron_run_receipts;
      PRAGMA user_version = 22;
      INSERT INTO schema_meta (meta_key, role, schema_version, created_at, updated_at)
        VALUES ('primary', 'global', 22, 1, 1);
      INSERT INTO config_machine_state (state_key, value_json, updated_at_ms)
        VALUES ('state.schema.contentVersion', '22', 1), ('synthetic.saved-setting', '"blue"', 1);
    `);
  } finally {
    old.close();
  }
  const opened = openOpenClawStateDatabase({ env });
  expect(opened.db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 23 });
  expect(
    opened.db.prepare("SELECT schema_version FROM schema_meta WHERE meta_key = 'primary'").get(),
  ).toEqual({ schema_version: 23 });
  expect(
    opened.db
      .prepare(
        "SELECT value_json FROM config_machine_state WHERE state_key = 'synthetic.saved-setting'",
      )
      .get(),
  ).toEqual({ value_json: '"blue"' });
  expect(readAgentLifecycleStateInDatabase(opened.db, "worker")).toEqual({ agentId: "worker" });
  await setAgentArchived(
    { agentId: "worker", archived: true, nowMs: 0 },
    { env, assertCurrent: () => {} },
  );
  await closeOpenClawStateDatabaseAsync();
  const reopened = openOpenClawStateDatabase({ env });
  expect(readAgentLifecycleStateInDatabase(reopened.db, "worker")).toEqual({
    agentId: "worker",
    archivedAt: 0,
  });
  await closeOpenClawStateDatabaseAsync();
});
