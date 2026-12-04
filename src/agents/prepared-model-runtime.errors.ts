import { PluginInstanceUnavailableError } from "../plugins/plugin-instance-error.js";
import { PreparedModelRuntimeOwnerNotPublishedError } from "./prepared-model-runtime-admission-errors.js";
import type { PreparedModelRuntimeInput } from "./prepared-model-runtime.types.js";

export { PreparedModelRuntimeOwnerNotPublishedError };

/** The embedded runner refused its initial admission before executing a generation. */
export class PreparedModelRuntimeInitialRunAdmissionError extends PreparedModelRuntimeOwnerNotPublishedError {
  constructor(error: PreparedModelRuntimeOwnerNotPublishedError) {
    super(error.message, { cause: error, admissionBlocked: true });
  }
}

export function isPreparedModelRuntimeMissingOwnerError(
  error: unknown,
): error is PreparedModelRuntimeOwnerNotPublishedError {
  return error instanceof PreparedModelRuntimeOwnerNotPublishedError && !error.admissionBlocked;
}

export class PreparedModelRuntimePublicationSupersededError extends PreparedModelRuntimeOwnerNotPublishedError {}

export class PreparedModelRuntimePluginGenerationRetiredError extends Error {}

/**
 * A newer config or auth publication invalidated this owner. Its replacement is already queued,
 * so callers should wait for that publication and retry rather than treat this as a failure.
 */
export class PreparedModelRuntimeStaleError extends Error {}

/** Staleness and supersession both mean a newer publication owns the runtime; retry after it. */
export function isPreparedModelRuntimeReplacementError(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 8; depth++) {
    if (
      current instanceof PreparedModelRuntimeStaleError ||
      current instanceof PreparedModelRuntimePublicationSupersededError
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

export function isPreparedModelRuntimePluginLifecycleFailure(error: unknown): boolean {
  return (
    error instanceof PluginInstanceUnavailableError ||
    error instanceof PreparedModelRuntimePluginGenerationRetiredError ||
    error instanceof PreparedModelRuntimePublicationSupersededError
  );
}

export function assertPreparedModelRuntimeInputCurrent(
  input: PreparedModelRuntimeInput,
  isCurrent: (() => boolean) | undefined,
): void {
  if (isCurrent && !isCurrent()) {
    throw new PreparedModelRuntimePublicationSupersededError(
      `prepared model runtime publication was superseded for ${input.agentDir}`,
    );
  }
}

export function assertPreparedModelRuntimeCandidatesCurrent(
  candidates: readonly {
    input: PreparedModelRuntimeInput;
    isBuildCurrent?: () => boolean;
  }[],
): void {
  for (const candidate of candidates) {
    assertPreparedModelRuntimeInputCurrent(candidate.input, candidate.isBuildCurrent);
  }
}
