import { adjustTextareaHeight } from "./components/chat-composer-dom.ts";
import {
  insertComposerDictation,
  type ComposerDictationSelection,
} from "./composer-dictation-text.ts";

/** Caret-aware insertion shared by draft-only dictation surfaces. */
export class ComposerDictationDraft {
  private capturedSelection: ComposerDictationSelection | null = null;

  constructor(private readonly readTextarea: () => HTMLTextAreaElement | null) {}

  /**
   * Remembers the live draft and caret before another control takes focus.
   * Recording leaves the draft unchanged. Final insertion uses this snapshot
   * so moving focus to Stop does not lose the writer's selection.
   */
  captureSelection() {
    const target = this.readTextarea();
    this.capturedSelection = target
      ? { start: target.selectionStart, end: target.selectionEnd, value: target.value }
      : null;
    return this.capturedSelection;
  }

  /**
   * The captured element value includes keystrokes not yet committed upward.
   * Writing the final insertion directly grows the box before the next render
   * commits that same value into the page-owned draft.
   */
  insertTranscript(transcript: string, late?: true): string | null {
    const target = this.readTextarea();
    if (!target) {
      return null;
    }
    const captured = this.capturedSelection;
    // Delayed finals must not replace edits made after Stop unlocked this draft.
    const selection =
      captured && (!late || captured.value === target.value)
        ? captured
        : {
            start: late ? target.selectionStart : target.value.length,
            end: late ? target.selectionEnd : target.value.length,
            value: target.value,
          };
    this.capturedSelection = null;
    const insertion = insertComposerDictation(
      selection.value,
      transcript,
      selection.start,
      selection.end,
    );
    if (insertion.value === selection.value) {
      return null;
    }
    target.value = insertion.value;
    adjustTextareaHeight(target);
    queueMicrotask(() => {
      if (!target.isConnected) {
        return;
      }
      target.focus({ preventScroll: true });
      target.selectionStart = insertion.caret;
      target.selectionEnd = insertion.caret;
    });
    return insertion.value;
  }
}
