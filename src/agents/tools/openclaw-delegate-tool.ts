/** Regular-agent client for the OpenClaw system agent. */
import { randomUUID } from "node:crypto";
import { Type, type Static } from "typebox";
import { sha256Hex } from "../../infra/crypto-digest.js";
import { runOutsidePluginRuntimeGenerationScope } from "../../plugins/runtime/generation-scope.js";
import { SYSTEM_AGENT_ID } from "../../system-agent/agent-id.js";
import {
  isDeliverableMessageChannel,
  normalizeMessageChannel,
} from "../../utils/message-channel.js";
import type { ResolvedExecDefaults } from "../exec-defaults.js";
import { resolveExecDefaultsLegacy } from "../exec-defaults.legacy.js";
import { withPreparedExecDefaults } from "../exec-defaults.preparation.js";
import type { OpenClawToolsOptions } from "../openclaw-tools.types.js";
import { runOutsidePreparedModelRuntimePluginGenerationScope } from "../prepared-model-runtime-generation-scope.js";
import type { PreparedToolConstruction } from "../tool-construction-preparation.js";
import { jsonResult, readToolStringParam, type AnyAgentTool } from "./common.js";
import { withGatewayToolCallerIdentity } from "./gateway-caller-context.js";
import { callInProcessGatewayTool } from "./in-process-gateway.js";

const OpenClawDelegateSchema = Type.Object({
  message: Type.String({
    description: "System request or exact create command. Preserve line breaks for create agents.",
  }),
  sessionId: Type.Optional(Type.String({ description: "Continue prior OpenClaw talk." })),
});

