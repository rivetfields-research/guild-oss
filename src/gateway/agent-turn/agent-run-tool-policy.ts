import { createRuntimeToolMatcher } from "../../agents/tool-policy-match.js";
import type { StartAgentRunExecutionParams } from "./agent-run-execution-types.js";

/** Resolve the private tool grants and ceilings this run carries into the agent command. */
export function resolveAgentRunToolPolicy(
  params: Pick<StartAgentRunExecutionParams, "client" | "restoredCronContinuation">,
) {
  const internal = params.client?.internal;
  const pluginRun = internal?.agentRunTracking === "plugin_subagent" ? internal : undefined;
  // Plugin-owned additive grants come only from their authenticated runtime.
  const runtimePluginToolGrant =
    pluginRun && pluginRun.pluginRuntimeOwnerId === pluginRun.runtimePluginToolGrant?.pluginId
      ? pluginRun.runtimePluginToolGrant
      : undefined;
  const pluginAllow = pluginRun?.pluginSubagentToolsAllow;
  const toolsAllow = Array.isArray(pluginAllow)
    ? [...pluginAllow]
    : params.restoredCronContinuation?.toolsAllow;
  const mediaPolicy = internal?.internalDeliveryToolPolicy;
  if (mediaPolicy) {
    const allowed = mediaPolicy.toolsAllow.filter(createRuntimeToolMatcher(toolsAllow));
    return {
      runtimePluginToolGrant,
      toolsAllow: allowed,
      toolExecutionAllow: allowed,
      toolExecutionPermissionMode: mediaPolicy.permissionMode,
    };
  }
  return { runtimePluginToolGrant, toolsAllow };
}
