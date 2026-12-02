// Load the native Gateway during collection, outside the user-journey deadline.
import "../../agents/prepared-model-runtime.js";
import "../server-start.js";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type {
  AgentsListResult,
  AgentsLifecycleResult,
} from "../../../packages/gateway-protocol/src/index.js";
import { createAgent } from "../../agents/agent-create.js";
import { loadAuthProfileStoreWithoutExternalProfilesAsync } from "../../agents/auth-profiles.js";
import { subagentRuns } from "../../agents/subagents/registry/subagent-registry-memory.js";
import type { SubagentRunRecord } from "../../agents/subagents/registry/subagent-registry.types.js";
import { captureRuntimeConfigAsyncReader, resetConfigRuntimeState } from "../../config/config.js";
import { hasMainSessionRecoveryClaim } from "../../config/sessions/restart-recovery-state.js";
import { replaceSessionEntry } from "../../config/sessions/session-accessor.sqlite-entry.js";
import {
  readSessionEntryReadOnlyInWorker,
  readSessionEntrySummariesInWorker,
} from "../../config/sessions/session-entry-read-runtime.js";
import { hasQueuedSessionInputs } from "../../config/sessions/session-pending-input-history.js";
import type { InternalSessionEntry } from "../../config/sessions/types.js";
import { acquireGatewayLock } from "../../infra/gateway-lock.js";
import { revokeSqliteDatabaseAdmissionsForPath } from "../../infra/sqlite-database-admission.js";
import { appendSessionTranscriptMessageByIdentity } from "../../plugin-sdk/session-transcript-runtime.js";
import { beginSessionWorkAdmission } from "../../sessions/session-lifecycle-admission.js";
import { getPreparedAgentLifecycleState } from "../../state/agent-lifecycle-state.js";
import { resolveOpenClawStateSqlitePath } from "../../state/openclaw-state-db.paths.js";
import { withOpenClawTestState } from "../../test-utils/openclaw-test-state.js";
import { acquireTestPortBlock } from "../../test-utils/port-claims.js";
import { startGatewayServer } from "../server.js";
import { connectGatewayClient, disconnectGatewayClient } from "../test-helpers.e2e.js";

type TestClient = Awaited<ReturnType<typeof connectGatewayClient>>;
type RunningGateway = {
  server: Awaited<ReturnType<typeof startGatewayServer>>;
  owner: NonNullable<Awaited<ReturnType<typeof acquireGatewayLock>>>;
  client: TestClient;
};

let scenarioWork: Promise<void> | undefined;
afterEach(async () => {
  // Join a timed-out scenario before its disposable environment can be replaced.
  try {
    await scenarioWork;
  } finally {
    scenarioWork = undefined;
    vi.restoreAllMocks();
  }
});

