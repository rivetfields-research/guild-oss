import { html, render, nothing } from "lit";
import { createSignal } from "solid-js";
/* @vitest-environment jsdom */
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { captureI18nStateForTesting } from "../../i18n/lib/translate.test-support.ts";
import { i18n } from "../../i18n/lib/translate.ts";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { flush, waitForSolid } from "../../test-helpers/solid-settle.ts";
import {
  createComposerContainer,
  createComposerProps,
  resetComposerFixture,
} from "./chat-composer.test-support.ts";
import { solidTemplate } from "./components/chat-composer-controls.ts";
import { LitContent } from "./components/chat-composer-interop.tsx";
import { renderChatComposer } from "./components/chat-composer-render.test-support.ts";
import { getChatComposerState } from "./components/chat-composer-state.ts";
import { reviewPrivateComposerDraft } from "./components/private-composer-recovery-dialog.tsx";

afterEach(() => resetComposerFixture());

function mountComposer(initial: Parameters<typeof renderChatComposer>[0]) {
  const container = document.body.appendChild(createComposerContainer());
  let props = initial;
  const paint = () => render(renderChatComposer(props), container);
  onTestFinished(() => {
    render(nothing, container);
  });
  paint();
  return {
    container,
    update: (next: (previous: typeof props) => typeof props) => {
      props = next(props);
      paint();
    },
  };
}

it("updates composer text on a live locale change without disturbing an IME draft", async () => {
  onTestFinished(captureI18nStateForTesting());
  await i18n.setLocale("en");
  const onDraftChange = vi.fn();
  const props = createComposerProps({
    assistantName: "Locale fixture",
    draft: "Unfinished draft",
    permissionPicker: { canSelectFull: true, onSelect: vi.fn() },
    onDraftChange,
  });
  const view = mountComposer(props);
  view.container
    .querySelector(".chat-controls__permission-picker")!
    .dispatchEvent(new Event("wa-show"));
  flush();
  const textarea = view.container.querySelector("textarea")!;
  const heading = view.container.querySelector(".chat-controls__permission-heading")!;
  expect(heading.textContent).toBe("Execution permissions");
  expect(textarea.placeholder).toBe("Message Locale fixture");

  textarea.focus();
  textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  textarea.value = "Unfinished 日本語";
  textarea.setSelectionRange(11, 14);
  textarea.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  const writes = vi.spyOn(HTMLTextAreaElement.prototype, "value", "set");

  await i18n.setLocale("de");
  flush();

  expect(heading.textContent).toBe("Ausführungsberechtigungen");
  expect(textarea.placeholder).toBe("Nachricht an Locale fixture");
  expect(view.container.querySelector(".chat-controls__permission-heading")).toBe(heading);
  expect(view.container.querySelector("textarea")).toBe(textarea);
  expect(document.activeElement).toBe(textarea);
  expect(textarea.value).toBe("Unfinished 日本語");
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([11, 14]);
  expect(writes).not.toHaveBeenCalled();
  expect(onDraftChange).not.toHaveBeenCalled();
});

it("updates an existing private draft recovery error when the locale changes", async () => {
  onTestFinished(captureI18nStateForTesting());
  await i18n.setLocale("en");
  const controller = new AbortController();
  const review = reviewPrivateComposerDraft({
    text: "Recover this draft",
    attachments: [{ id: "unavailable", fileName: "draft.txt", mimeType: "text/plain" }],
    hasGoal: false,
    pendingReads: 0,
    isCurrent: () => true,
    signal: controller.signal,
  });
  onTestFinished(async () => {
    controller.abort();
    await review;
  });
  const download = await waitForSolid(() => {
    const button = [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Download draft.txt",
    );
    expect(button).toBeDefined();
    return button!;
  });
  download.click();
  flush();
  const error = document.querySelector('[role="alert"]')!;
  expect(error.textContent).toBe(
    "This attachment is no longer available to download. Keep the draft open and recover the original file before discarding it.",
  );

  await i18n.setLocale("de");
  flush();

  expect(document.querySelector('[role="alert"]')).toBe(error);
  expect(error.textContent).toBe(
    "Dieser Anhang kann nicht mehr heruntergeladen werden. Lassen Sie den Entwurf geöffnet und stellen Sie die Originaldatei wieder her, bevor Sie ihn verwerfen.",
  );
});

it("mounts nested Solid content when opaque Lit content changes after mount", async () => {
  const Label = (props: { text: string }) => <b class="nested-label">{props.text}</b>;
  const [value, setValue] = createSignal<unknown>(html`<i>initial</i>`);
  const view = mountSolid(() => <LitContent value={value()} />);

  // Composer updates reach LitContent from its render effect, where nested
  // directives must not create roots without an owner.
  setValue(html`${solidTemplate(Label, { text: "attached" })}`);
  flush();
  await waitForSolid(() =>
    expect(view.container.querySelector(".nested-label")?.textContent).toBe("attached"),
  );

  setValue(html`${solidTemplate(Label, { text: "still reactive" })}`);
  await waitForSolid(() =>
    expect(view.container.querySelector(".nested-label")?.textContent).toBe("still reactive"),
  );
});

