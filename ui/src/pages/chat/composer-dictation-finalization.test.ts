// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient, GatewayEventFrame } from "../../api/gateway.ts";
import * as toast from "../../lib/toast.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { MockAudioContext, processors } from "./composer-dictation.test-fixtures.ts";
import { ComposerDictationController } from "./composer-dictation.ts";

type GatewayListener = (event: GatewayEventFrame) => void;
const listeners = new Set<GatewayListener>();
let request: ReturnType<
  typeof vi.fn<(method: string, params: Record<string, unknown>) => Promise<unknown>>
>;

function emit(payload: Record<string, unknown>): void {
  for (const listener of listeners) {
    listener({ event: "talk.event", payload } as GatewayEventFrame);
  }
}

function createHarness() {
  const onCommit = vi.fn();
  const onError = vi.fn();
  const client = {
    connected: true,
    connectionGeneration: 1,
    addEventListener: (listener: GatewayListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    request,
  } as unknown as GatewayBrowserClient;
  const options = {
    client,
    connected: true,
    enabled: true,
    realtimeTalkActive: false,
    onCommit,
    onError,
    onStateChange: vi.fn(),
  };
  return { controller: new ComposerDictationController(options), onCommit, onError, options };
}

async function start(controller: ComposerDictationController) {
  expect(controller.startDirect()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  await waitForFast(() =>
    expect(request).toHaveBeenCalledWith("talk.session.create", expect.anything()),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  processors.length = 0;
  request = vi.fn(async (method) =>
    method === "talk.session.create"
      ? {
          sessionId: "dictation-1",
          transcriptionSessionId: "dictation-1",
          audio: { inputEncoding: "g711_ulaw", inputSampleRateHz: 8000 },
        }
      : { ok: true },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => ({
        getTracks: () => [Object.assign(new EventTarget(), { stop: vi.fn() })],
      }),
    },
  });
  vi.stubGlobal("AudioContext", MockAudioContext);
  vi.stubGlobal(
    "Audio",
    class extends EventTarget {
      src = "";
      pause = vi.fn();
      load = vi.fn();
      removeAttribute = vi.fn();
      play = vi.fn(async () => undefined);
    },
  );
});

