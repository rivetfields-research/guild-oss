/**
 * The email of the person signed in to a hosted Guild workspace when their profile has no name.
 * Read once from the same-origin account service.
 */
import { createSignal } from "solid-js";
import { isGuildDesktopWorkspace } from "../../app/guild-presentation.ts";

export const SESSION_EMAIL_PATH = "/v1/session/email";

// Display only, so a loose check is enough: one "@", no spaces, a sensible length.
export function readAccountEmail(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value)
    ? value
    : undefined;
}

export async function loadAccountEmail(
  scope: unknown = globalThis,
  request: typeof fetch = (...args) => fetch(...args),
): Promise<string | undefined> {
  if (isGuildDesktopWorkspace(scope)) {
    return undefined;
  }
  try {
    const response = await request(SESSION_EMAIL_PATH, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("json")) {
      return undefined;
    }
    const body: unknown = await response.json();
    return body && typeof body === "object"
      ? readAccountEmail((body as { email?: unknown }).email)
      : undefined;
  } catch {
    return undefined;
  }
}

const [email, setEmail] = createSignal<string | undefined>(undefined);
let known: string | undefined;
let started = false;

function start() {
  if (started) {
    return;
  }
  started = true;
  void loadAccountEmail().then((value) => {
    if (!value) {
      return;
    }
    known = value;
    setEmail(value);
  });
}

/** The signed-in email, or undefined until (or unless) it is known. Starts the one read. */
export function guildAccountEmail(): string | undefined {
  start();
  return email();
}

/** The email as known right now, without subscribing; for menus built when they open. */
export function currentGuildAccountEmail(): string | undefined {
  start();
  return known;
}