it("retains the native input and IME draft across external composer updates", () => {
  let draft = "hello";
  const onDraftChange = vi.fn((value: string) => {
    draft = value;
  });
  const view = mountComposer(
    createComposerProps({
      draft,
      getDraft: () => draft,
      onDraftChange,
    }),
  );
  const textarea = view.container.querySelector("textarea")!;
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
  const setValue = vi.spyOn(HTMLTextAreaElement.prototype, "value", "set");
  const edit = (value: string, composing = false) => {
    nativeValue.set!.call(textarea, value);
    textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText", isComposing: composing }),
    );
  };

  edit("hello there");
  view.update((previous) => ({ ...previous, stream: "Streaming a response", runActive: true }));
  flush();
  expect(view.container.querySelector("textarea")).toBe(textarea);
  expect(textarea.value).toBe("hello there");
  expect(setValue).not.toHaveBeenCalled();

  textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  edit("hello 日本語", true);
  onDraftChange.mockClear();
  view.update((previous) => ({
    ...previous,
    draft: "stale host snapshot",
    stream: "More response",
  }));
  flush();
  expect(view.container.querySelector("textarea")).toBe(textarea);
  expect(textarea.value).toBe("hello 日本語");
  expect(setValue).not.toHaveBeenCalled();
  expect(onDraftChange).not.toHaveBeenCalled();

  textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  expect(onDraftChange).toHaveBeenCalledWith("hello 日本語", undefined);
  expect(setValue).not.toHaveBeenCalled();
});

it("ends the old IME scope without writing into a newly selected session", () => {
  const onOldDraftChange = vi.fn();
  const onNewDraftChange = vi.fn();
  const view = mountComposer(
    createComposerProps({
      sessionKey: "first",
      draft: "first draft",
      onDraftChange: onOldDraftChange,
    }),
  );
  const oldInput = view.container.querySelector("textarea")!;
  oldInput.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  oldInput.value = "unfinished composition";
  oldInput.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));

  view.update((previous) => ({
    ...previous,
    sessionKey: "second",
    draft: "second draft",
    onDraftChange: onNewDraftChange,
  }));
  flush();
  const newInput = view.container.querySelector("textarea")!;
  expect(newInput).not.toBe(oldInput);
  expect(newInput.value).toBe("second draft");
  oldInput.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  oldInput.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
  expect(onOldDraftChange).not.toHaveBeenCalled();
  expect(onNewDraftChange).not.toHaveBeenCalled();
  expect(newInput.value).toBe("second draft");

  newInput.value = "second draft edited";
  newInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  expect(onNewDraftChange).toHaveBeenCalledWith("second draft edited", undefined);
});

it("keeps the open permission picker through parent updates", () => {
  const permissionPicker = { canSelectFull: true, onSelect: vi.fn() };
  const view = mountComposer(createComposerProps({ permissionPicker }));
  const picker = view.container.querySelector<HTMLElement & { open: boolean }>(
    ".chat-controls__permission-picker",
  )!;
  picker.open = true;
  view.update((previous) => ({
    ...previous,
    stream: "More response",
    permissionPicker: { ...permissionPicker },
  }));
  flush();
  expect(view.container.querySelector(".chat-controls__permission-picker")).toBe(picker);
  expect(picker.open).toBe(true);
});

it("keeps streaming speech out of the draft across reactive composer updates", () => {
  const onSend = vi.fn();
  const onDraftChange = vi.fn();
  const props = createComposerProps({
    draft: "Editable beginning",
    onToggleRealtimeTalk: vi.fn(),
    onSend,
    onDraftChange,
  });
  const view = mountComposer(props);
  const controller = getChatComposerState(props.paneId).dictation;
  if (!controller) {
    throw new Error("Expected composer dictation controller");
  }
  const active = vi.spyOn(controller, "active", "get").mockReturnValue(true);
  const locked = vi.spyOn(controller, "locksComposer", "get").mockReturnValue(true);
  const transcript = vi.spyOn(controller, "transcript", "get").mockReturnValue("partial speech");
  view.update((previous) => ({ ...previous, stream: "Assistant update" }));
  flush();
  const textarea = view.container.querySelector("textarea")!;
  expect(textarea.value).toBe("Editable beginning");
  expect(textarea.readOnly).toBe(true);
  expect(view.container.textContent).not.toContain("partial speech");
  expect(view.container.querySelector(".chat-send-btn--dictation-commit")).toBeNull();

  transcript.mockReturnValue("corrected final speech");
  view.update((previous) => ({ ...previous, stream: "Another assistant update" }));
  flush();
  expect(view.container.querySelector("textarea")).toBe(textarea);
  expect(textarea.value).toBe("Editable beginning");
  expect(view.container.textContent).not.toContain("corrected final speech");
  expect(onDraftChange).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();

  active.mockReturnValue(false);
  locked.mockReturnValue(false);
  view.update((previous) => ({ ...previous, stream: "Recording cancelled" }));
  flush();
  expect(textarea.value).toBe("Editable beginning");
  expect(textarea.readOnly).toBe(false);
  expect(onSend).not.toHaveBeenCalled();
});
