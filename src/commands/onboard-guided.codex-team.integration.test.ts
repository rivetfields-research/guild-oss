// Guided onboarding with a synthetic Codex device sign-in: real guided flow,
// config, receipts, activation commit, and setup apply; the provider login,
// inference reply, and Codex plugin install are fixtures (no network, no paid
// inference). The Gateway service is not started (surface "gateway").
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWizardPrompter } from "../../test/helpers/wizard-prompter.js";
import { clearConfigCache, readConfigFileSnapshot } from "../config/config.js";
import { readLocalOnboardingState } from "../state/local-onboarding-state.js";
import { closeOpenClawAgentDatabasesForTest } from "../state/openclaw-agent-db.js";
import {
  closeOpenClawStateDatabaseAsync,
  closeOpenClawStateDatabaseForTest,
} from "../state/openclaw-state-db.js";
import { applySystemAgentSetup } from "../system-agent/setup-apply.js";
import { activateSetupInference } from "../system-agent/setup-inference-activate.js";
import {
  fixture,
  modelRef,
  tempDirs,
} from "../system-agent/setup-inference-activate.test-support.js";
import type { GuidedOnboardingDeps } from "./onboard-guided.js";
import type { OnboardOptions } from "./onboard-types.js";

vi.mock("./onboard-interactive-runner.js", async (importActual) => ({
  ...(await importActual<typeof import("./onboard-interactive-runner.js")>()),
  hasInteractiveOnboardingTty: () => true,
  runInteractiveOnboarding: async (run: () => Promise<void>) => await run(),
}));

afterEach(async () => {
  closeOpenClawAgentDatabasesForTest();
  await closeOpenClawStateDatabaseAsync();
  closeOpenClawStateDatabaseForTest();
  tempDirs.cleanup();
  clearConfigCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const TEAM = ["coordinator", "researcher", "writer", "reviewer"];

async function guided(
  setup: Awaited<ReturnType<typeof fixture>>,
  overrides: Partial<GuidedOnboardingDeps> = {},
  opts: OnboardOptions = {},
) {
  const prompter = createWizardPrompter({
    text: vi.fn(async ({ initialValue }) => initialValue ?? ""),
    confirm: vi.fn(async () => true),
  });
  vi.mocked(prompter.select).mockImplementation(async ({ options, initialValue }) => {
    const values = options.map(({ value }) => value);
    for (const wanted of ["team", "full", "detected-ai", "candidate:codex-cli"]) {
      if (values.includes(wanted)) {
        return wanted;
      }
    }
    return initialValue ?? values[0];
  });
  const launchHatchTui = vi.fn(async () => undefined);
  const deps: GuidedOnboardingDeps = {
    createPrompter: () => prompter,
    detect: async () => ({
      candidates: [
        { kind: "codex-cli", label: "Codex", detail: "detected", modelRef, recommended: true },
      ],
      unavailableCandidates: [],
      manualProviders: [],
      authOptions: [],
      recommendedInstalls: [],
      workspace: setup.workspace,
      setupComplete: false,
    }),
    activate: (params) =>
      setup.runWithMetadata(() =>
        activateSetupInference({
          ...params,
          authChoice: "fixture-login",
          nativeSessionCatalogsEnabled: false,
          deps: setup.deps,
        }),
      ),
    applySetup: (params, hooks) => applySystemAgentSetup({ ...params, surface: "gateway" }, hooks),
    runMemorySetupFlow: async (config) => config,
    runSetupMemoryImportStep: async () => ({ status: "skipped", providers: [] }),
    runAppRecommendations: async ({ config }) => ({ config, commitResult: async () => {} }),
    launchHatchTui,
    ...overrides,
  };
  const { runGuidedOnboarding } = await import("./onboard-guided.js");
  const error = await runGuidedOnboarding(
    { acceptRisk: true, workspace: setup.workspace, tui: true, ...opts },
    { log: vi.fn(), error: vi.fn(), exit: vi.fn() },
    deps,
  ).catch((caught: unknown) => caught);
  return { error, prompter, launchHatchTui };
}

async function expectCompletedTeam(setup: Awaited<ReturnType<typeof fixture>>) {
  const saved = await readConfigFileSnapshot();
  expect(Object.keys(saved.sourceConfig.agents?.entries ?? {})).toEqual(TEAM);
  expect(saved.sourceConfig.gateway?.mode).toBe("local");
  expect(readLocalOnboardingState(setup.configPath)?.status).toBe("completed");
  expect(setup.login).toHaveBeenCalledOnce();
  expect(setup.readProfile()).toBeDefined();
}

describe("guided onboarding with Codex device sign-in", () => {
  it("fresh install creates the selected team", { timeout: 120_000 }, async () => {
    const setup = await fixture({ codex: true, fresh: true, subscription: true });
    const run = await guided(setup);
    expect(run.error).toBeUndefined();
    await expectCompletedTeam(setup);
    expect(run.launchHatchTui).toHaveBeenCalledWith(path.join(setup.workspace, "coordinator"));
  });

  it("retry after interrupted setup reuses the sign-in", { timeout: 120_000 }, async () => {
    const setup = await fixture({ codex: true, fresh: true, subscription: true });
    const first = await guided(setup, {
      applySetup: async () => {
        throw new Error("fixture interruption before provisioning");
      },
    });
    expect(String(first.error)).toContain("Onboarding did not complete");
    expect(readLocalOnboardingState(setup.configPath)).toMatchObject({
      status: "pending",
      teamCoordinatorId: "coordinator",
    });

    const retry = await guided(setup);
    expect(retry.error).toBeUndefined();
    await expectCompletedTeam(setup);
  });

  it("refuses a team over authored workers before sign-in", { timeout: 120_000 }, async () => {
    const setup = await fixture({ codex: true, fresh: true, subscription: true });
    const worker = path.join(setup.workspace, "alice");
    await fs.mkdir(worker, { recursive: true });
    await fs.writeFile(path.join(worker, "NOTES.md"), "alice's notes\n");
    const config = JSON.parse(await fs.readFile(setup.configPath, "utf8"));
    config.gateway = { mode: "local" };
    config.agents.entries = { alice: { name: "Alice", workspace: worker } };
    const authored = `${JSON.stringify(config, null, 2)}\n`;
    await fs.writeFile(setup.configPath, authored);
    clearConfigCache();
    const detect = vi.fn(async () => {
      throw new Error("stop after first-agent selection");
    });

    const flagged = await guided(setup, { detect }, { team: true });
    expect(String(flagged.error)).toContain("An agent roster already exists");
    const offered = await guided(setup, { detect });
    expect(String(offered.error)).toContain("stop after first-agent selection");
    expect(offered.prompter.select).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: "What would you like to create?" }),
    );

    expect(setup.login).not.toHaveBeenCalled();
    const after = JSON.parse(await fs.readFile(setup.configPath, "utf8"));
    expect(after.agents.entries).toEqual(config.agents.entries);
    expect(await fs.readFile(path.join(worker, "NOTES.md"), "utf8")).toBe("alice's notes\n");
  });
});
