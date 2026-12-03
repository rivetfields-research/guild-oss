import {
  tryResolveAmbientOwnerAgentId,
  tryResolveLegacyCompatibilityAgentId,
} from "../agents/agent-scope-config.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { DEFAULT_AGENT_ID } from "../routing/session-key.js";

/** The Chief's chat should be usable first; the rest of the fleet follows in the background. */
export function resolveStartupPriorityAgentIds(cfg: OpenClawConfig): string[] {
  const ids = new Set<string>();
  for (const resolve of [tryResolveAmbientOwnerAgentId, tryResolveLegacyCompatibilityAgentId]) {
    try {
      const id = resolve(cfg);
      if (id) {
        ids.add(id);
      }
    } catch {
      // Priority is an ordering hint only; admission itself is unchanged.
    }
  }
  // Guild's Chief is the default agent even when an explicit roster names another owner.
  ids.add(DEFAULT_AGENT_ID);
  return [...ids];
}
