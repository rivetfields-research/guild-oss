/**
 * The Guild Mac app's own updates, as Settings → Updates shows them. The app passes a small
 * bridge (window.guildApp.updates) into its workspace window; in a browser there is none, and
 * Guild Cloud updates on the server by itself.
 */
import { createSignal } from "solid-js";

export type AppUpdateState = {
  state:
    | "idle"
    | "checking"
    | "downloading"
    | "current"
    | "ready"
    | "error"
    | "releases"
    | "unavailable";
  version: string;
  next?: string;
};

type Bridge = {
  state: () => Promise<unknown>;
  check: () => void;
  restart: () => void;
  onChange: (callback: (state: unknown) => void) => () => void;
};

const STATES = new Set<AppUpdateState["state"]>([
  "idle",
  "checking",
  "downloading",
  "current",
  "ready",
  "error",
  "releases",
  "unavailable",
]);
const VERSION = /^[0-9][0-9.]{0,15}$/;

export function readAppUpdateState(value: unknown): AppUpdateState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.state !== "string" || !STATES.has(raw.state as AppUpdateState["state"]))
    return undefined;
  if (typeof raw.version !== "string" || !VERSION.test(raw.version)) return undefined;
  const next = typeof raw.next === "string" && VERSION.test(raw.next) ? raw.next : undefined;
  return {
    state: raw.state as AppUpdateState["state"],
    version: raw.version,
    ...(next ? { next } : {}),
  };
}

export function appUpdateBridge(scope: unknown = globalThis): Bridge | undefined {
  const app = (scope as { guildApp?: { updates?: Partial<Bridge> } }).guildApp;
  const updates = app?.updates;
  return updates &&
    typeof updates.state === "function" &&
    typeof updates.check === "function" &&
    typeof updates.restart === "function" &&
    typeof updates.onChange === "function"
    ? (updates as Bridge)
    : undefined;
}

/** One line for the status row. */
export function describeAppUpdate(view: AppUpdateState): string {
  switch (view.state) {
    case "checking":
      return "Checking for updates…";
    case "downloading":
      return "Downloading the new version…";
    case "current":
      return "You're on the latest version.";
    case "ready":
      return `Guild ${view.next ?? "update"} is ready. Restart to finish.`;
    case "error":
      return "Couldn't check just now. Try again in a bit.";
    case "releases":
      return "Check GitHub for new releases.";
    case "unavailable":
      return "Automatic updates are off.";
    default:
      return "Guild checks when it opens and every few hours.";
  }
}

/** True when the page runs on this computer (a workspace on the device opened in a browser). */
export function isLocalPage(hostname = globalThis.location?.hostname ?? ""): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function useAppUpdates(bridge = appUpdateBridge()) {
  const [view, setView] = createSignal<AppUpdateState | undefined>();
  if (!bridge) return { view, bridge, stop: () => {} };
  const stop = bridge.onChange((state) => {
    const next = readAppUpdateState(state);
    if (next) setView(next);
  });
  void bridge
    .state()
    .then((state) => {
      const next = readAppUpdateState(state);
      if (next) setView(next);
    })
    .catch(() => {});
  return { view, bridge, stop };
}
