// @vitest-environment jsdom

import { expectDefined } from "@openclaw/normalization-core/expect";
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { createDeferred } from "../../../../../test/helpers/promise.js";
import type { GatewayEventFrame } from "../../../api/gateway.ts";
import { createRuntimeConfigCapability } from "../../../lib/config/runtime-config-capability.ts";
import { sessionsResult } from "../../../lib/sessions/session-capability.test-support.ts";
import { GatewaySpeechPlayback } from "../../../lib/speech-playback.ts";
import {
  createGatewayRequestMock,
  createTestGatewayClient,
} from "../../../test-helpers/gateway-client.ts";
import { createStorageMock } from "../../../test-helpers/storage.ts";
import { createChatPageStateContext } from "../chat-page.test-support.ts";
import { stopChatRealtimeTalk, type ChatRealtimeState } from "../chat-realtime.ts";
import { createPageState } from "../chat-state-page.ts";

class CaptureWorklet {
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
  readonly port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (data: { type: string }) => {
      if (data.type === "finish") {
        this.port.onmessage?.({ data: { type: "drained" } });
      }
    },
    close() {},
  };
  constructor() {
    processors.push(this);
  }
}
const processors: CaptureWorklet[] = [];
const tracks: Array<{ stop: ReturnType<typeof vi.fn> }> = [];
const audios: FakeAudio[] = [];
const states: ChatRealtimeState[] = [];
let speechStarted = createDeferred();

class FakeAudioContext {
  readonly sampleRate = 8000;
  readonly currentTime = 10;
  readonly audioWorklet = { addModule: async () => undefined };
  readonly destination = {};
  close = vi.fn(async () => undefined);
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return {
      fftSize: 0,
      smoothingTimeConstant: 0,
      getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0),
      disconnect() {},
    };
  }
}

class FakeAudio extends EventTarget {
  play = vi.fn(async () => {
    if (this.src.startsWith("blob:")) {
      speechStarted.resolve();
    }
  });
  pause = vi.fn();
  removeAttribute = vi.fn(() => {
    this.src = "";
  });
  load = vi.fn();
  constructor(public src: string) {
    super();
    audios.push(this);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  speechStarted = createDeferred();
  processors.length = tracks.length = audios.length = 0;
  vi.stubGlobal("localStorage", createStorageMock());
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", CaptureWorklet);
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(async () => {
        const track = Object.assign(new EventTarget(), { stop: vi.fn() });
        tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      }),
    },
  });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = vi.fn(() => "blob:synthetic-speech");
      static override revokeObjectURL = vi.fn();
    },
  );
});

