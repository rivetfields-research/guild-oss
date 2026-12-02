/* @vitest-environment jsdom */
import { nothing, render } from "lit";
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { waitForSolid } from "../../../test-helpers/solid-settle.ts";
import { createTestTranscript } from "../chat-view.test-helpers.ts";
import { renderChatThread } from "./chat-thread.test-support.ts";
import {
  installTranscriptDomMocks,
  requireElement,
  resetTranscriptTestDom,
  threadProps,
} from "./chat-transcript.test-support.ts";

beforeEach(installTranscriptDomMocks);
afterEach(resetTranscriptTestDom);

const toggleSelector = ".chat-group--work .chat-work-group > button";

async function mountWorkSummary(messages: unknown[]) {
  const props = {
    ...threadProps("pane-work-summary", "agent:main:dashboard:work-summary", messages),
    showToolCalls: true,
  };
  const transcript = createTestTranscript();
  const container = document.body.appendChild(document.createElement("div"));
  const rerender = () => {
    render(renderChatThread(props, transcript), container);
    transcript.hostUpdated();
  };
  props.onRequestUpdate = rerender;
  onTestFinished(() => {
    render(nothing, container);
    transcript.hostDisconnected();
  });
  rerender();
  transcript.hostConnected();
  transcript.hostUpdated();
  await waitForSolid(() => expect(container.querySelector(toggleSelector)).not.toBeNull());
  return { container, toggle: requireElement(container, toggleSelector) };
}

it("keeps the focused work summary toggle through expansion updates", async () => {
  const { container, toggle } = await mountWorkSummary([
    { role: "user", content: "Inspect the workspace", timestamp: 1_000 },
    {
      role: "toolResult",
      toolCallId: "work-focus-read",
      toolName: "read",
      content: "Read complete",
      timestamp: 2_000,
    },
    { role: "assistant", content: "Workspace checked", timestamp: 3_000 },
  ]);
  toggle.focus();
  for (const expanded of [true, false]) {
    toggle.click();
    await waitForSolid(() =>
      expect(container.querySelector(toggleSelector)?.getAttribute("aria-expanded")).toBe(
        String(expanded),
      ),
    );
    expect(container.querySelector(toggleSelector)).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
  }
});

function browserResult(toolCallId: string, timestamp: number, isError: boolean) {
  return {
    role: "toolResult",
    toolName: "browser",
    toolCallId,
    isError,
    content: isError ? "The page did not respond" : "Opened the requested page",
    timestamp,
  };
}

const prompt = { role: "user", content: "Open the expense ledger", timestamp: 1_000 };
const failedAttempts = [
  browserResult("open-ledger", 2_000, true),
  browserResult("find-ledger", 3_000, true),
];

it("invites review of tool errors alongside the final reply and expands their count", async () => {
  const answer = "The expense ledger is open.";
  const { container, toggle } = await mountWorkSummary([
    prompt,
    ...failedAttempts,
    browserResult("retry-ledger", 4_000, false),
    { role: "assistant", content: answer, stopReason: "stop", timestamp: 5_000 },
  ]);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).toContain(answer);
  expect(toggle.textContent?.trim()).toBe("Worked · Review 2 tool errors");

  toggle.click();
  await waitForSolid(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  expect(toggle.textContent?.match(/2 failed/g)).toHaveLength(1);
  expect(toggle.textContent).toContain("3 tool calls");

  toggle.click();
  await waitForSolid(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
  expect(toggle.textContent?.trim()).toBe("Worked · Review 2 tool errors");
  expect(container.textContent).toContain(answer);
});

it("keeps failed attempts visible on the collapsed summary when the turn ends in error", async () => {
  const { toggle } = await mountWorkSummary([
    prompt,
    ...failedAttempts,
    {
      role: "assistant",
      content: "Could not open the expense ledger.",
      stopReason: "error",
      timestamp: 4_000,
    },
  ]);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent?.trim()).toBe("Worked · Review 2 tool errors");
});
