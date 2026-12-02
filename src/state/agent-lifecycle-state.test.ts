import { expect, it } from "vitest";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import {
  beginAgentDeletionJournalInDatabase,
  completeAgentDeletionJournalInDatabase,
} from "./agent-deletion-journal.js";
import {
  assertAgentExecutionAllowed,
  getPreparedAgentLifecycleState,
  hydrateAgentLifecycleStates,
  listAgentLifecycleStates,
  readAgentLifecycleStateInWorker,
  setAgentArchived,
} from "./agent-lifecycle-state.js";
import { setAgentArchivedInDatabase } from "./agent-lifecycle-state.kernel.js";
import { readAgentLifecycleStateInDatabase } from "./agent-lifecycle-state.read.js";
import { runOpenClawStateWriteTransaction } from "./openclaw-state-db.js";

it("publishes archive and restore without recreating an identity or moving a settled timestamp", async () => {
  await withOpenClawTestState({ scenario: "minimal" }, async (state) => {
    const options = { env: state.env };
    const mutation = { ...options, assertCurrent: () => {} };
    expect(getPreparedAgentLifecycleState("worker", options)).toBeUndefined();
    await hydrateAgentLifecycleStates(["worker", "neighbor"], options);
    expect(() => assertAgentExecutionAllowed("worker", options)).not.toThrow();

    await expect(
      setAgentArchived({ agentId: "worker", archived: true, nowMs: 0 }, mutation),
    ).resolves.toEqual({
      state: { agentId: "worker", archivedAt: 0 },
      changed: true,
      cronStoreKeys: [],
    });
    expect(() => assertAgentExecutionAllowed("worker", options)).toThrow("is archived");
    expect(() => assertAgentExecutionAllowed("neighbor", options)).not.toThrow();
    await expect(
      setAgentArchived({ agentId: "worker", archived: true, nowMs: 42 }, mutation),
    ).resolves.toEqual({
      state: { agentId: "worker", archivedAt: 0 },
      changed: false,
      cronStoreKeys: [],
    });
    await expect(listAgentLifecycleStates(options)).resolves.toEqual([
      { agentId: "worker", archivedAt: 0 },
    ]);

    await expect(
      setAgentArchived({ agentId: "worker", archived: false, nowMs: 73 }, mutation),
    ).resolves.toEqual({ state: { agentId: "worker" }, changed: true, cronStoreKeys: [] });
    await expect(
      setAgentArchived({ agentId: "worker", archived: false, nowMs: 99 }, mutation),
    ).resolves.toEqual({ state: { agentId: "worker" }, changed: false, cronStoreKeys: [] });
    expect(getPreparedAgentLifecycleState("worker", options)).toEqual({ agentId: "worker" });
    await expect(readAgentLifecycleStateInWorker("worker", options)).resolves.toEqual({
      agentId: "worker",
    });
    await expect(listAgentLifecycleStates(options)).resolves.toEqual([]);
  });
});

it("rolls back the archive row and its execution fact when the shared transaction fails", async () => {
  await withOpenClawTestState({ scenario: "minimal" }, async (state) => {
    const options = { env: state.env };
    await hydrateAgentLifecycleStates(["worker"], options);
    expect(() =>
      runOpenClawStateWriteTransaction(({ db }) => {
        setAgentArchivedInDatabase(db, { agentId: "worker", archived: true, nowMs: 17 });
        throw new Error("Synthetic failure after lifecycle mutation");
      }, options),
    ).toThrow("Synthetic failure after lifecycle mutation");
    // Rollback invalidates prepared facts; execution reenters its owning async preparation.
    await expect(readAgentLifecycleStateInWorker("worker", options)).resolves.toEqual({
      agentId: "worker",
    });
    expect(() => assertAgentExecutionAllowed("worker", options)).not.toThrow();
    expect(
      runOpenClawStateWriteTransaction(
        ({ db }) => readAgentLifecycleStateInDatabase(db, "worker"),
        options,
      ),
    ).toEqual({ agentId: "worker" });
  });
});

it("releases an archived ID only when its native deletion owner commits completion", async () => {
  await withOpenClawTestState({ scenario: "minimal" }, async (state) => {
    const options = { env: state.env };
    await setAgentArchived(
      { agentId: "worker", archived: true, nowMs: 0 },
      { ...options, assertCurrent: () => {} },
    );
    runOpenClawStateWriteTransaction(
      (database) =>
        beginAgentDeletionJournalInDatabase(database, {
          agentId: "worker",
          operationId: "native-delete",
          agentDir: state.agentDir("worker"),
          workspaceDir: state.path("worker"),
          sessionsDir: state.sessionsDir("worker"),
          deleteFiles: false,
        }),
      options,
    );
    expect(() =>
      runOpenClawStateWriteTransaction((database) => {
        expect(completeAgentDeletionJournalInDatabase(database, "worker", "another-owner")).toBe(
          false,
        );
        expect(completeAgentDeletionJournalInDatabase(database, "worker", "native-delete")).toBe(
          true,
        );
        throw new Error("Synthetic deletion completion rollback");
      }, options),
    ).toThrow("Synthetic deletion completion rollback");
    await expect(readAgentLifecycleStateInWorker("worker", options)).resolves.toEqual({
      agentId: "worker",
      archivedAt: 0,
    });
    runOpenClawStateWriteTransaction(
      (database) => completeAgentDeletionJournalInDatabase(database, "worker", "native-delete"),
      options,
    );
    expect(getPreparedAgentLifecycleState("worker", options)).toEqual({ agentId: "worker" });
    await expect(listAgentLifecycleStates(options)).resolves.toEqual([]);
  });
});