afterEach(() => {
  for (const state of states.splice(0)) {
    stopChatRealtimeTalk(state);
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function harness(provider?: string, talkExtras: Record<string, unknown> = {}) {
  const listeners = new Set<(event: GatewayEventFrame) => void>();
  const speech = createDeferred();
  const nextCapture = createDeferred();
  let captureCount = 0;
  let runId = "";
  let nextText = "Tell me something local";
  const finalized = new Set<string>();
  const emit = (event: string, payload: unknown) => {
    for (const listener of listeners) {
      listener({ event, payload } as GatewayEventFrame);
    }
  };
  const request = createGatewayRequestMock(async (method, params) => {
    const payload = asOptionalRecord(params);
    if (method === "talk.config") {
      return {
        config: {
          talk: { provider, realtime: { mode: "stt-tts" }, silenceTimeoutMs: 100, ...talkExtras },
        },
      };
    }
    if (method === "talk.session.create") {
      captureCount += 1;
      if (captureCount > 1) {
        nextCapture.resolve();
      }
      return {
        sessionId: `capture-${captureCount}`,
        audio: { inputEncoding: "g711_ulaw", inputSampleRateHz: 8000 },
      };
    }
    if (method === "talk.session.close") {
      if (!payload?.discard && !finalized.has(String(payload?.sessionId))) {
        emit("talk.event", {
          transcriptionSessionId: payload?.sessionId,
          type: "transcript",
          text: nextText,
          final: true,
        });
      }
      emit("talk.event", { transcriptionSessionId: payload?.sessionId, type: "close" });
      return { ok: true };
    }
    if (method === "chat.send") {
      runId = String(payload?.idempotencyKey);
      return { runId, status: "started" };
    }
    if (method === "talk.speak" || method === "tts.speak") {
      speech.resolve();
      return { audioBase64: "UklGRg==", mimeType: "audio/wav" };
    }
    if (method === "talk.session.appendAudio" || method === "chat.abort") {
      return { ok: true };
    }
    if (method === "agent.wait") {
      return { status: "ok" };
    }
    throw new Error(`Unexpected request: ${method}`);
  });
  const client = createTestGatewayClient(request);
  client.addEventListener = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const baseContext = createChatPageStateContext();
  const context = {
    ...baseContext,
    runtimeConfig: createRuntimeConfigCapability(baseContext.gateway),
  };
  onTestFinished(() => context.runtimeConfig.dispose());
  const state = createPageState(
    context,
    { invalidate: vi.fn(), afterCommit: () => () => {} },
    {
      sessionKey: "agent:local:main",
      dispatchEvent: () => true,
      querySelector: () => null,
    },
  );
  state.client = client;
  state.connected = true;
  states.push(state);
  const utterance = (text = "Tell me something local") => {
    nextText = text;
    const processor = processors.at(-1)!;
    const feed = (value: number) =>
      processor.port.onmessage?.({
        data: { type: "samples", startFrame: 0, samples: new Float32Array(800).fill(value) },
      });
    feed(0.2);
    feed(0);
  };
  return {
    state,
    request,
    utterance,
    recognize: (text: string, final = true) => {
      const id = `capture-${captureCount}`;
      if (final) {
        finalized.add(id);
      }
      emit("talk.event", {
        transcriptionSessionId: id,
        type: final ? "transcript" : "partial",
        text,
        final,
      });
    },
    answer: (text: string, id = runId, phase = "final") =>
      emit("chat", {
        runId: id,
        state: phase,
        message: { role: "assistant", content: [{ type: "text", text }] },
      }),
    emit,
    speech,
    nextCapture,
    getRunId: () => runId,
    requireReview: () => {
      state.sessionsResult = sessionsResult(
        [
          {
            key: state.sessionKey,
            kind: "direct",
            updatedAt: 1,
            providerReview: {
              id: "review-one",
              runId: "reviewed-run",
              explanation: "Review is required.",
              continuationMessage: "Continue after review.",
              canContinue: true,
            },
          },
        ],
        1,
      );
    },
  };
}

it.each(["displayed-leaf", null])(
  "preserves the displayed branch when admitting a split voice turn (%s)",
  async (leaf) => {
    const h = harness();
    h.state.chatDisplayedLeafEntryId = leaf;
    const sent = createDeferred();
    const implementation = expectDefined(h.request.getMockImplementation(), "Gateway fixture");
    h.request.mockImplementation(async (method, params) => {
      const result = await implementation(method, params);
      if (method === "chat.send") {
        sent.resolve();
      }
      return result;
    });
    await h.state.toggleRealtimeTalk();
    h.utterance();
    await sent.promise;
    expect(h.request).toHaveBeenCalledWith(
      "chat.send",
      expect.objectContaining({
        sessionKey: "agent:local:main",
        message: "Tell me something local",
        responseMode: "spoken",
        expectedLeafEntryId: leaf,
      }),
      { timeoutMs: 30_000 },
    );
    await h.state.toggleRealtimeTalk();
  },
);

it.each(["openai", undefined])(
  "routes configured split Talk through STT, chat and Gateway speech (provider: %s)",
  async (provider) => {
    const h = harness(provider);
    await h.state.toggleRealtimeTalk();
    expect(h.state.realtimeTalkStatus).toBe("listening");
    expect(h.request).toHaveBeenCalledWith("talk.session.create", {
      sessionKey: "agent:local:main",
      mode: "transcription",
      transport: "gateway-relay",
      brain: "none",
    });
    const sent = createDeferred();
    const impl = h.request.getMockImplementation()!;
    h.request.mockImplementation(async (method, params) => {
      const result = await impl(method, params);
      if (method === "chat.send") {
        sent.resolve();
      }
      return result;
    });
    h.utterance();
    await sent.promise;
    expect(expectDefined(tracks[0], "captured microphone track").stop).toHaveBeenCalledOnce();
    expect(h.request).toHaveBeenCalledWith(
      "chat.send",
      expect.objectContaining({
        sessionKey: "agent:local:main",
        message: "Tell me something local",
        responseMode: "spoken",
      }),
      { timeoutMs: 30_000 },
    );
    h.emit("chat", {
      runId: "unrelated",
      state: "final",
      message: { role: "assistant", content: [{ type: "text", text: "Wrong answer" }] },
    });
    h.emit("chat", {
      runId: h.getRunId(),
      state: "final",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "The local model answered." }],
      },
    });
    await h.speech.promise;
    await speechStarted.promise;
    expect(h.request).toHaveBeenCalledWith(provider ? "talk.speak" : "tts.speak", {
      text: "The local model answered.",
    });
    expect(audios).toHaveLength(1);
    expect(tracks).toHaveLength(2);
    expectDefined(audios[0], "speech playback").dispatchEvent(new Event("ended"));
    await h.nextCapture.promise;
    expect(h.state.realtimeTalkConversationState.entries).toEqual([]);
    await h.state.toggleRealtimeTalk();
  },
);

