/**
 * Talk from the new-session composer. Talk runs inside a session, so the new-session Talk
 * button starts the session first and asks the chat it opens to start Talk once.
 *
 * The request is recorded only once that submit has its session, and only for that session:
 * a start that fails or is cancelled records nothing. It is one-shot and expires if that
 * chat does not open within a minute.
 */
import { areUiSessionKeysEquivalent } from "../../../lib/sessions/session-key.ts";

const PENDING_TALK_TTL_MS = 60_000;

type PendingTalkStart = { requestedAtMs: number; sessionKey: string };

let pending: PendingTalkStart | null = null;

/** The new-session Talk button's submit started `sessionKey`: its chat starts Talk once. */
export function requestTalkOnSessionStart(sessionKey: string, now = Date.now()): void {
  pending = { requestedAtMs: now, sessionKey };
}

/** True once, for the chat of the session the Talk request was bound to. */
export function takePendingTalkStart(sessionKey: string, now = Date.now()): boolean {
  if (!pending) {
    return false;
  }
  if (now - pending.requestedAtMs > PENDING_TALK_TTL_MS) {
    pending = null;
    return false;
  }
  if (!areUiSessionKeysEquivalent(pending.sessionKey, sessionKey)) {
    return false;
  }
  pending = null;
  return true;
}

export function clearPendingTalkStart(): void {
  pending = null;
}
