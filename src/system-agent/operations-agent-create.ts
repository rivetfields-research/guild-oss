import { hasResolvedRosterBeforeMigrations } from "../config/agent-roster-provenance.js";
import { formatErrorMessage } from "../infra/errors.js";
import { normalizeAgentId } from "../routing/session-key.js";
import type { RuntimeEnv } from "../runtime.js";
import { isReservedSystemAgentId, SYSTEM_AGENT_ID } from "./agent-id.js";
import type { SystemAgentCreateAgentOperation } from "./operation-types.js";
import {
  applyPersistentOperation,
  readConfigFileSnapshotLazy,
  type ExecuteOptions,
  type PersistentApplyContext,
} from "./operations-execution-helpers.js";
import type { SystemAgentOperation, SystemAgentOperationResult } from "./operations-parse.js";
import { PRODUCT_NAME } from "./product-brand.js";

type CreateAgentParams = Parameters<typeof import("../agents/agent-create.js").createAgent>[0];
type CreateAgentReceipt = Parameters<NonNullable<CreateAgentParams["onCommitted"]>>[0];

function formatCreatedAgent(result: CreateAgentReceipt): string {
  const name = result.config.agents?.entries?.[result.agentId]?.identity?.name ?? result.name;
  return `Created agent ${name} (${result.agentId}).`;
}

async function createAgentForOperation(
  operation: SystemAgentCreateAgentOperation,
  ctx: PersistentApplyContext,
  options: Pick<CreateAgentParams, "onCommitted"> = {},
) {
  const createAgent =
    ctx.deps?.createAgent ?? (await import("../agents/agent-create.js")).createAgent;
  const { createAgentIdentityConfig } = await import("../agents/identity-file.js");
  const snapshot = await readConfigFileSnapshotLazy();
  return await ctx.commit(() =>
    createAgent({
      // Use the existing first-agent transition to replace compatibility main,
      // while the creation owner rechecks that no authored team appeared.
      ...(!hasResolvedRosterBeforeMigrations(snapshot) ? { bootstrapFirstAgent: true } : {}),
      entry: {
        id: operation.agentId,
        ...(operation.name
          ? {
              name: operation.name,
              identity: createAgentIdentityConfig({ name: operation.name }),
            }
          : {}),
      },
      ...(operation.role ? { role: operation.role } : {}),
      ...(operation.purpose ? { purpose: operation.purpose } : {}),
      ...(operation.workspace ? { workspace: operation.workspace } : {}),
      ...(ctx.assertPersistentApply ? { beforePersistentApply: ctx.assertPersistentApply } : {}),
      provenance: {
        createdVia: "agent",
        creatorAgentId: operation.requesterAgentId ?? SYSTEM_AGENT_ID,
      },
      ...options,
    }),
  );
}

export async function executeAgentCreationOperation(
  operation: Extract<SystemAgentOperation, { kind: "create-agent" | "create-agents" }>,
  runtime: RuntimeEnv,
  opts: ExecuteOptions,
): Promise<SystemAgentOperationResult> {
  if (operation.kind === "create-agent") {
    if (isReservedSystemAgentId(operation.agentId)) {
      throw new Error(
        `Agent id "${normalizeAgentId(operation.agentId)}" is reserved for the system agent. Choose a different agent id.`,
      );
    }
    if (operation.model?.trim()) {
      throw new Error(
        `${PRODUCT_NAME} cannot save an explicit per-agent model until that new route can be live-tested. Retry without \`model\`; the new agent inherits the verified default, then use \`set_default_model\` with agentId to live-test and save its own model.`,
      );
    }
    return await applyPersistentOperation({
      auditOperation: "agents.create",
      operation,
      runtime,
      opts,
      run: async (ctx) => {
        const result = await createAgentForOperation(operation, ctx);
        if (result.status === "error") {
          throw new Error(result.message);
        }
        ctx.runtime.log(
          `${formatCreatedAgent(result)} It now appears in the Agents home and the agent switcher; select it to start chatting.`,
        );
        return {
          summary: `Created agent ${result.agentId}`,
          bootstrapPending: result.bootstrapPending,
          agentId: result.agentId,
          details: {
            agentId: result.agentId,
            workspace: result.workspace,
          },
        };
      },
    });
  }

  let approvalLost = false;
  const checkApproval = opts.beforePersistentApply;
  const beforePersistentApply = checkApproval
    ? () => {
        try {
          checkApproval();
        } catch (error) {
          approvalLost = true;
          throw error;
        }
      }
    : undefined;
  return await applyPersistentOperation({
    auditOperation: "agents.createBatch",
    operation,
    runtime,
    opts: { ...opts, beforePersistentApply },
    run: async (ctx) => {
      const results: { agentId: string; status: "created" | "already-exists" | "failed" }[] = [];
      for (const agent of operation.agents) {
        const { agentId } = agent;
        if (approvalLost) {
          ctx.runtime.error(`Failed to create agent ${agentId}: approval is no longer active.`);
          results.push({ agentId, status: "failed" });
          continue;
        }
        let created: string | undefined;
        const result = await createAgentForOperation(
          { ...agent, requesterAgentId: operation.requesterAgentId },
          ctx,
          {
            // The roster can already contain the worker if later bookkeeping fails.
            onCommitted: (receipt) => {
              if (receipt.status === "created") {
                created = formatCreatedAgent(receipt);
              }
            },
          },
        ).catch((error: unknown) => ({
          status: "error" as const,
          reason: "exception" as const,
          message: formatErrorMessage(error),
        }));
        if (result.status === "error" && result.reason !== "already-exists") {
          if (created) {
            ctx.runtime.log(created);
            ctx.runtime.error(`Follow-up for agent ${agentId} failed: ${result.message}`);
          } else {
            ctx.runtime.error(`Failed to create agent ${agentId}: ${result.message}`);
          }
          results.push({ agentId, status: created ? "created" : "failed" });
        } else if (result.status === "created") {
          ctx.runtime.log(formatCreatedAgent(result));
          results.push({ agentId, status: "created" });
        } else {
          ctx.runtime.log(
            result.status === "error" ? result.message : `Agent ${agentId} already exists.`,
          );
          results.push({ agentId, status: "already-exists" });
        }
      }
      return {
        summary: `Processed creation of ${results.length} agents`,
        applied: results.some(({ status }) => status === "created"),
        details: { results },
      };
    },
  });
}
