// Re-homes install records whose recorded path went stale when the whole state directory moved.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import type { PluginInstallRecord } from "../config/types.plugins.js";
import { resolveUserPath } from "../utils.js";
import { resolveDefaultPluginExtensionsDir, resolvePluginInstallDir } from "./install-paths.js";

// Sources whose payload lives at <extensions>/<plugin id> under the state directory.
const EXTENSIONS_DIR_SOURCES: ReadonlySet<string> = new Set([
  "npm",
  "clawhub",
  "archive",
  "git",
  "marketplace",
]);

export type RelocatedPluginInstall = {
  pluginId: string;
  from: string;
  to: string;
};

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function readPackageName(packageDir: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
    return parsed &&
      typeof parsed === "object" &&
      "name" in parsed &&
      typeof parsed.name === "string"
      ? parsed.name
      : undefined;
  } catch {
    return undefined;
  }
}

function expectedPackageName(record: PluginInstallRecord): string | undefined {
  return (
    normalizeOptionalString(record.clawhubPackage) ?? normalizeOptionalString(record.resolvedName)
  );
}

/**
 * Points install records at the current state directory when their recorded directory is gone
 * but the same plugin package sits at its standard place under this state's extensions folder.
 * This happens when a whole state directory is moved (for example into the Guild app's own
 * folder): the payload moves with it, the absolute path in the ledger does not. Without this the
 * plugin fails payload verification on every start and its host link is never repaired.
 * Records are returned as a new map; nothing is written.
 */
export function rebaseRelocatedPluginInstallRecords(params: {
  records: Record<string, PluginInstallRecord>;
  env?: NodeJS.ProcessEnv;
  extensionsDir?: string;
}): { records: Record<string, PluginInstallRecord>; relocated: RelocatedPluginInstall[] } {
  const env = params.env ?? process.env;
  const relocated: RelocatedPluginInstall[] = [];
  let extensionsDir: string | undefined;
  const records = { ...params.records };
  for (const [pluginId, record] of Object.entries(params.records)) {
    if (!record || typeof record !== "object" || !EXTENSIONS_DIR_SOURCES.has(record.source)) {
      continue;
    }
    const rawInstallPath = normalizeOptionalString(record.installPath);
    if (!rawInstallPath) {
      continue;
    }
    const recordedPath = path.resolve(resolveUserPath(rawInstallPath, env));
    if (existsSync(recordedPath)) {
      continue;
    }
    let candidate: string;
    try {
      extensionsDir ??= params.extensionsDir ?? resolveDefaultPluginExtensionsDir(env);
      candidate = path.resolve(resolvePluginInstallDir(pluginId, extensionsDir));
    } catch {
      continue;
    }
    if (candidate === recordedPath || !isDirectory(candidate)) {
      continue;
    }
    const packageName = readPackageName(candidate);
    const expected = expectedPackageName(record);
    // Only adopt the directory when it is recognizably the same package.
    if (!packageName || (expected && packageName !== expected)) {
      continue;
    }
    records[pluginId] = { ...record, installPath: candidate };
    relocated.push({ pluginId, from: recordedPath, to: candidate });
  }
  return { records, relocated };
}