it("stopping during the model response aborts the owned run and ignores late output", async () => {
  const h = harness();
  await h.state.toggleRealtimeTalk();
  const sent = createDeferred();
  const impl = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    const result = await impl(method, params);
    if (method === "chat.send") {
      sent.resolve();
    }
    return result;
  });
  h.utterance();
  await sent.promise;
  const runId = h.getRunId();
  h.emit("chat", { runId, state: "final" });
  await h.state.toggleRealtimeTalk();
  h.emit("chat", {
    runId,
    state: "final",
    message: { role: "assistant", content: [{ type: "text", text: "Too late" }] },
  });
  await Promise.resolve();
  expect(h.request).toHaveBeenCalledWith("chat.abort", { sessionKey: "agent:local:main", runId });
  expect(h.request.mock.calls.some(([method]) => method === "tts.speak")).toBe(false);
  expect(tracks).toHaveLength(2);
});

it("keeps listening for the model answer after an empty final", async () => {
  const h = harness();
  const sent = createDeferred();
  const impl = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    const result = await impl(method, params);
    if (method === "chat.send") {
      sent.resolve();
    }
    return result;
  });
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await sent.promise;
  const runId = h.getRunId();
  h.emit("chat", { runId, state: "final" });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.state.realtimeTalkStatus).toBe("thinking");
  expect(tracks).toHaveLength(2);
  expect(h.request).toHaveBeenCalledWith("agent.wait", { runId, timeoutMs: 120_000 });
  h.emit("chat", {
    runId,
    state: "final",
    message: { role: "assistant", content: [{ type: "text", text: "The delayed answer." }] },
  });
  await h.speech.promise;
  await speechStarted.promise;
  expect(h.request).toHaveBeenCalledWith("tts.speak", { text: "The delayed answer." });
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(1);
});

