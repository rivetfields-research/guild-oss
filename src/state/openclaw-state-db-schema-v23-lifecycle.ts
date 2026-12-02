import type { DatabaseSync } from "node:sqlite";
import { extractSqliteTableSchema } from "../infra/sqlite-schema-sql.js";
import { OPENCLAW_STATE_SCHEMA_SQL } from "./openclaw-state-schema.js";

/** The schema owner installs status before publishing the version that older executors refuse. */
export function migrateAgentLifecycleV23(database: DatabaseSync, previousVersion: number): boolean {
  if (previousVersion >= 23) {
    return false;
  }
  database.exec(
    extractSqliteTableSchema(OPENCLAW_STATE_SCHEMA_SQL, "agent_lifecycle", {
      endMarker: "CREATE TABLE IF NOT EXISTS agent_provenance",
      includeEndMarker: false,
    }),
  );
  return true;
}