it("archives an idle worker, retains readable work across restart, and restores the same identity without execution", async () => {
  const startedAt = performance.now();
  const phase = (name: string) =>
    console.info(
      `[worker-archive-proof] ${name} after ${Math.round(performance.now() - startedAt)}ms`,
    );
  const externalFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    throw new Error("External HTTP and inference are forbidden in worker lifecycle proof");
  });
  scenarioWork = withOpenClawTestState(
    {
      label: "worker-archive-native",
      env: {
        OPENCLAW_TEST_MINIMAL_GATEWAY: "0",
        OPENCLAW_SKIP_CHANNELS: "1",
        OPENCLAW_SKIP_GMAIL_WATCHER: "1",
        OPENCLAW_SKIP_CRON: "1",
        OPENCLAW_SKIP_CANVAS_HOST: "1",
        OPENCLAW_SKIP_BROWSER_CONTROL_SERVER: "1",
        OPENCLAW_SKIP_PROVIDERS: "1",
        OPENCLAW_DISABLE_BUNDLED_PLUGINS: "1",
        OPENCLAW_GATEWAY_STARTUP_TRACE: "1",
      },
    },
    async (state) => {
      const agentId = "archive-probe";
      const workspace = state.path("workspace-probe");
      const token = "synthetic-archive-token";
      await state.writeConfig({
        gateway: { mode: "local", auth: { mode: "token", token } },
        models: { catalogRefresh: { enabled: false } },
        agents: {
          ownership: "explicit",
          defaults: { model: "openai/gpt-4.1", skipBootstrap: true, heartbeat: { every: "0m" } },
          entries: { keeper: { workspace: state.workspaceDir } },
        },
        plugins: { slots: { memory: "none" } },
      });
      await captureRuntimeConfigAsyncReader()();
      // Creation and auth seeding hold offline fixture custody; lifecycle actions below use RPC.
      expect(
        await createAgent({
          name: agentId,
          workspace,
          skipBootstrap: true,
          entry: {
            id: agentId,
            params: { integrationFixture: { connectionId: "synthetic-expired-connection" } },
          },
        }),
      ).toMatchObject({ status: "created", agentId });
      const expiredCredential = {
        type: "oauth",
        provider: "synthetic-integration",
        access: "synthetic-expired-access",
        refresh: "synthetic-expired-refresh",
        expires: 1,
      };
      await state.writeAuthProfiles(
        { version: 1, profiles: { "synthetic-expired": expiredCredential } },
        agentId,
      );
      await fs.writeFile(path.join(workspace, "result.txt"), "Synthetic read-only result: blue.\n");
      const claim = await acquireTestPortBlock({ offsets: [0, 1, 2, 3, 4] });
      let running: RunningGateway | undefined;
      const start = async () => {
        const owner = await acquireGatewayLock({
          env: state.env,
          port: claim.port,
          allowInTests: true,
        });
        if (!owner) {
          throw new Error("Disposable Gateway state owner was not acquired");
        }
        const server = await startGatewayServer(claim.port, {
          gatewayStateOwner: owner,
          // Native mutations must apply directly; unexpected recovery invalidates this proof.
          hotReloadRecovery: (reason) => {
            throw new Error(`Unexpected test Gateway recovery: ${reason}`);
          },
          bind: "loopback",
          auth: { mode: "token", token },
          controlUiEnabled: false,
        });
        await server.startupSettled;
        const client = await connectGatewayClient({
          url: `ws://127.0.0.1:${claim.port}`,
          token,
          scopes: ["operator.admin", "operator.read", "operator.write"],
        });
        running = { server, owner, client };
        return client;
      };
      const stop = async () => {
        const current = running;
        running = undefined;
        if (current) {
          try {
            await disconnectGatewayClient(current.client);
          } finally {
            await current.server.close({ reason: "disposable worker lifecycle restart" });
            await current.owner.release();
          }
        }
      };
      const roster = (client: TestClient, archived?: boolean | "all") =>
        client.request<AgentsListResult>("agents.list", archived === undefined ? {} : { archived });
      const assertNoPendingExecution = async () => {
        const storePath = path.join(state.sessionsDir(agentId), "sessions.json");
        const entries = await readSessionEntrySummariesInWorker({
          agentId,
          env: state.env,
          storePath,
        });
        for (const { sessionKey, entry } of entries) {
          expect(hasMainSessionRecoveryClaim(entry), sessionKey).toBe(false);
          await expect(
            hasQueuedSessionInputs({
              agentId,
              env: state.env,
              storePath,
              sessionKey,
              sessionId: entry.sessionId,
            }),
          ).resolves.toBe(false);
        }
      };
      try {
        phase("disposable worker created; starting Gateway");
        let client = await start();
        phase("Gateway ready; preparing retained history and busy work");
        const instruction =
          "Remember the synthetic blue preference. Never perform external actions.\n";
        await client.request("agents.files.set", {
          agentId,
          name: "AGENTS.md",
          content: instruction,
          expectedWorkspace: workspace,
        });
        const session = await client.request<{ key: string; sessionId: string }>(
          "sessions.create",
          { agentId, key: `agent:${agentId}:synthetic` },
        );
        const individual = await client.request<{ key: string; sessionId: string }>(
          "sessions.create",
          { agentId, key: `agent:${agentId}:individually-archived` },
        );
        const recovery = await client.request<{ key: string; sessionId: string }>(
          "sessions.create",
          { agentId, key: `agent:${agentId}:pending-recovery` },
        );
        for (const message of [
          { role: "user", content: "Remember synthetic blue." },
          { role: "assistant", content: "Synthetic read-only result: blue." },
        ]) {
          await appendSessionTranscriptMessageByIdentity({
            agentId,
            sessionId: session.sessionId,
            sessionKey: session.key,
            storePath: path.join(state.sessionsDir(agentId), "sessions.json"),
            cwd: workspace,
            message,
          });
        }
        await client.request("sessions.patch", {
          key: individual.key,
          expectedSessionId: individual.sessionId,
          archived: true,
        });
        const beforeConfig = await fs.readFile(state.configPath, "utf8");
        const beforeAuth = await loadAuthProfileStoreWithoutExternalProfilesAsync(
          state.agentDir(agentId),
        );
        expect(beforeAuth.profiles["synthetic-expired"]).toEqual(expiredCredential);
        const savedWorker = (await roster(client)).agents.find((agent) => agent.id === agentId);
        expect(savedWorker).toBeDefined();

        const admissionTarget = {
          agentId,
          env: state.env,
          scope: path.join(state.sessionsDir(agentId), "sessions.json"),
          identities: [session.key, session.sessionId],
          owner: Symbol("synthetic-busy-work"),
          serializeOwner: true,
          assertAllowed: () => {},
        };
        const active = await beginSessionWorkAdmission(admissionTarget);
        let queuedAcquired = false;
        const queued = beginSessionWorkAdmission(admissionTarget).then((lease) => {
          queuedAcquired = true;
          return lease;
        });
        try {
          await expect(client.request("agents.archive", { agentId })).rejects.toThrow(
            /active|queued/i,
          );
          expect(active.isActive()).toBe(true);
          expect(queuedAcquired).toBe(false);
        } finally {
          active.release();
          (await queued).release();
        }

        const delegated: SubagentRunRecord = {
          runId: "synthetic-archive-delegation",
          childSessionKey: "agent:keeper:subagent:synthetic-archive-child",
          requesterSessionKey: session.key,
          requesterAgentId: agentId,
          requesterDisplayKey: session.key,
          task: "Synthetic retained delegated work; no inference",
          cleanup: "keep",
          createdAt: Date.now(),
          execution: { status: "running", startedAt: Date.now() },
          completion: { required: false },
          delivery: { status: "not_required" },
        };
        subagentRuns.set(delegated.runId, delegated);
        try {
          await expect(client.request("agents.archive", { agentId })).rejects.toThrow(/delegated/i);
          expect(subagentRuns.get(delegated.runId)).toBe(delegated);
          expect(delegated.execution.endedAt).toBeUndefined();
        } finally {
          subagentRuns.delete(delegated.runId);
        }

        const recoveryScope = {
          agentId,
          env: state.env,
          sessionKey: recovery.key,
          storePath: path.join(state.sessionsDir(agentId), "sessions.json"),
        };
        const originalRecovery = await readSessionEntryReadOnlyInWorker(recoveryScope);
        if (!originalRecovery) {
          throw new Error("Native recovery fixture session was not persisted");
        }
        const pendingRecovery: InternalSessionEntry = {
          ...originalRecovery,
          status: "interrupted",
          abortedLastRun: true,
          mainRestartRecovery: {
            cycleId: "synthetic-recovery",
            revision: 1,
            chargedAttempts: 3,
            tombstone: { reason: "Synthetic recovery requires explicit review" },
          },
        };
        await replaceSessionEntry(recoveryScope, pendingRecovery);
        await expect(client.request("agents.archive", { agentId })).rejects.toThrow(
          /pending recovery/i,
        );
        expect(
          (await readSessionEntryReadOnlyInWorker(recoveryScope))?.mainRestartRecovery,
        ).toEqual(pendingRecovery.mainRestartRecovery);
        await replaceSessionEntry(recoveryScope, originalRecovery);

        phase("active, queued, delegated and pending recovery work refused");
        const archived = await client.request<AgentsLifecycleResult>("agents.archive", { agentId });
        expect(archived).toMatchObject({ ok: true, agentId, archivedAt: expect.any(Number) });
        await expect(client.request("agents.archive", { agentId })).resolves.toEqual(archived);
        expect((await roster(client)).agents.some((agent) => agent.id === agentId)).toBe(false);
        expect((await roster(client, true)).agents.find((agent) => agent.id === agentId)).toEqual({
          ...savedWorker,
          archivedAt: archived.archivedAt,
        });
        expect((await roster(client, "all")).agents.some((agent) => agent.id === agentId)).toBe(
          true,
        );
        expect(
          JSON.stringify(await client.request("chat.history", { sessionKey: session.key })),
        ).toContain("Synthetic read-only result: blue.");
        await expect(
          client.request("chat.send", {
            sessionKey: session.key,
            message: "Do not execute",
            idempotencyKey: "synthetic-archived-chat",
          }),
        ).rejects.toThrow(/archived/i);
        await expect(
          client.request("agent", {
            agentId,
            message: "Do not execute",
            idempotencyKey: "synthetic-archived-agent",
          }),
        ).rejects.toThrow(/archived/i);
        // Retained recovery facts remain readable, but an archived worker cannot consume them.
        await replaceSessionEntry(recoveryScope, pendingRecovery);
        await expect(
          client.request("sessions.recover", { key: recovery.key, agentId }),
        ).rejects.toThrow(/archived/i);
        const refusedRecovery = await readSessionEntryReadOnlyInWorker(recoveryScope);
        expect(refusedRecovery?.sessionId).toBe(recovery.sessionId);
        expect(refusedRecovery?.mainRestartRecovery).toEqual(pendingRecovery.mainRestartRecovery);
        await replaceSessionEntry(recoveryScope, originalRecovery);
        await assertNoPendingExecution();

        phase("worker archived; history readable and execution refused; restarting Gateway");
        await stop();
        resetConfigRuntimeState();
        // Discard process admissions after disposal, so restart must hydrate the durable archive row.
        revokeSqliteDatabaseAdmissionsForPath(resolveOpenClawStateSqlitePath(state.env));
        expect(getPreparedAgentLifecycleState(agentId, { env: state.env })).toBeUndefined();
        client = await start();
        phase("restarted Gateway ready; checking durable archive and restoring");
        expect(
          (await roster(client, true)).agents.find((agent) => agent.id === agentId)?.archivedAt,
        ).toBe(archived.archivedAt);
        expect(
          JSON.stringify(await client.request("chat.history", { sessionKey: session.key })),
        ).toContain("Synthetic read-only result: blue.");
        await expect(
          client.request("chat.send", {
            sessionKey: session.key,
            message: "Still do not execute",
            idempotencyKey: "synthetic-archived-after-restart",
          }),
        ).rejects.toThrow(/archived/i);
        await assertNoPendingExecution();
        await expect(client.request("agents.restore", { agentId })).resolves.toEqual({
          ok: true,
          agentId,
        });
        const restoredWork = await beginSessionWorkAdmission({
          ...admissionTarget,
          owner: Symbol("synthetic-restored-work"),
        });
        try {
          expect(restoredWork.isActive()).toBe(true);
        } finally {
          restoredWork.release();
        }
        await expect(client.request("agents.restore", { agentId })).resolves.toEqual({
          ok: true,
          agentId,
        });
        await assertNoPendingExecution();
        expect((await roster(client)).agents.filter((agent) => agent.id === agentId)).toEqual([
          savedWorker,
        ]);
        expect((await roster(client, true)).agents.some((agent) => agent.id === agentId)).toBe(
          false,
        );
        expect(
          JSON.stringify(await client.request("chat.history", { sessionKey: session.key })),
        ).toContain("Synthetic read-only result: blue.");
        expect(
          JSON.stringify(await client.request("sessions.list", { agentId, archived: true })),
        ).toContain(individual.sessionId);
        expect(
          JSON.stringify(await client.request("sessions.list", { agentId, archived: false })),
        ).toContain(session.sessionId);
        expect(await fs.readFile(path.join(workspace, "AGENTS.md"), "utf8")).toBe(instruction);
        expect(await fs.readFile(path.join(workspace, "result.txt"), "utf8")).toBe(
          "Synthetic read-only result: blue.\n",
        );
        expect(await fs.readFile(state.configPath, "utf8")).toBe(beforeConfig);
        expect(
          (await loadAuthProfileStoreWithoutExternalProfilesAsync(state.agentDir(agentId)))
            .profiles,
        ).toEqual(beforeAuth.profiles);
        expect(externalFetch).not.toHaveBeenCalled();
        phase("same worker restored; retained data and untouched expired access verified");
      } finally {
        await stop();
        await claim.release();
      }
    },
  );
  await scenarioWork;
}, 120000);