it.each(["text before", "empty before", "text after"])(
  "waits for the model answer with an already-completed ACK (%s)",
  async (sequence) => {
    const h = harness();
    const sent = createDeferred();
    const impl = h.request.getMockImplementation()!;
    h.request.mockImplementation(async (method, params) => {
      const result = await impl(method, params);
      if (method !== "chat.send") {
        return result;
      }
      if (sequence !== "text after") {
        h.emit("chat", {
          runId: h.getRunId(),
          state: "final",
          ...(sequence === "text before"
            ? {
                message: {
                  role: "assistant",
                  content: [{ type: "text", text: "Already answered." }],
                },
              }
            : {}),
        });
      }
      sent.resolve();
      return { runId: h.getRunId(), status: "ok" };
    });
    await h.state.toggleRealtimeTalk();
    h.utterance();
    await sent.promise;
    await vi.advanceTimersByTimeAsync(0);
    if (sequence !== "text before") {
      expect(h.state.realtimeTalkStatus).toBe("thinking");
      h.emit("chat", {
        runId: h.getRunId(),
        state: "final",
        message: { role: "assistant", content: [{ type: "text", text: "Already answered." }] },
      });
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(h.request).toHaveBeenCalledWith("tts.speak", { text: "Already answered." });
  },
);

it("waits for buffered local STT to finish instead of dropping a slow final transcript", async () => {
  const h = harness();
  const closing = createDeferred();
  const finalized = createDeferred();
  const sent = createDeferred();
  const impl = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    if (method === "talk.session.close") {
      closing.resolve();
      await finalized.promise;
    }
    const result = await impl(method, params);
    if (method === "chat.send") {
      sent.resolve();
    }
    return result;
  });
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await closing.promise;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(h.request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
  expect(expectDefined(tracks[0], "captured microphone track").stop).toHaveBeenCalledOnce();
  finalized.resolve();
  await sent.promise;
  expect(h.request).toHaveBeenCalledWith(
    "chat.send",
    expect.objectContaining({ message: "Tell me something local" }),
    { timeoutMs: 30_000 },
  );
  await h.state.toggleRealtimeTalk();
});

it("discards buffered STT when Stop interrupts finalization instead of sending a chat turn", async () => {
  const h = harness();
  const closing = createDeferred();
  const release = createDeferred();
  const settled = createDeferred();
  const implementation = expectDefined(h.request.getMockImplementation(), "Gateway fixture");
  h.request.mockImplementation(async (method, params) => {
    if (method === "talk.session.close") {
      if (asOptionalRecord(params)?.discard === true) {
        return { ok: true };
      }
      closing.resolve();
      await release.promise;
    }
    const result = await implementation(method, params);
    if (method === "talk.session.close") {
      settled.resolve();
    }
    return result;
  });
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await closing.promise;
  try {
    await h.state.toggleRealtimeTalk();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.request).toHaveBeenCalledWith(
      "talk.session.close",
      { sessionId: "capture-1", discard: true },
      { timeoutMs: null },
    );
  } finally {
    release.resolve();
    await settled.promise;
  }
  expect(h.state.realtimeTalkStatus).toBe("idle");
  expect(h.request.mock.calls.some(([method]) => method === "chat.send")).toBe(false);
  expect(h.request.mock.calls.some(([method]) => method === "tts.speak")).toBe(false);
});

it.each(["stop", "provider review"])(
  "cancels pending configuration on %s without acquiring the microphone",
  async (reason) => {
    const h = harness();
    const configuration = createDeferred<Awaited<ReturnType<typeof h.request>>>();
    h.request.mockImplementationOnce(async () => configuration.promise);
    const starting = h.state.toggleRealtimeTalk();
    if (reason === "stop") {
      await h.state.toggleRealtimeTalk();
    } else {
      h.requireReview();
    }
    configuration.resolve({
      config: {
        talk: { provider: undefined, silenceTimeoutMs: 100, realtime: { mode: "stt-tts" } },
      },
    });
    await starting;
    expect(tracks).toHaveLength(0);
    expect(h.state.realtimeTalkStatus).toBe("idle");
  },
);

it("lets Read aloud supersede Talk while its configuration is pending", async () => {
  const h = harness();
  const configuration = createDeferred<Awaited<ReturnType<typeof h.request>>>();
  const configurationRequested = createDeferred();
  const implementation = expectDefined(h.request.getMockImplementation(), "Gateway fixture");
  h.request.mockImplementation(async (method, params) => {
    if (method === "talk.config") {
      configurationRequested.resolve();
      return configuration.promise;
    }
    return implementation(method, params);
  });
  const starting = h.state.toggleRealtimeTalk();
  await configurationRequested.promise;
  const playback = new GatewaySpeechPlayback();
  const reading = playback.speak(
    expectDefined(h.state.client, "current Gateway client"),
    "Newer Read aloud",
  );
  try {
    await speechStarted.promise;
    expect(h.state.realtimeTalkStatus).toBe("idle");
    configuration.resolve({ config: { talk: { realtime: { mode: "stt-tts" } } } });
    await starting;
    expect(h.request.mock.calls.some(([method]) => method === "talk.session.create")).toBe(false);
    expect(tracks).toHaveLength(0);
    const newerAudio = expectDefined(audios[1], "newer Read aloud clip");
    expect(newerAudio.pause).toHaveBeenCalledOnce();
    newerAudio.dispatchEvent(new Event("ended"));
    await reading;
  } finally {
    configuration.resolve({ config: { talk: { realtime: { mode: "stt-tts" } } } });
    await starting;
    playback.stop();
    stopChatRealtimeTalk(h.state);
    await reading;
  }
});

