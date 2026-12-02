import { listAgentEntries, resolveAmbientOwnerAgentId } from "../agents/agent-scope-config.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { SYSTEM_AGENT_ID } from "./agent-id.js";

/** The Chief can use shared defaults before its first worker exists. */
export function resolveSystemAgentInferenceOwner(
  config: OpenClawConfig,
  requestedAgentId?: string,
): string {
  if (
    !requestedAgentId?.trim() &&
    config.agents?.ownership === "explicit" &&
    listAgentEntries(config).length === 0
  ) {
    return SYSTEM_AGENT_ID;
  }
  return resolveAmbientOwnerAgentId(config, requestedAgentId);
}
