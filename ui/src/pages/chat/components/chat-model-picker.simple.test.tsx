/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDeviceModelConnectForTests } from "../../../app/guild-app-models.ts";
import { mountSolid } from "../../../test-helpers/mount-solid.ts";
import { flush } from "../../../test-helpers/solid-settle.ts";
import type { ChatModelPickerOption } from "./chat-model-picker-options.ts";
import {
  ChatModelPicker,
  SIMPLE_PICKER_SEARCH_AFTER,
  simpleModelOptions,
} from "./chat-model-picker.tsx";

const option = (
  value: string,
  label: string,
  extra: Partial<ChatModelPickerOption> = {},
): ChatModelPickerOption => ({
  provider: value.split("/")[0]!,
  value,
  commitValue: value,
  label,
  isDefault: false,
  ...extra,
});

// A device workspace with ChatGPT and Claude connected, as the catalog lists it.
const deviceOptions = (): ChatModelPickerOption[] => [
  option("openai/gpt-6-astra", "GPT-6 Astra", { isDefault: true, commitValue: "" }),
  option("openai/gpt-6-astra", "GPT-6 Astra", { recommended: true }),
  option("openai/gpt-6-luna", "GPT-6 Luna", { recommended: true }),
  option("openai/gpt-4.1", "GPT-4.1"),
  option("anthropic/claude-opus-5-5", "Claude Opus 5.5", { recommended: true }),
  option("anthropic/claude-haiku-4", "Claude Haiku 4"),
  option("xai/grok-5", "Grok 5", {
    recommended: true,
    disabled: true,
    unavailableReason: "missing-auth",
  }),
];

async function mount(simple: boolean, modelOptions = deviceOptions(), selected = "") {
  const container = document.createElement("div");
  mountSolid(
    () => (
      <ChatModelPicker
        simple={simple}
        disabled={false}
        modelSelectionLocked={false}
        modelOptions={modelOptions}
        selectedModelValue={selected}
        sessionModelPinned={false}
        sessionKey="main"
        triggerModelLabel="GPT-6 Astra"
        open
        onProviderSettings={vi.fn()}
        accountSection={undefined}
        onModelSelect={vi.fn(async () => {})}
      />
    ),
    { container },
  );
  flush();
  await Promise.resolve();
  await Promise.resolve();
  return container;
}

const visibleNames = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>("[data-chat-model-option]")]
    .filter((row) => !row.hidden)
    .map((row) => row.querySelector(".chat-controls__model-option-name")?.textContent);

it("the short picker is one flat list of every usable model, smartest first, default tagged and checked", async () => {
  const container = await mount(true);
  expect(visibleNames(container)).toEqual([
    "Claude Opus 5.5",
    "GPT-6 Astra",
    "GPT-4.1",
    "GPT-6 Luna",
    "Claude Haiku 4",
  ]);
  const rows = [...container.querySelectorAll<HTMLButtonElement>("[data-chat-model-option]")];
  expect(rows.filter((row) => row.getAttribute("data-chat-model-default") === "true")).toEqual([
    rows[1],
  ]);
  expect(rows[1]!.getAttribute("aria-selected")).toBe("true");
  expect(rows[1]!.querySelector(".chat-controls__model-state-label--default")).not.toBeNull();
  expect(rows[1]!.querySelector(".chat-controls__inline-select-check")).not.toBeNull();
  expect(rows[0]!.querySelector(".chat-controls__inline-select-check")).toBeNull();
  // No provider groups, Subscription/API badges, settings, account row or "All models".
  expect(container.querySelector("[data-chat-model-provider-group]")).toBeNull();
  expect(container.querySelector("[data-chat-model-more-toggle]")).toBeNull();
  expect(container.querySelector(".chat-controls__model-option-meta")).toBeNull();
  expect(container.querySelector("[data-chat-model-provider-settings]")).toBeNull();
  expect(container.textContent).not.toMatch(/All models|Subscription|Account/);
  // A short list needs no search.
  expect(container.querySelector<HTMLElement>("[data-chat-model-simple-search]")!.hidden).toBe(
    true,
  );
});

it("the short picker keeps the current model, and shows search only for a long list", async () => {
  expect(
    simpleModelOptions({
      modelOptions: deviceOptions(),
      selectedModelValue: "anthropic/claude-haiku-4",
    }).map((entry) => entry.label),
  ).toEqual(["Claude Opus 5.5", "GPT-6 Astra", "GPT-4.1", "GPT-6 Luna", "Claude Haiku 4"]);
  const many = Array.from({ length: SIMPLE_PICKER_SEARCH_AFTER + 1 }, (_, index) =>
    option(`openai/m${index}`, `Model ${index}`, { recommended: true }),
  );
  const container = await mount(true, many, "openai/m0");
  expect(container.querySelector<HTMLElement>("[data-chat-model-simple-search]")!.hidden).toBe(
    false,
  );
});

it("elsewhere the full picker is unchanged", async () => {
  const container = await mount(false);
  expect(container.querySelector("[data-chat-model-provider-group]")).not.toBeNull();
  expect(container.querySelector("[data-chat-model-simple]")).toBeNull();
});