it("surfaces a rejected chat admission instead of waiting forever for a model reply", async () => {
  const h = harness();
  const rejected = createDeferred();
  h.state.requestUpdate = () => {
    if (h.state.realtimeTalkStatus === "error") {
      rejected.resolve();
    }
  };
  const impl = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    const result = await impl(method, params);
    return method === "chat.send" ? { runId: h.getRunId(), status: "error" } : result;
  });
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await rejected.promise;
  expect(h.state.realtimeTalkDetail).toBe(
    "The voice reply was interrupted. Start Talk again to retry.",
  );
  expect(h.request.mock.calls.some(([method]) => method === "chat.send")).toBe(true);
  expect(h.request.mock.calls.some(([method]) => method === "tts.speak")).toBe(false);
  expect(tracks).toHaveLength(2);
});

async function startReply(
  h: ReturnType<typeof harness>,
  answer = "A deliberately long answer for interruption testing.",
) {
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  h.answer(answer);
  await speechStarted.promise;
  await vi.advanceTimersByTimeAsync(0);
  return expectDefined(audios[0], "active reply");
}

it("spoken Stop silences an active reply, suppresses its queued chunks and keeps the next turn usable", async () => {
  const h = harness();
  const audio = await startReply(h, "First sentence. ".repeat(600));
  h.recognize("Stop.");
  expect(audio.src).toBe("");
  expect(h.state.realtimeTalkStatus).toBe("connecting");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.state.realtimeTalkStatus).toBe("listening");
  // The playing piece and the one prefetched behind it, each a few sentences; the rest of
  // the reply is never synthesized.
  const texts = h.request.mock.calls.filter(([m]) => m === "tts.speak").map(([, p]) => p);
  expect(texts.map((p) => String(asOptionalRecord(p)?.text).length <= 400)).toEqual([true, true]);
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(1);
  h.utterance("What is next?");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(2);
  expect(h.request).toHaveBeenCalledWith(
    "chat.send",
    expect.objectContaining({ message: "What is next?", responseMode: "spoken" }),
    { timeoutMs: 30_000 },
  );
});

it("ordinary speech interrupts and is sent once, including short words present in the answer", async () => {
  const h = harness();
  const audio = await startReply(h, "Yes, this is a longer answer.");
  h.recognize("Yes");
  expect(audio.src).toBe("");
  h.utterance("Yes");
  await vi.advanceTimersByTimeAsync(0);
  const turns = h.request.mock.calls.filter(([method]) => method === "chat.send");
  expect(turns).toHaveLength(2);
  expect(turns[1]?.[1]).toEqual(expect.objectContaining({ message: "Yes" }));
});

it("suppresses substantial assistant echo during playback without treating quoted Stop as a command", async () => {
  const h = harness();
  const answer = "The sign says stop and then you should wait.";
  const audio = await startReply(h, answer);
  h.recognize(answer);
  expect(audio.src).toBe("blob:synthetic-speech");
  h.utterance(answer);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(1);
  h.recognize('Explain the word "stop".');
  expect(audio.src).toBe("");
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  const turns = h.request.mock.calls.filter(([method]) => method === "chat.send");
  expect(turns).toHaveLength(2);
  expect(turns[1]?.[1]).toEqual(expect.objectContaining({ message: 'Explain the word "stop".' }));
});

