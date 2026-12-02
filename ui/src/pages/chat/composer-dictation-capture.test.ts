// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "../../../../test/helpers/promise.ts";
import type { GatewayEventListener } from "../../api/gateway.ts";
import { createTestGatewayClient } from "../../test-helpers/gateway-client.ts";
import { MockAudioContext } from "./composer-dictation.test-fixtures.ts";
import { ComposerDictationController } from "./composer-dictation.ts";

const contexts: CaptureContext[] = [];
const worklets: ControlledWorklet[] = [];
const order: string[] = [];
const stopTrack = vi.fn(() => order.push("track.stop"));
let mediaDevicesDescriptor: PropertyDescriptor | undefined;

class ControlledWorklet {
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
  readonly port: {
    onmessage: ((event: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    close: () => void;
  } = {
    onmessage: null,
    postMessage: vi.fn(() => order.push("worklet.finish")),
    close: vi.fn(),
  };

  constructor() {
    worklets.push(this);
  }

  samples(startFrame: number, samples: Float32Array): void {
    this.port.onmessage?.(
      new MessageEvent("message", { data: { type: "samples", startFrame, samples } }),
    );
  }

  drained(): void {
    order.push("worklet.drained");
    this.port.onmessage?.(new MessageEvent("message", { data: { type: "drained" } }));
  }
}

class CaptureContext extends MockAudioContext {
  override readonly close = vi.fn(async () => {
    order.push("context.close");
  });

  constructor() {
    super();
    contexts.push(this);
    vi.stubGlobal("AudioWorkletNode", ControlledWorklet);
  }
}

function createHarness() {
  const listeners = new Set<GatewayEventListener>();
  const appendReceipt = createDeferred();
  const request = vi.fn(async (method: string) => {
    order.push(method);
    if (method === "talk.session.create") {
      return {
        sessionId: "capture-1",
        transcriptionSessionId: "capture-1",
        audio: { inputEncoding: "g711_ulaw", inputSampleRateHz: 8000 },
      };
    }
    if (method === "talk.session.appendAudio") {
      await appendReceipt.promise;
      order.push("append.settled");
    }
    return { ok: true };
  });
  const client = createTestGatewayClient(request);
  client.addEventListener = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  let draft = "Original draft.";
  const onCommit = vi.fn((text: string) => {
    draft += ` ${text}`;
  });
  const onError = vi.fn();
  const controller = new ComposerDictationController({
    client,
    connected: true,
    enabled: true,
    realtimeTalkActive: false,
    onCommit,
    onError,
    onStateChange: vi.fn(),
  });
  const emit = (payload: Record<string, unknown>) => {
    for (const listener of listeners) {
      listener({ type: "event", event: "talk.event", payload });
    }
  };
  return { controller, request, appendReceipt, onCommit, onError, emit, draft: () => draft };
}

beforeEach(() => {
  vi.useFakeTimers();
  contexts.length = 0;
  worklets.length = 0;
  order.length = 0;
  stopTrack.mockClear();
  mediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({
        getTracks: () => [Object.assign(new EventTarget(), { stop: stopTrack })],
      })),
    },
  });
  vi.stubGlobal("AudioContext", CaptureContext);
  vi.stubGlobal(
    "Audio",
    class {
      play = async () => undefined;
      pause() {}
    },
  );
});

