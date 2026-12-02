import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import { clearRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import { SQLITE_IDLE_HANDLE_TTL_MS } from "../infra/sqlite-handle-lifecycle.js";
import { readDatabasePathIdentitySync } from "../infra/sqlite-worker-identity.js";
import {
  markGatewayRestartDraining,
  resetGatewayWorkAdmission,
} from "../process/gateway-work-admission.js";
import { createDeferredCore } from "../shared/deferred.js";
import {
  closeOpenClawAgentDatabaseByPathAsync,
  closeOpenClawAgentDatabasesAsync,
} from "./openclaw-agent-db-lifecycle.js";
import type { AgentDatabaseRequestExecutionSource } from "./openclaw-agent-execution-admission-contract.js";
import * as native from "./openclaw-agent-execution-native.js";
import { MAX_IDLE_EXECUTORS } from "./openclaw-agent-execution-owner.js";
import { captureOpenClawAgentDatabaseExecution } from "./openclaw-agent-execution.js";
import { closeOpenClawStateDatabaseAsync } from "./openclaw-state-db.js";

const tempDirs = useAutoCleanupTempDirTracker((cleanup) =>
  afterEach(async () => {
    await closeOpenClawAgentDatabasesAsync();
    await closeOpenClawStateDatabaseAsync();
    resetGatewayWorkAdmission();
    clearRuntimeConfigSnapshot();
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
  }),
);
const opened: { agentId: string; close: ReturnType<typeof vi.fn<() => Promise<void>>> }[] = [];
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  vi.useFakeTimers();
  env = { OPENCLAW_STATE_DIR: fs.realpathSync(tempDirs.make("agent-idle-")) };
  opened.length = 0;
  // Exercise the real borrow/release owner without booting native workers for timer tests.
  vi.spyOn(native, "createAgentDatabaseNativeGeneration").mockImplementation((agentId) => {
    const close = vi.fn(async () => {});
    opened.push({ agentId, close });
    return {
      close,
      run: async () => undefined,
      failure: () => undefined,
      isPrepared: () => false,
      getPendingPreparation: () => undefined,
      captureClaim: () => {
        throw new Error("Unused native claim");
      },
    };
  });
});

const source: AgentDatabaseRequestExecutionSource = {
  assertCurrent() {},
  createAdmission() {
    throw new Error("Native workers are isolated in this lifecycle fixture");
  },
};

function capture(agentId: string) {
  return captureOpenClawAgentDatabaseExecution({ agentId, env });
}

async function use(agentId: string) {
  const execution = capture(agentId);
  await execution.prepare(source);
  await execution.release();
  return execution;
}

const roster = (count: number, prefix = "agent") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);

function closedAgents() {
  return opened.filter(({ close }) => close.mock.calls.length > 0).map(({ agentId }) => agentId);
}

it("keeps a shared creating owner out of idle eviction until its last borrower releases", async () => {
  const options = {
    agentId: "creating",
    env,
    path: path.join(env.OPENCLAW_STATE_DIR!, "creating.sqlite"),
  };
  const constraints = { expectedCreationIdentity: readDatabasePathIdentitySync(options.path) };
  const first = captureOpenClawAgentDatabaseExecution(options, constraints);
  const joining = captureOpenClawAgentDatabaseExecution(options, constraints);
  try {
    await first.prepare(source);
    await first.release();
    const agents = roster(MAX_IDLE_EXECUTORS + 1);
    for (const agentId of agents) {
      await use(agentId);
    }
    expect(closedAgents()).toEqual([agents[0]]);
    await joining.prepare(source);
    expect(opened.filter(({ agentId }) => agentId === "creating")).toHaveLength(1);
    const ordinary = captureOpenClawAgentDatabaseExecution(options);
    try {
      await expect(ordinary.prepare(source)).rejects.toThrow(/captured creating reference/);
    } finally {
      await ordinary.release();
    }
  } finally {
    await Promise.allSettled([first.release(), joining.release()]);
  }
});