it("does not interpret a partial Stop prefix as a command or drop the completed utterance", async () => {
  const h = harness();
  const audio = await startReply(h);
  h.recognize("Stop", false);
  expect(audio.src).toBe("blob:synthetic-speech");
  h.recognize("Stop by the store", true);
  expect(audio.src).toBe("");
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request).toHaveBeenCalledWith(
    "chat.send",
    expect.objectContaining({ message: "Stop by the store" }),
    { timeoutMs: 30_000 },
  );
});

it("UI Stop during playback releases capture and silences audio before remote cleanup", async () => {
  const h = harness();
  const audio = await startReply(h);
  await h.state.toggleRealtimeTalk();
  expect(audio.src).toBe("");
  expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
  expect(h.state.realtimeTalkStatus).toBe("idle");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.filter(([method]) => method === "tts.speak")).toHaveLength(1);
});

it("spoken Stop during model streaming aborts that run and suppresses its late final", async () => {
  const h = harness();
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  const oldRun = h.getRunId();
  h.emit("chat", {
    runId: oldRun,
    state: "delta",
    message: { role: "assistant", content: [{ type: "text", text: "Long streaming answer" }] },
  });
  h.recognize("Please stop talking.");
  expect(h.state.realtimeTalkStatus).toBe("connecting");
  expect(h.request).toHaveBeenCalledWith("chat.abort", {
    sessionKey: "agent:local:main",
    runId: oldRun,
  });
  h.answer("Stale tail", oldRun);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.some(([method]) => method === "tts.speak")).toBe(false);
  h.utterance("A fresh question");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(2);
});

it("spoken Stop while synthesis is pending prevents late audio from playing", async () => {
  const h = harness();
  const synthesis = createDeferred<unknown>();
  const implementation = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) =>
    method === "tts.speak" ? synthesis.promise : implementation(method, params),
  );
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  h.answer("Waiting for synthesis.");
  await vi.advanceTimersByTimeAsync(0);
  h.recognize("Stop");
  synthesis.resolve({ audioBase64: "UklGRg==", mimeType: "audio/wav" });
  await vi.advanceTimersByTimeAsync(0);
  expect(audios[0]?.src).not.toBe("blob:synthetic-speech");
  expect(h.state.realtimeTalkStatus).toBe("listening");
});

it("keeps Voice ownership after interruption so Read aloud still ends the call", async () => {
  const h = harness();
  await startReply(h);
  h.recognize("Stop");
  await vi.advanceTimersByTimeAsync(0);
  const reading = new GatewaySpeechPlayback();
  const completion = reading.speak(
    expectDefined(h.state.client, "Gateway client"),
    "Read this message",
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state.realtimeTalkStatus).toBe("idle");
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expectDefined(audios[1], "Read aloud audio").dispatchEvent(new Event("ended"));
    await completion;
  } finally {
    reading.stop();
  }
});

it("consumes Stop locally even when a delayed final arrives after playback has ended", async () => {
  const h = harness();
  const audio = await startReply(h);
  const close = createDeferred();
  const release = createDeferred();
  const implementation = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    if (method === "talk.session.close" && !asOptionalRecord(params)?.discard) {
      close.resolve();
      await release.promise;
    }
    return implementation(method, params);
  });
  h.utterance("Stop");
  await close.promise;
  audio.dispatchEvent(new Event("ended"));
  await vi.advanceTimersByTimeAsync(0);
  release.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.state.realtimeTalkStatus).toBe("listening");
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(1);
});

it("aborts both proposed and acknowledged runs when Stop beats a delayed admission", async () => {
  const h = harness();
  const admission = createDeferred();
  const release = createDeferred();
  const implementation = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    const result = await implementation(method, params);
    if (method === "chat.send") {
      admission.resolve();
      await release.promise;
      return { runId: "admitted-alias", status: "started" };
    }
    return result;
  });
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await admission.promise;
  await h.nextCapture.promise;
  await vi.advanceTimersByTimeAsync(0);
  const proposed = h.getRunId();
  h.recognize("Stop");
  release.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request).toHaveBeenCalledWith("chat.abort", {
    sessionKey: "agent:local:main",
    runId: proposed,
  });
  expect(h.request).toHaveBeenCalledWith("chat.abort", {
    sessionKey: "agent:local:main",
    runId: "admitted-alias",
  });
  h.answer("Stale output", "admitted-alias");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.some(([method]) => method === "tts.speak")).toBe(false);
});