it("the short picker shows names only: no runtime tag or context size, the Default badge stays", async () => {
  const cloud = [
    option("guild-metered-provider/harness-gpt61-sol", "GPT-6.1 Sol", {
      isDefault: true,
      commitValue: "",
      agentRuntime: "openclaw",
      agentRuntimeId: "openclaw",
      contextWindow: 128_000,
    }),
    option("guild-metered-provider/harness-pilot", "GPT-4.1 mini", {
      recommended: true,
      agentRuntime: "openclaw",
      agentRuntimeId: "openclaw",
      contextWindow: 128_000,
    }),
  ];
  const simple = await mount(true, cloud);
  expect(visibleNames(simple)).toEqual(["GPT-6.1 Sol", "GPT-4.1 mini"]);
  expect(simple.querySelector(".chat-controls__model-option-meta")).toBeNull();
  expect(simple.querySelector(".chat-controls__model-menu")?.textContent).not.toMatch(
    /OpenClaw|128k/,
  );
  expect(simple.querySelector(".chat-controls__model-state-label--default")).not.toBeNull();
  // The full picker still shows them.
  const full = await mount(false, cloud);
  expect(full.querySelector(".chat-controls__model-option-meta")?.textContent).toMatch(/128k/);
});

it("orders the Guild Cloud Azure set smartest first", () => {
  const azure = [
    option("guild-metered-provider/harness-gpt41-mini", "GPT-4.1 mini"),
    option("guild-metered-provider/harness-gpt54", "GPT-5.4"),
    option("guild-metered-provider/harness-gpt6-sol", "GPT-6 Sol"),
    option("guild-metered-provider/harness-gpt41", "GPT-4.1"),
    option("guild-metered-provider/harness-gpt54-mini", "GPT-5.4 mini"),
    option("guild-metered-provider/harness-gpt55", "GPT-5.5", { isDefault: true, commitValue: "" }),
    option("guild-metered-provider/harness-gpt61-sol", "GPT-6.1 Sol"),
  ];
  expect(
    simpleModelOptions({ modelOptions: azure, selectedModelValue: "" }).map((row) => row.label),
  ).toEqual([
    "GPT-6.1 Sol",
    "GPT-6 Sol",
    "GPT-5.5",
    "GPT-5.4",
    "GPT-4.1",
    "GPT-5.4 mini",
    "GPT-4.1 mini",
  ]);
});

it("lists a model once even when it has runtime alternatives", () => {
  const rows = simpleModelOptions({
    modelOptions: [
      option("openai/gpt-6-sol", "GPT-6 Sol"),
      option("openai/gpt-6-sol", "GPT-6 Sol", {
        agentRuntime: "codex",
        runtimeOverride: "codex",
      }),
      option("anthropic/claude-sonnet-5", "Claude Sonnet 5"),
    ],
    selectedModelValue: "anthropic/claude-sonnet-5",
  });
  expect(rows.map((row) => [row.label, row.runtimeOverride])).toEqual([
    ["GPT-6 Sol", undefined],
    ["Claude Sonnet 5", undefined],
  ]);
});

it("the short picker's rows carry no runtime name, even for screen readers", async () => {
  const container = await mount(true, [
    option("openai/gpt-6-sol", "GPT-6 Sol", {
      agentRuntime: "openclaw",
      agentRuntimeId: "openclaw",
    }),
  ]);
  const row = container.querySelector<HTMLButtonElement>("[data-chat-model-option]")!;
  expect(row.getAttribute("aria-label")).toBe("GPT-6 Sol");
  expect(row.closest("openclaw-tooltip")).toBeNull();
});

describe("Guild for Mac connect rows", () => {
  beforeEach(() => resetDeviceModelConnectForTests());
  afterEach(() => {
    resetDeviceModelConnectForTests();
    vi.unstubAllGlobals();
  });

  function stubBridge(canConnect: boolean) {
    const connect = vi.fn();
    vi.stubGlobal("guildApp", { models: { canConnect: vi.fn(async () => canConnect), connect } });
    return connect;
  }

  const rowsAfterBridge = async (modelOptions: ChatModelPickerOption[]) => {
    const container = await mount(true, modelOptions);
    await Promise.resolve();
    flush();
    return container;
  };

  it("adds Claude last when it is not connected, and opens Connect for it", async () => {
    const connect = stubBridge(true);
    const container = await rowsAfterBridge([option("openai/gpt-6-sol", "GPT-6 Sol")]);
    const rows = [...container.querySelectorAll<HTMLButtonElement>("[data-chat-model-connect]")];
    expect(rows.map((row) => row.textContent?.trim())).toEqual(["Add Claude models"]);
    const options = container.querySelector("[data-chat-model-simple]")!;
    expect(options.lastElementChild).toBe(rows[0]);
    rows[0]!.click();
    expect(connect).toHaveBeenCalledExactlyOnceWith("claude");
  });

  it("offers both when neither ChatGPT nor Claude is connected", async () => {
    stubBridge(true);
    const container = await rowsAfterBridge([
      option("anthropic/claude-opus-5", "Claude Opus 5", {
        disabled: true,
        unavailableReason: "missing-auth",
      }),
    ]);
    expect(
      [...container.querySelectorAll("[data-chat-model-connect]")].map((row) =>
        row.getAttribute("data-chat-model-connect"),
      ),
    ).toEqual(["claude", "chatgpt"]);
  });

  it("shows no connect rows when both are connected, on Guild Cloud, or in a browser", async () => {
    stubBridge(true);
    const both = await rowsAfterBridge(deviceOptions());
    expect(both.querySelector("[data-chat-model-connect]")).toBeNull();
    resetDeviceModelConnectForTests();
    stubBridge(false);
    const cloud = await rowsAfterBridge([option("openai/gpt-6-sol", "GPT-6 Sol")]);
    expect(cloud.querySelector("[data-chat-model-connect]")).toBeNull();
    resetDeviceModelConnectForTests();
    vi.unstubAllGlobals();
    const browser = await rowsAfterBridge([option("openai/gpt-6-sol", "GPT-6 Sol")]);
    expect(browser.querySelector("[data-chat-model-connect]")).toBeNull();
  });
});
