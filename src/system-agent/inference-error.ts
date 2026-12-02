import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { formatErrorMessage } from "../infra/errors.js";
import { PRODUCT_NAME } from "./product-brand.js";

type SystemAgentInferenceStage = "agent-turn" | "planner" | "conversation";
type SystemAgentInferenceGuidance =
  | "setup"
  | "retry"
  | "timeout"
  | "superseded"
  | "runtime-unavailable"
  | "route-changed"
  | "compatible-route";

const INFERENCE_GUIDANCE: Record<SystemAgentInferenceGuidance, string> = {
  setup: `${PRODUCT_NAME} could not reach working inference. Run \`openclaw onboard\` on the machine running ${PRODUCT_NAME} to reconnect — it live-tests the route before saving it. Then try again.`,
  retry:
    "The inference request failed or returned no usable reply. Try again; if it persists, check the model runtime logs.",
  timeout:
    "The inference request timed out. Try again; if it persists, check the model runtime and its timeout settings.",
  superseded:
    "The inference runtime was superseded during this turn. Try again after the current runtime settles.",
  "runtime-unavailable":
    "The prepared inference runtime became unavailable or was superseded during this turn. Try again; if it persists, check the model runtime logs.",
  "route-changed": `The verified inference route changed or could not be reverified during this turn. Start a new ${PRODUCT_NAME} conversation to verify the current route.`,
  "compatible-route":
    "The configured CLI runtime cannot enforce OpenClaw's tool restrictions. Select a compatible model/runtime route and try again.",
};
const INFERENCE_FAILURE_SUMMARY_MAX_CHARS = 300;

function inferenceUnavailableMessage(
  failures: readonly unknown[],
  guidance: SystemAgentInferenceGuidance,
): string {
  const detail = failures.length > 0 ? formatErrorMessage(failures[0]).trim() : "";
  if (!detail) {
    return INFERENCE_GUIDANCE[guidance];
  }
  const summary =
    detail.length > INFERENCE_FAILURE_SUMMARY_MAX_CHARS
      ? `${truncateUtf16Safe(detail, INFERENCE_FAILURE_SUMMARY_MAX_CHARS - 1)}…`
      : detail;
  return `${INFERENCE_GUIDANCE[guidance]} Cause: ${summary}`;
}

/** Safe public error for an OpenClaw turn that could not complete with intelligence. */
export class SystemAgentInferenceUnavailableError extends Error {
  readonly code = "SYSTEM_AGENT_INFERENCE_UNAVAILABLE";

  constructor(
    readonly stage: SystemAgentInferenceStage,
    readonly failures: readonly unknown[] = [],
    guidance: SystemAgentInferenceGuidance = stage === "conversation" ? "setup" : "retry",
  ) {
    super(inferenceUnavailableMessage(failures, guidance));
    this.name = "SystemAgentInferenceUnavailableError";
  }
}

/**
 * The conversation's verified route no longer matched when a turn began, so the
 * turn did no work. A host may replace the conversation and run the same input
 * once after a fresh live verification; failures inside a turn keep the base error.
 */
export class SystemAgentInferenceRouteStaleError extends SystemAgentInferenceUnavailableError {
  constructor(failures: readonly unknown[] = []) {
    super("conversation", failures, "route-changed");
    this.name = "SystemAgentInferenceRouteStaleError";
  }
}

export function isSystemAgentInferenceUnavailableError(
  error: unknown,
): error is SystemAgentInferenceUnavailableError {
  return (
    error instanceof SystemAgentInferenceUnavailableError ||
    (error instanceof Error &&
      "code" in error &&
      error.code === "SYSTEM_AGENT_INFERENCE_UNAVAILABLE")
  );
}