afterEach(() => {
  if (mediaDevicesDescriptor) {
    Object.defineProperty(navigator, "mediaDevices", mediaDevicesDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(controller: ComposerDictationController) {
  expect(controller.startDirect()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(controller.connecting).toBe(false);
  expect(worklets).toHaveLength(1);
  expect(contexts).toHaveLength(1);
  const context = contexts[0]!;
  const worklet = worklets[0]!;
  context.currentTime = 3 / context.sampleRate;
  return { context, worklet };
}

describe("dictation capture at Stop", () => {
  it("reports unsupported AudioWorklet capture and preserves the original draft", async () => {
    vi.stubGlobal(
      "AudioContext",
      class extends CaptureContext {
        constructor() {
          super();
          vi.stubGlobal("AudioWorkletNode", undefined);
        }
      },
    );
    const h = createHarness();
    try {
      expect(h.controller.startDirect()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.onError).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("cannot capture dictation audio"),
        { kind: "start", preservesText: false },
      );
      expect(h.draft()).toBe("Original draft.");
      expect(h.onCommit).not.toHaveBeenCalled();
      expect(h.controller.locksComposer).toBe(false);
      expect(stopTrack).toHaveBeenCalledOnce();
      expect(contexts[0]?.close).toHaveBeenCalledOnce();
      expect(worklets).toHaveLength(0);
      expect(h.request).not.toHaveBeenCalled();
    } finally {
      h.controller.dispose();
    }
  });

  it("drains the final pre-Stop audio before closing the context and settling the relay", async () => {
    const h = createHarness();
    try {
      const { context, worklet } = await start(h.controller);
      const finished = h.controller.finishActive();

      expect(stopTrack).toHaveBeenCalledOnce();
      expect(worklet.port.postMessage).toHaveBeenCalledExactlyOnceWith({
        type: "finish",
        stopFrame: 3,
      });
      expect(context.close).not.toHaveBeenCalled();
      expect(h.draft()).toBe("Original draft.");
      expect(h.controller.finalizing).toBe(true);

      // This unfinished batch was rendered before Stop but delivered afterward.
      // The fourth sample and the next batch lie beyond the captured cutoff.
      worklet.samples(0, new Float32Array([0, 1, -1, 0.5]));
      worklet.samples(3, new Float32Array([1, -1]));
      await vi.advanceTimersByTimeAsync(0);
      expect(h.request).toHaveBeenCalledWith("talk.session.appendAudio", {
        sessionId: "capture-1",
        audioBase64: "/4AA",
      });
      expect(
        h.request.mock.calls.filter(([method]) => method === "talk.session.appendAudio"),
      ).toHaveLength(1);
      expect(context.close).not.toHaveBeenCalled();
      expect(h.request.mock.calls.some(([method]) => method === "talk.session.close")).toBe(false);

      worklet.drained();
      await vi.advanceTimersByTimeAsync(0);
      expect(context.close).toHaveBeenCalledOnce();
      expect(order.indexOf("worklet.drained")).toBeLessThan(order.indexOf("context.close"));
      expect(h.request.mock.calls.some(([method]) => method === "talk.session.close")).toBe(false);

      h.appendReceipt.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.request).toHaveBeenCalledWith(
        "talk.session.close",
        { sessionId: "capture-1" },
        { timeoutMs: null },
      );
      expect(order.indexOf("append.settled")).toBeLessThan(order.indexOf("talk.session.close"));
      expect(h.onCommit).not.toHaveBeenCalled();
      h.emit({
        transcriptionSessionId: "capture-1",
        type: "transcript",
        text: "Last word.",
        final: true,
      });
      h.emit({ transcriptionSessionId: "capture-1", type: "close", reason: "completed" });
      await expect(finished).resolves.toBe(true);
      expect(h.onCommit).toHaveBeenCalledExactlyOnceWith("Last word.");
      expect(h.draft()).toBe("Original draft. Last word.");
      expect(h.onError).not.toHaveBeenCalled();
      expect(
        h.request.mock.calls.some(
          ([method]) => method === "chat.send" || method === "openclaw.chat",
        ),
      ).toBe(false);
    } finally {
      h.appendReceipt.resolve();
      h.controller.dispose();
    }
  });

  it("drops queued capture and late text when cancelled during the audio drain", async () => {
    const h = createHarness();
    try {
      const { context, worklet } = await start(h.controller);
      const finished = h.controller.finishActive();
      expect(stopTrack).toHaveBeenCalledOnce();
      expect(context.close).not.toHaveBeenCalled();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

      worklet.samples(0, new Float32Array([0, 1, -1]));
      worklet.drained();
      h.emit({
        transcriptionSessionId: "capture-1",
        type: "transcript",
        text: "Discard me.",
        final: true,
      });
      h.emit({ transcriptionSessionId: "capture-1", type: "close", reason: "completed" });
      await expect(finished).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(0);

      expect(h.request.mock.calls.some(([method]) => method === "talk.session.appendAudio")).toBe(
        false,
      );
      expect(h.request).toHaveBeenCalledWith(
        "talk.session.close",
        { sessionId: "capture-1", discard: true },
        { timeoutMs: null },
      );
      expect(context.close).toHaveBeenCalledOnce();
      expect(h.controller.active).toBe(false);
      expect(h.controller.locksComposer).toBe(false);
      expect(h.draft()).toBe("Original draft.");
      expect(h.onCommit).not.toHaveBeenCalled();
      expect(h.onError).not.toHaveBeenCalled();
    } finally {
      h.appendReceipt.resolve();
      h.controller.dispose();
    }
  });
});
