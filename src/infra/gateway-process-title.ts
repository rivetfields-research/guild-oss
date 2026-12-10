import { isGuildDesktop } from "./guild-user-wording.js";

/** The Gateway's process title in command-line installs. */
export const GATEWAY_PROCESS_TITLE = "openclaw-gateway";

/**
 * The Gateway's process title inside the Guild app, as people see it in Activity Monitor and
 * `ps`. Lock readers treat it exactly like {@link GATEWAY_PROCESS_TITLE}.
 */
export const GUILD_ENGINE_PROCESS_TITLE = "guild-engine";

/** The title the long-running Gateway takes for this process. */
export function resolveGatewayProcessTitle(env: NodeJS.ProcessEnv = process.env): string {
  return isGuildDesktop(env) ? GUILD_ENGINE_PROCESS_TITLE : GATEWAY_PROCESS_TITLE;
}
