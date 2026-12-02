import path from "node:path";
import { expect, it, vi } from "vitest";
import { replaceSessionEntry } from "../../config/sessions/session-accessor.js";
import { readSessionEntryReadOnlyInWorker } from "../../config/sessions/session-entry-read-runtime.js";
import type { InternalSessionEntry } from "../../config/sessions/types.js";
import { createMockGatewayRecoveryRuntime } from "../../gateway/server-recovery-runtime.test-support.js";
import { setAgentArchived } from "../../state/agent-lifecycle-state.js";
import { withOpenClawTestState } from "../../test-utils/openclaw-test-state.js";
import {
  hasCompletedMainSessionRecoveryOutcome,
  isMainSessionRecoveryPending,
} from "./main-session-recovery-state.js";
import { resumeMainSession } from "./main-session-restart-dispatch.js";
import { recoverStore } from "./main-session-restart-recovery-store.js";

it("leaves an archived worker's completed recovery residue untouched while active workers settle it", async () => {
  await withOpenClawTestState({ scenario: "minimal" }, async (state) => {
    const targetFor = (agentId: string) => ({
      agentId,
      sessionKey: `agent:${agentId}:main`,
      storePath: path.join(state.sessionsDir(agentId), "sessions.json"),
    });
    const archivedTarget = targetFor("archived-probe");
    const activeTarget = targetFor("active-probe");
    const completed: InternalSessionEntry = {
      sessionId: "synthetic-completed-session",
      status: "done",
      updatedAt: 20,
      endedAt: 10,
      abortedLastRun: false,
      lastRunId: "synthetic-completed-run",
      mainRestartRecovery: { cycleId: "completed-cycle", revision: 1, chargedAttempts: 1 },
      restartRecoveryDeliveryRunId: "synthetic-recovery-residue",
      restartRecoveryDeliverySourceRunId: "synthetic-completed-source",
    };
    for (const target of [archivedTarget, activeTarget]) {
      await replaceSessionEntry(target, completed);
    }
    const before = await readSessionEntryReadOnlyInWorker(archivedTarget);
    if (!before) {
      throw new Error("Native completed recovery fixture was not persisted");
    }
    const recoveryState = before.mainRestartRecovery;
    if (!recoveryState) {
      throw new Error("Native completed recovery fixture lost its recovery observation");
    }
    // Completed residue is permitted by Archive's existing idle contract.
    expect(hasCompletedMainSessionRecoveryOutcome(before)).toBe(true);
    expect(isMainSessionRecoveryPending(before, archivedTarget.sessionKey)).toBe(false);
    await setAgentArchived(
      { agentId: archivedTarget.agentId, archived: true, nowMs: 0 },
      { env: state.env, assertCurrent: () => {} },
    );
    const gatewayRuntime = createMockGatewayRecoveryRuntime();
    const scan = (target: ReturnType<typeof targetFor>, onSkipped: ReturnType<typeof vi.fn>) =>
      recoverStore({
        storeAgentId: target.agentId,
        storePath: target.storePath,
        stateDir: state.stateDir,
        handledSessionKeys: new Set(),
        gatewayRuntime,
        onSkipped,
      });

    const archivedSkipped = vi.fn();
    await expect(scan(archivedTarget, archivedSkipped)).resolves.toEqual({
      started: 0,
      settled: 0,
      failed: 0,
      skipped: 1,
    });
    expect(archivedSkipped).toHaveBeenCalledExactlyOnceWith("archived");
    expect(await readSessionEntryReadOnlyInWorker(archivedTarget)).toEqual(before);
    await expect(
      resumeMainSession({
        ...archivedTarget,
        entry: before,
        observation: {
          sessionId: before.sessionId,
          cycleId: recoveryState.cycleId,
          revision: recoveryState.revision,
        },
        recoveryAttempt: recoveryState.chargedAttempts,
        gatewayRuntime,
      }),
    ).resolves.toBe("skipped");
    expect(await readSessionEntryReadOnlyInWorker(archivedTarget)).toEqual(before);

    const activeSkipped = vi.fn();
    await expect(scan(activeTarget, activeSkipped)).resolves.toEqual({
      started: 0,
      settled: 0,
      failed: 0,
      skipped: 1,
    });
    expect(activeSkipped).toHaveBeenCalledExactlyOnceWith("inactive");
    const settled = await readSessionEntryReadOnlyInWorker(activeTarget);
    expect(settled).toMatchObject({
      sessionId: completed.sessionId,
      status: "done",
      abortedLastRun: false,
      lastRunId: completed.lastRunId,
    });
    expect(settled?.mainRestartRecovery).toBeUndefined();
    expect(settled?.restartRecoveryDeliveryRunId).toBeUndefined();
    expect(settled?.restartRecoveryDeliverySourceRunId).toBeUndefined();
    expect(gatewayRuntime.dispatchAgent).not.toHaveBeenCalled();
    expect(gatewayRuntime.dispatchSessionMethod).not.toHaveBeenCalled();
    expect(gatewayRuntime.sendRecoveryNotice).not.toHaveBeenCalled();
  });
});