const OpenClawDelegateOutputSchema = Type.Object(
  {
    reply: Type.String(),
    action: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

type OpenClawDelegateResult = Static<typeof OpenClawDelegateOutputSchema>;

function stableDelegationSessionId(sessionKey: string | undefined, agentId: string): string {
  return sessionKey?.trim()
    ? `delegate-${sha256Hex(`${agentId}\0${sessionKey.trim()}`).slice(0, 32)}`
    : `delegate-${randomUUID()}`;
}

type DelegateToolOptions = Pick<
  OpenClawToolsOptions,
  | "sandboxed"
  | "runSessionKey"
  | "agentSessionKey"
  | "agentChannel"
  | "currentMessagingTarget"
  | "currentChannelId"
  | "agentTo"
  | "agentAccountId"
  | "currentThreadTs"
  | "agentThreadId"
  | "config"
  | "execSession"
  | "execOverrides"
  | "fsPolicy"
> & { sessionAgentId: string };

function execDefaultsParams(options: DelegateToolOptions) {
  return {
    cfg: options.config,
    agentId: options.sessionAgentId,
    sessionKey: options.agentSessionKey ?? options.runSessionKey,
    sessionEntry: options.execSession,
    execOverrides: options.execOverrides,
  };
}

/** Consume the policy inside its captured store and classification lifetime. */
export async function createOpenClawDelegateToolsForRunAsync(
  options: DelegateToolOptions,
  preparation: PreparedToolConstruction,
): Promise<AnyAgentTool[]> {
  preparation.assertCurrent();
  if (options.sandboxed || options.sessionAgentId === SYSTEM_AGENT_ID) {
    return [];
  }
  return withPreparedExecDefaults(execDefaultsParams(options), preparation, async (defaults) =>
    createOpenClawDelegateToolsForRun(options, defaults),
  );
}

/** Synchronous construction is retained for the deprecated harness SDK factory. */
export function createOpenClawDelegateToolsForRun(
  options: DelegateToolOptions,
  preparedExecDefaults?: ResolvedExecDefaults,
): AnyAgentTool[] {
  if (options.sandboxed || options.sessionAgentId === SYSTEM_AGENT_ID) {
    return [];
  }
  const sessionKey = options.runSessionKey ?? options.agentSessionKey;
  const defaultSessionId = stableDelegationSessionId(sessionKey, options.sessionAgentId);
  const execPolicy = preparedExecDefaults ?? resolveExecDefaultsLegacy(execDefaultsParams(options));
  const fullPermission =
    options.fsPolicy?.workspaceOnly !== true &&
    execPolicy.effectiveHost !== "sandbox" &&
    execPolicy.security === "full" &&
    execPolicy.ask === "off";
  const turnSourceTo =
    options.currentMessagingTarget ?? options.currentChannelId ?? options.agentTo;
  const turnSourceThreadId = options.currentThreadTs ?? options.agentThreadId;
  // Only messaging channels receive approval prompts; Webchat and terminal runs
  // decide in the Control UI or the OpenClaw apps.
  const approvalLocation = isDeliverableMessageChannel(
    normalizeMessageChannel(options.agentChannel) ?? "",
  )
    ? "in this chat (approval buttons or `/approve`)"
    : "in the Control UI or OpenClaw apps";
  const tool: AnyAgentTool = {
    name: "openclaw",
    label: "OpenClaw",
    // Keep human approval in one model tool call; a yielded cell can outlive its turn.
    catalogMode: "direct-only",
    description:
      "Delegate system setup or repair. " +
      "Prefer your available tools for routine status and session/workspace checks. " +
      "Gateway restart, config, channels, plugins, agents, models/providers, API keys. " +
      'For one new worker, send one message containing only `create agent <id> [name "display name"] [role <role>] [purpose "operating purpose"] workspace <path>`. ' +
      "For several workers, send one message with `create agents` on the first line and one worker per following line, using the same fields without the `create agent` prefix. Include every requested worker and use a distinct workspace path for each based on the current workspace layout. " +
      "Choose a bundled role (coordinator, researcher, writer, reviewer) when it matches the requested job. For custom work, supply the purpose and omit role. Use `create team` for the bundled four-role team. " +
      "Exact create commands skip the setup model turn. Report the returned outcomes and do not call again to verify a `Created agent` reply. " +
      "Setup flows use masked entry, which keeps keys out of model context; if the user already gave a key or token in chat, pass it along and OpenClaw stores it without echoing it. " +
      `Changes wait for the user to approve ${approvalLocation} and return the final outcome.`,
    parameters: OpenClawDelegateSchema,
    outputSchema: OpenClawDelegateOutputSchema,
    execute: async (_toolCallId, args, signal) => {
      const params = (args ?? {}) as Record<string, unknown>;
      const message = readToolStringParam(params, "message", { required: true });
      const sessionId = readToolStringParam(params, "sessionId") ?? defaultSessionId;
      // Bind permissions and this call's cancellation privately: a stopped tool
      // must retire its proposal even while the requesting run remains live.
      const caller = sessionKey
        ? {
            agentId: options.sessionAgentId,
            sessionKey,
            fullPermission,
            approvalSignals: signal ? [signal] : [],
          }
        : undefined;
      // The helper admits its own runtime; caller authority remains in its separate scope.
      const result = await withGatewayToolCallerIdentity(caller, () =>
        runOutsidePreparedModelRuntimePluginGenerationScope(() =>
          runOutsidePluginRuntimeGenerationScope(() =>
            callInProcessGatewayTool<OpenClawDelegateResult>("openclaw.chat", {
              sessionId,
              message,
              delegation: {
                agentId: options.sessionAgentId,
                ...(sessionKey ? { sessionKey } : {}),
                ...(options.agentChannel ? { turnSourceChannel: options.agentChannel } : {}),
                ...(turnSourceTo ? { turnSourceTo } : {}),
                ...(options.agentAccountId ? { turnSourceAccountId: options.agentAccountId } : {}),
                ...(turnSourceThreadId !== undefined ? { turnSourceThreadId } : {}),
              },
            }),
          ),
        ),
      );
      return jsonResult({
        reply: result.reply,
        ...(result.action && result.action !== "none" ? { action: result.action } : {}),
      });
    },
  };
  return [tool];
}
