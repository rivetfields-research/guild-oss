import {
  isGatewayProtocolResponseError,
  resolveSafeTimeoutDelayMs,
} from "@openclaw/gateway-client/browser";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { sleepWithAbort } from "@openclaw/retry";

// Panel reads behind an agent's startup preparation. The Chief is admitted first and
// the rest of the fleet soon after, so these wait instead of surfacing an error.
const AGENT_STARTUP_WAIT_METHODS = new Set([
  "board.get",
  "progressCard.get",
  "talk.catalog",
  "tools.effective",
]);
const AGENT_STARTUP_WAIT_MS = 90_000;

export function isAgentStartupWaitMethod(method: string): boolean {
  return AGENT_STARTUP_WAIT_METHODS.has(method);
}

function isAgentStartupPendingError(error: unknown) {
  return (
    isGatewayProtocolResponseError(error) &&
    error.gatewayCode === "UNAVAILABLE" &&
    error.retryable === true &&
    isRecord(error.details) &&
    error.details.code === "agent-database-inspection-pending"
  );
}

/** Retries a read quietly while the Gateway says its agent is still starting up. */
export async function waitForAgentStartup<T>(
  send: () => Promise<T>,
  connectionSignal: AbortSignal,
  callerSignal?: AbortSignal,
): Promise<T> {
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, connectionSignal])
    : connectionSignal;
  const deadline = Date.now() + AGENT_STARTUP_WAIT_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (!isAgentStartupPendingError(error)) {
        throw error;
      }
      const backoff = Math.min(250 * 2 ** Math.min(attempt, 3), 2_000);
      const hint = isGatewayProtocolResponseError(error) ? (error.retryAfterMs ?? 0) : 0;
      const delay = resolveSafeTimeoutDelayMs(Math.max(hint, backoff), { minMs: 250 });
      if (Date.now() + delay >= deadline) {
        throw error;
      }
      await sleepWithAbort(delay, signal);
    }
  }
}