it("cancels microphone startup and releases a late capture without allocating transcription", async () => {
  const h = harness();
  const open = vi.spyOn(navigator.mediaDevices, "getUserMedia");
  const acquire = expectDefined(open.getMockImplementation(), "fake microphone acquisition");
  const pending = createDeferred<MediaStream>();
  open.mockImplementationOnce(() => pending.promise);
  const starting = h.state.toggleRealtimeTalk();
  await vi.advanceTimersByTimeAsync(0);
  await h.state.toggleRealtimeTalk();
  pending.resolve(await acquire({ audio: true }));
  await starting;
  expect(tracks).toHaveLength(1);
  expect(tracks[0]?.stop).toHaveBeenCalledOnce();
  expect(h.state.realtimeTalkStatus).toBe("idle");
  expect(h.request.mock.calls.some(([method]) => method === "talk.session.create")).toBe(false);
});

it("keeps an ordinary utterance after playback even if it repeats words from that reply", async () => {
  const h = harness();
  const answer = "That sounds good to me";
  const audio = await startReply(h, answer);
  audio.dispatchEvent(new Event("ended"));
  await vi.advanceTimersByTimeAsync(0);
  h.recognize(answer);
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  const turns = h.request.mock.calls.filter(([method]) => method === "chat.send");
  expect(turns).toHaveLength(2);
  expect(turns[1]?.[1]).toEqual(expect.objectContaining({ message: answer }));
});

it("suppresses assistant echo that began during playback but finalized after playback ended", async () => {
  const h = harness();
  const answer = "The sign says stop and then you should wait.";
  const audio = await startReply(h, answer);
  const closing = createDeferred();
  const release = createDeferred();
  const implementation = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    if (method === "talk.session.close" && !asOptionalRecord(params)?.discard) {
      closing.resolve();
      await release.promise;
    }
    return implementation(method, params);
  });
  h.utterance(answer);
  await closing.promise;
  audio.dispatchEvent(new Event("ended"));
  await vi.advanceTimersByTimeAsync(0);
  release.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.state.realtimeTalkStatus).toBe("listening");
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(1);
});

it("prioritizes a deliberate Stop command even when the assistant says the same words", async () => {
  const h = harness();
  const audio = await startReply(h, "The command is please stop talking please. Then wait.");
  h.recognize("Please stop talking please");
  expect(audio.src).toBe("");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(1);
});

it("speaks the first sentence while the reply is still streaming", async () => {
  const h = harness();
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  const speech = () =>
    h.request.mock.calls.flatMap(([m, p]) =>
      m === "tts.speak" ? [asOptionalRecord(p)?.text] : [],
    );
  // An unfinished sentence is not spoken yet. (The gateway client attaches the reply so far
  // to every streamed frame.)
  h.answer("Sure, the store opens", h.getRunId(), "delta");
  await vi.advanceTimersByTimeAsync(0);
  expect(speech()).toEqual([]);
  h.answer("Sure, the store opens at nine. It closes", h.getRunId(), "delta");
  await speechStarted.promise;
  await vi.advanceTimersByTimeAsync(0);
  expect(speech()).toEqual(["Sure, the store opens at nine."]);
  expect(audios[0]?.src).toBe("blob:synthetic-speech");
  // The final reply supplies only what was not already said.
  h.answer("Sure, the store opens at nine. It closes at five.");
  await vi.advanceTimersByTimeAsync(0);
  expect(speech()).toEqual(["Sure, the store opens at nine.", "It closes at five."]);
});

it("asks for the configured voice reasoning effort on a voice turn", async () => {
  const h = harness(undefined, { consultThinkingLevel: "off" });
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request).toHaveBeenCalledWith(
    "chat.send",
    expect.objectContaining({ responseMode: "spoken", thinking: "off" }),
    { timeoutMs: 30_000 },
  );
});

