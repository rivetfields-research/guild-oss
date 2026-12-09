import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { resolveToCwd } from "../../agents/sessions/tools/path-utils.js";
import { resolveAbsolutePathForRead, root as fsSafeRoot } from "../../infra/fs-safe.js";
import { isPathInside } from "../../infra/path-guards.js";
import { WORKSPACE_PREVIEW_MAX_BYTES } from "../workspace-file-limits.js";
import type { WorkspaceRoot } from "./workspace-fs.js";

/**
 * Why a session file could not be served. Sent to clients in error details so
 * they can explain the failure instead of a bare "session file not found".
 */
export type SessionFileUnavailableReason =
  | "outside_session_boundary"
  | "missing"
  | "not_a_file"
  | "unreadable"
  | "no_workspace";

export const SESSION_FILE_UNAVAILABLE_REASONS: readonly SessionFileUnavailableReason[] = [
  "outside_session_boundary",
  "missing",
  "not_a_file",
  "unreadable",
  "no_workspace",
];

/**
 * Explains why a local path that already passed the read boundary is not readable.
 * Callers must only pass paths the session may read (inside its root, or host
 * paths after host-read admission). With `containRoot`, a path whose parent
 * folder resolves outside that root (through a link) is only ever "unreadable",
 * so existence beyond the workspace is never disclosed.
 */
export async function classifyUnavailableLocalPath(
  absolutePath: string,
  containRoot?: string,
): Promise<Exclude<SessionFileUnavailableReason, "outside_session_boundary" | "no_workspace">> {
  if (containRoot && !(await parentStaysInside(absolutePath, containRoot))) {
    return "unreadable";
  }
  try {
    const stat = await lstat(absolutePath);
    if (stat.isDirectory()) {
      return "not_a_file";
    }
    // Links, special files and hard-link guards are refused by fs-safe reads.
    return "unreadable";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable";
  }
}

async function parentStaysInside(absolutePath: string, root: string): Promise<boolean> {
  try {
    const rootReal = await realpath(root);
    let dir = path.dirname(absolutePath);
    // The nearest existing ancestor decides where a missing path would live.
    while (true) {
      try {
        const dirReal = await realpath(dir);
        return dirReal === rootReal || isPathInside(rootReal, dirReal);
      } catch {
        const parent = path.dirname(dir);
        if (parent === dir) {
          return false;
        }
        dir = parent;
      }
    }
  } catch {
    return false;
  }
}

export type SessionFileReadBoundary = {
  root?: string;
  fileRoot?: string;
  authorizeHostRead?: () => Promise<boolean>;
};

/** Containment is decided before probing host paths, including paths that do not exist. */
export async function resolveSessionFileReadTarget(
  boundary: SessionFileReadBoundary,
  filePath: string,
): Promise<
  | { root: string | WorkspaceRoot; path: string; absolutePath: string; outside: boolean }
  | "outside_session_boundary"
  | { unavailable: SessionFileUnavailableReason }
  | undefined
> {
  if (!boundary.root) {
    return undefined;
  }
  const absolutePath = resolveToCwd(filePath, boundary.fileRoot ?? boundary.root);
  if (isPathInside(boundary.root, absolutePath)) {
    return {
      root: boundary.root,
      path: path.relative(boundary.root, absolutePath),
      absolutePath,
      outside: false,
    };
  }
  if (!(await boundary.authorizeHostRead?.())) {
    return "outside_session_boundary";
  }
  try {
    const { canonicalPath } = await resolveAbsolutePathForRead(absolutePath, {
      symlinks: "follow",
    });
    // A host read uses a local fs-safe handle, never another workspace's remote adapter.
    const root = await fsSafeRoot(path.dirname(canonicalPath), {
      hardlinks: "allow",
      symlinks: "reject",
      nonBlockingRead: true,
      maxBytes: WORKSPACE_PREVIEW_MAX_BYTES,
    });
    return { root, path: path.basename(canonicalPath), absolutePath: canonicalPath, outside: true };
  } catch {
    // Host-read admission already passed, so the session may learn why this path failed.
    return { unavailable: await classifyUnavailableLocalPath(absolutePath) };
  }
}
