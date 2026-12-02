/**
 * A Guild workspace that already lives on this Mac (a Gateway on the loopback interface).
 *
 * The app only looks for one when this Mac's owner has put a small pointer file in the app's
 * own data folder.
 *
 * Nothing here reaches the network beyond 127.0.0.1, and the Gateway's sign-in token is read
 * from the owner's own config file at the moment it is needed. It is never stored or logged.
 */
import { spawn } from "node:child_process";
import { lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const userIdShape = /^[A-Za-z0-9_.:-]{1,128}$/;

function ownedPrivateFile(file) {
  const info = lstatSync(file);
  // A regular file that belongs to this user and that no one else can change.
  return info.isFile() && info.uid === process.getuid() && (info.mode & 0o022) === 0;
}

/** Reads the pointer file. Returns undefined when this Mac has no local workspace set up. */
export function readLocalWorkspace(pointerFile) {
  let raw;
  try {
    if (!ownedPrivateFile(pointerFile)) return undefined;
    raw = JSON.parse(readFileSync(pointerFile, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof raw?.configPath !== "string" || !path.isAbsolute(raw.configPath)) return undefined;
  const start = typeof raw.start === "string" && path.isAbsolute(raw.start) ? raw.start : undefined;
  const ownerUserId =
    typeof raw.ownerUserId === "string" && userIdShape.test(raw.ownerUserId)
      ? raw.ownerUserId
      : undefined;
  return { pointerFile, configPath: raw.configPath, start, ownerUserId };
}

/** The loopback address and sign-in token of the local Gateway, from the owner's config. */
export function readLocalGateway(configPath) {
  let config;
  try {
    if (!ownedPrivateFile(configPath)) return undefined;
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return undefined;
  }
  const gateway = config?.gateway;
  const port = gateway?.port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return undefined;
  // Only a Gateway that listens on this Mac alone.
  if (gateway.bind !== undefined && gateway.bind !== "loopback") return undefined;
  const token =
    gateway.auth?.mode === "token" && typeof gateway.auth.token === "string" && gateway.auth.token
      ? gateway.auth.token
      : undefined;
  return { origin: "http://127.0.0.1:" + port, token };
}

/** Associate the pointer with this installation's local owner, replacing a legacy account ID. */
export function claimLocalWorkspace(pointer, ownerId) {
  if (pointer.ownerUserId === ownerId || !userIdShape.test(ownerId ?? "")) return;
  const next = { configPath: pointer.configPath, start: pointer.start, ownerUserId: ownerId };
  const temporary = pointer.pointerFile + ".new";
  writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, pointer.pointerFile);
}

export function isLocalGatewayUp(origin, timeoutMs = 2_000) {
  return new Promise((resolve) => {
    const req = http.get(
      origin + "/healthz",
      { signal: AbortSignal.timeout(timeoutMs) },
      (response) => {
        response.destroy();
        resolve(response.statusCode === 200);
      },
    );
    req.on("error", () => resolve(false));
  });
}

/** Starts the owner's own launcher if the Gateway is down, then waits for it to answer. */
export async function ensureLocalGateway(pointer, origin, { onStarting, waitMs = 60_000 } = {}) {
  const deadline = Date.now() + waitMs;
  const probe = () => isLocalGatewayUp(origin, Math.max(1, Math.min(2_000, deadline - Date.now())));
  if (await probe()) return true;
  if (!pointer.start) return false;
  try {
    if (!ownedPrivateFile(pointer.start)) return false;
  } catch {
    return false;
  }
  onStarting?.();
  const env = { ...process.env, GUILD_DESKTOP: "1" };
  delete env.GUILD_DEVICE_MODEL_KEY;
  const child = spawn(pointer.start, [], { detached: true, stdio: "ignore", env });
  let failedToSpawn = false;
  child.once("error", () => {
    failedToSpawn = true;
  });
  child.unref();
  const started = Date.now();
  while (Date.now() < deadline) {
    // Often at first, so the window opens as soon as the engine answers; then every 1.5 s.
    const interval = Date.now() - started < 10_000 ? 250 : 1_500;
    await new Promise((resolve) => setTimeout(resolve, Math.min(interval, deadline - Date.now())));
    // Another caller can have started the gateway while this launcher was failing.
    if (await probe()) return true;
    // A successful legacy launcher can exit after handing off to a background process.
    const exitedUnsuccessfully = child.exitCode !== null && child.exitCode !== 0;
    if (failedToSpawn || child.signalCode !== null || exitedUnsuccessfully) return false;
  }
  return false;
}

export function isLocalWorkspaceURL(raw, origin) {
  try {
    const url = new URL(raw);
    return url.origin === origin && !url.username && !url.password;
  } catch {
    return false;
  }
}