it("waits for interruption capture readiness before playing a fast model reply", async () => {
  const h = harness();
  await h.state.toggleRealtimeTalk();
  const ready = createDeferred();
  const implementation = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    const result = await implementation(method, params);
    if (method === "talk.session.create") {
      await ready.promise;
    }
    return result;
  });
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  h.answer("A fast reply");
  await vi.advanceTimersByTimeAsync(0);
  // Synthesis may overlap capture setup; playback may not.
  expect(audios.some((audio) => audio.src.startsWith("blob:"))).toBe(false);
  ready.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(audios[0]?.src).toBe("blob:synthetic-speech");
});

it("preserves speech begun during thinking when its delayed final matches the later answer", async () => {
  const h = harness();
  await h.state.toggleRealtimeTalk();
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  const answer = "That sounds good to me";
  const closing = createDeferred();
  const release = createDeferred();
  const implementation = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    if (method === "talk.session.close" && !asOptionalRecord(params)?.discard) {
      closing.resolve();
      await release.promise;
    }
    return implementation(method, params);
  });
  h.utterance(answer);
  await closing.promise;
  h.answer(answer);
  await speechStarted.promise;
  release.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(2);
});

it.each(["Stop.", "Stop stop."])(
  "consumes a stop command mixed with substantial assistant echo (%s) without a new reply",
  async (command) => {
    const h = harness();
    const prefix = "Here is a substantial assistant opening phrase";
    const suffix = "and this is the rest of its explanation";
    const audio = await startReply(h, `${prefix}. ${suffix}.`);
    const interruptedCapture = expectDefined(processors.at(-1), "interrupted capture");
    h.recognize(`${prefix}. ${command} ${suffix}.`);
    expect(audio.src).toBe("");
    // Late endpointing belongs to the interrupted capture, never its replacement.
    for (const value of [0.2, 0]) {
      interruptedCapture.port.onmessage?.({
        data: { type: "samples", startFrame: 0, samples: new Float32Array(800).fill(value) },
      });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(h.request.mock.calls.filter(([method]) => method === "chat.send")).toHaveLength(1);
    h.utterance("A genuine next question");
    await vi.advanceTimersByTimeAsync(0);
    const turns = h.request.mock.calls.filter(([method]) => method === "chat.send");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.[1]).toEqual(expect.objectContaining({ message: "A genuine next question" }));
  },
);

it("does not retain ignored echo finals in a later ordinary turn", async () => {
  const h = harness();
  const echo = "Here is a substantial assistant opening phrase";
  await startReply(h, echo);
  h.recognize(echo);
  h.recognize("What happens tomorrow?");
  h.utterance();
  await vi.advanceTimersByTimeAsync(0);
  const turns = h.request.mock.calls.filter(([method]) => method === "chat.send");
  expect(turns).toHaveLength(2);
  expect(turns[1]?.[1]).toEqual(expect.objectContaining({ message: "What happens tomorrow?" }));
});

it.each(["Stop by the store", 'Explain the word "stop"', '"stop"'])(
  "preserves an ordinary utterance mixed with echo verbatim: %s",
  async (phrase) => {
    const h = harness();
    const prefix = "Here is a substantial assistant opening phrase";
    const suffix = "and this is the rest of its explanation";
    await startReply(h, `${prefix}. ${suffix}.`);
    h.recognize(`${prefix}. ${phrase}. ${suffix}.`);
    h.utterance();
    await vi.advanceTimersByTimeAsync(0);
    const turns = h.request.mock.calls.filter(([method]) => method === "chat.send");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.[1]).toEqual(
      expect.objectContaining({ message: `${prefix}. ${phrase}. ${suffix}.` }),
    );
  },
);

it.each(["Please repeat please stop talking please", 'Please say "please stop talking please".'])(
  "keeps a request to repeat the assistant intact: %s",
  async (request) => {
    const h = harness();
    const audio = await startReply(h, "The command is please stop talking please. Then wait.");
    h.recognize(request);
    expect(audio.src).toBe("");
    h.utterance();
    await vi.advanceTimersByTimeAsync(0);
    const turns = h.request.mock.calls.filter(([method]) => method === "chat.send");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.[1]).toEqual(expect.objectContaining({ message: request }));
  },
);
