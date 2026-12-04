import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveDelegatedTaskUsage, resolveWorkerDisplayName } from "./delegated-task-usage.js";

describe("resolveDelegatedTaskUsage", () => {
  it("collects worker, model, time, tokens and a priced cost", () => {
    expect(
      resolveDelegatedTaskUsage({
        worker: "Trend Scout",
        entry: { model: "gpt-6.1", inputTokens: 10, outputTokens: 5, estimatedCostUsd: 0.04 },
        startedAt: 1_000,
        endedAt: 3_500,
      }),
    ).toEqual({
      worker: "Trend Scout",
      model: "gpt-6.1",
      durationMs: 2_500,
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.04,
    });
  });

  it("drops a zero cost, which means no prices rather than a free run", () => {
    expect(
      resolveDelegatedTaskUsage({ entry: { model: "claude-max", estimatedCostUsd: 0 } }),
    ).toEqual({ model: "claude-max" });
  });

  it("returns undefined when nothing is known", () => {
    expect(resolveDelegatedTaskUsage({ entry: {} })).toBeUndefined();
  });
});

describe("resolveWorkerDisplayName", () => {
  const cfg = {
    agents: { list: [{ id: "main" }, { id: "scout", name: "Trend Scout" }] },
  } as OpenClawConfig;

  it("uses the configured name and falls back to the id", () => {
    expect(resolveWorkerDisplayName(cfg, "scout")).toBe("Trend Scout");
    expect(resolveWorkerDisplayName(cfg, "forge")).toBe("forge");
    expect(resolveWorkerDisplayName(cfg, " ")).toBeUndefined();
  });
});
