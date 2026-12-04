// Says plainly what an approved Chief worker removal did, from the saved roster.
import { listAgentEntries } from "../agents/agent-roster.js";
import { normalizeAgentId } from "../routing/session-key.js";
import {
  readConfigFileSnapshotLazy,
  SystemAgentApprovedChangeNotAppliedError,
} from "./operations-execution-helpers.js";
import { PRODUCT_NAME } from "./product-brand.js";

export { SystemAgentApprovedChangeNotAppliedError };

export type WorkerRosterState = "listed" | "absent" | "unknown";

/** Reads the saved config file, not the running copy, which can lag a committed write. */
export async function readSavedWorkerRosterState(agentId: string): Promise<WorkerRosterState> {
  try {
    const snapshot = await readConfigFileSnapshotLazy();
    const config = snapshot?.sourceConfig;
    if (!snapshot?.exists || !snapshot.valid || !config) {
      return "unknown";
    }
    const target = normalizeAgentId(agentId);
    return listAgentEntries(config).some((entry) => normalizeAgentId(entry?.id) === target)
      ? "listed"
      : "absent";
  } catch {
    return "unknown";
  }
}

// The approving request's hold on the owner's access, the Chief's own delegated
// approval, or the Gateway request that carries them ended before the change ran.
const APPROVAL_AUTHORITY_LAPSE =
  /authority is no longer active|requires current Gateway admin authority|requires the current Gateway request|operator role changed/i;

export function isApprovalAuthorityLapse(error: unknown): boolean {
  return error instanceof Error && APPROVAL_AUTHORITY_LAPSE.test(error.message);
}

export function formatWorkerRemovalAuthorityLapse(agentId: string): string {
  return `Worker ${agentId} was not removed and is still on the roster. The approval could not be used: the access it granted ended before ${PRODUCT_NAME} applied it (for example, the approving ${PRODUCT_NAME} window reloaded or reconnected). Nothing changed. Propose the same removal again in this chat so the person can approve it once more.`;
}