afterEach(() => {
  listeners.clear();
  processors.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("streaming draft finalization", () => {
  it("keeps the original draft locked until Stop drains corrected finals once", async () => {
    const { controller, onCommit } = createHarness();
    await start(controller);
    emit({
      transcriptionSessionId: "dictation-1",
      type: "transcript",
      text: "Please keep the first sentence.",
      final: true,
    });
    emit({
      transcriptionSessionId: "dictation-1",
      type: "partial",
      text: "Add a wrong second sentence",
    });

    const finished = controller.finishActive();
    expect(onCommit).not.toHaveBeenCalled();
    expect(controller.finalizing).toBe(true);
    expect(controller.locksComposer).toBe(true);
    expect(controller.transcript).toBe(
      "Please keep the first sentence. Add a wrong second sentence",
    );
    await waitForFast(() =>
      expect(request).toHaveBeenCalledWith(
        "talk.session.close",
        { sessionId: "dictation-1" },
        { timeoutMs: null },
      ),
    );
    emit({
      transcriptionSessionId: "dictation-1",
      type: "transcript",
      text: "Add the corrected second sentence.",
      final: true,
    });
    expect(onCommit).not.toHaveBeenCalled();
    emit({ transcriptionSessionId: "dictation-1", type: "close", reason: "completed" });

    await expect(finished).resolves.toBe(true);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(
      "Please keep the first sentence. Add the corrected second sentence.",
    );
    expect(controller.active).toBe(false);
    expect(controller.locksComposer).toBe(false);
    expect(
      request.mock.calls.some(([method]) => method === "chat.send" || method === "openclaw.chat"),
    ).toBe(false);
    controller.dispose();
  });

  it.each(["blur", "hidden"])(
    "finishes captured speech on %s without discarding a pending final",
    async (action) => {
      const { controller, onCommit } = createHarness();
      await start(controller);
      emit({ transcriptionSessionId: "dictation-1", type: "partial", text: "unfinished words" });
      if (action === "blur") {
        window.dispatchEvent(new Event("blur"));
      } else {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.finalizing).toBe(true);
      window.dispatchEvent(new Event("blur"));
      emit({
        transcriptionSessionId: "dictation-1",
        type: "transcript",
        text: "Keep the captured words.",
        final: true,
      });
      emit({ transcriptionSessionId: "dictation-1", type: "close", reason: "completed" });
      await vi.advanceTimersByTimeAsync(0);
      expect(onCommit).toHaveBeenCalledExactlyOnceWith("Keep the captured words.");
      expect(controller.active).toBe(false);
      expect(request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
      controller.dispose();
    },
  );

  it.each(["Escape", "dispose", "disabled"])(
    "discards a streaming final drain on %s without inserting a stale result",
    async (action) => {
      const { controller, onCommit, options } = createHarness();
      await start(controller);
      emit({ transcriptionSessionId: "dictation-1", type: "partial", text: "unfinished preview" });
      const finished = controller.finishActive();
      expect(controller.finalizing).toBe(true);
      if (action === "Escape") {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      } else if (action === "blur") {
        window.dispatchEvent(new Event("blur"));
      } else if (action === "disabled") {
        controller.update({ ...options, enabled: false });
      } else {
        controller.dispose();
      }
      emit({
        transcriptionSessionId: "dictation-1",
        type: "transcript",
        text: "stale final",
        final: true,
      });
      emit({ transcriptionSessionId: "dictation-1", type: "close", reason: "completed" });
      await expect(finished).resolves.toBe(false);
      expect(onCommit).not.toHaveBeenCalled();
      expect(controller.active).toBe(false);
      expect(controller.locksComposer).toBe(false);
      expect(listeners.size).toBe(0);
      controller.dispose();
    },
  );

  it.each([false, true])(
    "saves a detached view's final once in its original draft (already finishing: %s)",
    async (alreadyFinishing) => {
      const { controller, onCommit, options } = createHarness();
      await start(controller);
      if (alreadyFinishing) {
        void controller.finishActive();
      }
      const originalDraft = vi.fn();
      const otherDraft = vi.fn();
      const finished = controller.finishAndDetach(originalDraft);
      expect(controller.finishAndDetach(otherDraft)).toBe(finished);
      controller.dispose();
      options.onStateChange.mockClear();
      controller.update({ ...options, onCommit: otherDraft });
      await vi.advanceTimersByTimeAsync(0);
      emit({
        transcriptionSessionId: "dictation-1",
        type: "transcript",
        text: "Keep this with the original conversation.",
        final: true,
      });
      emit({ transcriptionSessionId: "dictation-1", type: "close", reason: "completed" });
      await expect(finished).resolves.toBe(true);
      expect(originalDraft).toHaveBeenCalledExactlyOnceWith(
        "Keep this with the original conversation.",
      );
      expect(onCommit).not.toHaveBeenCalled();
      expect(otherDraft).not.toHaveBeenCalled();
      expect(options.onStateChange).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
      expect(request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
    },
  );

  it("leaves the draft unchanged when Stop cannot be admitted after a confirmed phrase", async () => {
    const { controller, onCommit, onError } = createHarness();
    await start(controller);
    emit({
      transcriptionSessionId: "dictation-1",
      type: "transcript",
      text: "An earlier confirmed phrase.",
      final: true,
    });
    request.mockImplementation(async (method) => {
      if (method === "talk.session.close") {
        throw new Error("The server is busy. Please try again in a moment.");
      }
      return { ok: true };
    });
    const finished = controller.finishActive();
    await vi.advanceTimersByTimeAsync(10_001);
    await expect(finished).resolves.toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("server is busy"), {
      kind: "interrupted",
      preservesText: false,
    });
    expect(controller.active).toBe(false);
    controller.dispose();
  });

  it("keeps the original draft's final when another conversation starts dictation", async () => {
    const { controller, options } = createHarness();
    await start(controller);
    const originalDraft = vi.fn();
    const finished = controller.finishAndDetach(originalDraft);
    request.mockImplementation(async (method) =>
      method === "talk.session.create"
        ? {
            sessionId: "dictation-2",
            transcriptionSessionId: "dictation-2",
            audio: { inputEncoding: "g711_ulaw", inputSampleRateHz: 8000 },
          }
        : { ok: true },
    );
    const next = new ComposerDictationController({ ...options, onCommit: vi.fn() });
    await start(next);
    emit({
      transcriptionSessionId: "dictation-1",
      type: "transcript",
      text: "Save the original recording too.",
      final: true,
    });
    emit({ transcriptionSessionId: "dictation-1", type: "close", reason: "completed" });
    await expect(finished).resolves.toBe(true);
    expect(originalDraft).toHaveBeenCalledExactlyOnceWith("Save the original recording too.");
    expect(next.active).toBe(true);
    next.dispose();
  });

  it("does not insert an earlier phrase after the detached connection is replaced", async () => {
    const { controller, options } = createHarness();
    await start(controller);
    emit({
      transcriptionSessionId: "dictation-1",
      type: "transcript",
      text: "Earlier confirmed phrase.",
      final: true,
    });
    const originalDraft = vi.fn();
    const finished = controller.finishAndDetach(originalDraft);
    await vi.advanceTimersByTimeAsync(0);
    Object.defineProperty(options.client, "connectionGeneration", { value: 2 });
    await vi.advanceTimersByTimeAsync(10_001);
    await expect(finished).resolves.toBe(false);
    expect(originalDraft).not.toHaveBeenCalled();
    expect(controller.active).toBe(false);
  });

  it("reports a failed detached save without calling the departed view", async () => {
    const showToast = vi.spyOn(toast, "showToast").mockReturnValue(true);
    const { controller, onCommit, onError } = createHarness();
    await start(controller);
    const finished = controller.finishAndDetach(async () => {
      throw new Error("Browser draft storage failed");
    });
    await vi.advanceTimersByTimeAsync(0);
    emit({
      transcriptionSessionId: "dictation-1",
      type: "transcript",
      text: "Keep my words.",
      final: true,
    });
    emit({ transcriptionSessionId: "dictation-1", type: "close", reason: "completed" });
    await expect(finished).resolves.toBe(false);
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ message: "Dictation failed." });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["provider error", "Gateway disconnection", "missing final", "empty final"])(
    "leaves the draft unchanged with a visible error after %s during finalization",
    async (failure) => {
      const { controller, onCommit, onError, options } = createHarness();
      await start(controller);
      emit({
        transcriptionSessionId: "dictation-1",
        type: "partial",
        text: "keep these captured words",
      });
      if (failure === "empty final") {
        emit({ transcriptionSessionId: "dictation-1", type: "transcript", text: "", final: true });
      }
      const finished = controller.finishActive();
      if (failure === "provider error") {
        emit({
          transcriptionSessionId: "dictation-1",
          type: "error",
          message: "Speech provider failed",
        });
      } else if (failure === "Gateway disconnection") {
        controller.update({ ...options, connected: false });
      } else {
        emit({ transcriptionSessionId: "dictation-1", type: "close", reason: "completed" });
      }
      await expect(finished).resolves.toBe(false);
      expect(onCommit).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        kind: "interrupted",
        preservesText: false,
      });
      expect(controller.locksComposer).toBe(false);
      emit({
        transcriptionSessionId: "dictation-1",
        type: "transcript",
        text: "late correction",
        final: true,
      });
      expect(onCommit).not.toHaveBeenCalled();
      controller.dispose();
    },
  );
});