it("expires each executor independently and refreshes only the borrowed one", async () => {
  const first = await use("first");
  const terminal = vi.fn();
  first.onTerminal(terminal);
  await vi.advanceTimersByTimeAsync(SQLITE_IDLE_HANDLE_TTL_MS / 2);
  await use("second");
  await use("first");
  await vi.advanceTimersByTimeAsync(SQLITE_IDLE_HANDLE_TTL_MS / 2);
  expect(closedAgents()).toEqual([]);
  await vi.advanceTimersByTimeAsync(SQLITE_IDLE_HANDLE_TTL_MS / 2);
  expect(closedAgents()).toEqual(["first", "second"]);
  expect(terminal).not.toHaveBeenCalled();
  await use("first");
  expect(opened).toHaveLength(3);
});

it("keeps a team-sized roster warm across repeated workspace-wide passes", async () => {
  // Palette transcript search touches every agent database on each query.
  const agents = roster(31);
  for (let pass = 0; pass < 2; pass++) {
    for (const agentId of agents) {
      await use(agentId);
    }
  }
  expect(opened).toHaveLength(agents.length);
  expect(closedAgents()).toEqual([]);
});

it("closes all warm executors on restart drain", async () => {
  for (const agentId of ["first", "second", "third", "fourth"]) {
    await use(agentId);
  }
  expect(closedAgents()).toEqual([]);
  markGatewayRestartDraining();
  await vi.advanceTimersByTimeAsync(0);
  expect(closedAgents()).toEqual(["first", "second", "third", "fourth"]);
  expect(opened.every(({ close }) => close.mock.calls.length === 1)).toBe(true);
});

it("retires only the selected physical store and shares its directory alias", async () => {
  const first = await use("first");
  await use("second");
  fs.mkdirSync(path.dirname(first.path), { recursive: true });
  const alias = path.join(env.OPENCLAW_STATE_DIR!, "alias");
  fs.symlinkSync(
    path.dirname(first.path),
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const borrowed = captureOpenClawAgentDatabaseExecution({
    agentId: "first",
    env,
    path: path.join(alias, path.basename(first.path)),
  });
  await borrowed.prepare(source);
  await borrowed.release();
  expect(opened).toHaveLength(2);
  await closeOpenClawAgentDatabaseByPathAsync(borrowed.path, "first");
  expect(closedAgents()).toEqual(["first"]);
  await use("first");
  await use("second");
  expect(opened.map(({ agentId }) => agentId)).toEqual(["first", "second", "first"]);
});

it("keeps a reborrow live while another idle executor is being evicted", async () => {
  for (const agentId of roster(MAX_IDLE_EXECUTORS)) {
    await use(agentId);
  }
  const evicting = createDeferredCore();
  const entered = createDeferredCore();
  const first = opened[0];
  assert(first);
  first.close.mockImplementationOnce(() => {
    entered.resolve();
    return evicting.promise;
  });
  const overflow = capture("overflow");
  await overflow.prepare(source);
  const releasing = overflow.release();
  await entered.promise;
  const borrowed = capture("overflow");
  evicting.resolve();
  await releasing;
  await borrowed.prepare(source);
  expect(opened).toHaveLength(MAX_IDLE_EXECUTORS + 1);
  expect(closedAgents()).toEqual([first.agentId]);
  await borrowed.release();
});

it("retains failed eviction custody without retaining an over-limit idle executor", async () => {
  for (const agentId of roster(MAX_IDLE_EXECUTORS)) {
    await use(agentId);
  }
  const first = opened[0];
  assert(first);
  first.close.mockRejectedValueOnce(new Error("synthetic cleanup failure"));
  await use("overflow-1");
  expect(closedAgents()).toEqual([first.agentId, "overflow-1"]);
  await use("overflow-2");
  expect(first.close).toHaveBeenCalledTimes(2);
  expect(closedAgents()).toEqual([first.agentId, "overflow-1"]);
});
