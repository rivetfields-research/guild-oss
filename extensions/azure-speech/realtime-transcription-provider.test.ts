import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAzureRealtimeTranscriptionProvider } from "./realtime-transcription-provider.js";

type ResultEvent = { result: { reason: number; text: string } };
type FakeRecognizer = {
  recognizing?: (sender: unknown, event: ResultEvent) => void;
  recognized?: (sender: unknown, event: ResultEvent) => void;
  speechStartDetected?: () => void;
  sessionStopped?: () => void;
  canceled?: (
    sender: unknown,
    event: { reason: number; errorCode: number; errorDetails: string },
  ) => void;
  close: () => void;
  startContinuousRecognitionAsync: (ready: () => void, error: () => void) => void;
};

const fixture = vi.hoisted(() => {
  const start = { ready: () => {}, error: () => {} };
  const recognizer: FakeRecognizer = {
    close: vi.fn(),
    startContinuousRecognitionAsync: vi.fn((ready, error) => {
      start.ready = ready;
      start.error = error;
    }),
  };
  const speechConfig = {
    speechRecognitionLanguage: "",
    outputFormat: 0,
    setProperty: vi.fn(),
  };
  const stream = { write: vi.fn<(audio: ArrayBuffer) => void>(), close: vi.fn() };
  const audioConfig = { close: vi.fn() };
  const connection: { disconnected?: () => void; closeConnection: () => void } = {
    closeConnection: vi.fn(),
  };
  return {
    start,
    recognizer,
    speechConfig,
    stream,
    audioConfig,
    connection,
    fromSubscription: vi.fn(() => speechConfig),
    getWaveFormatPCM: vi.fn(() => "fixture-pcm-format"),
    createPushStream: vi.fn(() => stream),
    fromStreamInput: vi.fn(() => audioConfig),
  };
});

vi.mock("microsoft-cognitiveservices-speech-sdk", () => ({
  SpeechConfig: { fromSubscription: fixture.fromSubscription },
  OutputFormat: { Simple: 0 },
  AudioStreamFormat: { getWaveFormatPCM: fixture.getWaveFormatPCM },
  AudioInputStream: { createPushStream: fixture.createPushStream },
  AudioConfig: { fromStreamInput: fixture.fromStreamInput },
  Connection: { fromRecognizer: () => fixture.connection },
  SpeechRecognizer: vi.fn(function () {
    return fixture.recognizer;
  }),
  ResultReason: { RecognizedSpeech: 3, NoMatch: 0 },
  CancellationReason: { Error: 1 },
}));

const provider = buildAzureRealtimeTranscriptionProvider();
const providerConfig = { apiKey: "synthetic-resource-key", region: "westus3" };

async function openSession(callbacks = {}) {
  const session = provider.createSession({ providerConfig, ...callbacks });
  const connecting = session.connect();
  await vi.waitFor(() =>
    expect(fixture.recognizer.startContinuousRecognitionAsync).toHaveBeenCalled(),
  );
  fixture.start.ready();
  await connecting;
  return session;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of [
    "AZURE_SPEECH_KEY",
    "AZURE_SPEECH_API_KEY",
    "SPEECH_KEY",
    "AZURE_SPEECH_REGION",
    "SPEECH_REGION",
  ]) {
    vi.stubEnv(name, "");
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Azure streaming transcription", () => {
  it("uses the server's shared Talk connection without requiring a customer key", () => {
    const cfg = {
      talk: {
        providers: {
          "azure-speech": { apiKey: "central-fixture-key", region: "westus3", lang: "fr-FR" },
        },
      },
    };
    expect(provider.isConfigured({ cfg, providerConfig: {} })).toBe(true);
    expect(provider.resolveConfig?.({ cfg, rawConfig: {} })).toEqual({
      apiKey: "central-fixture-key",
      region: "westus3",
      language: "fr-FR",
      model: "speech-to-text",
    });
    expect(fixture.fromSubscription).not.toHaveBeenCalled();
  });

  it("streams independently decoded PCM8k into continuous recognition without transport retries", async () => {
    const session = await openSession();
    expect(session.isConnected()).toBe(true);
    session.sendAudio(Buffer.from([0xff, 0x00, 0x80]));
    expect(fixture.fromSubscription).toHaveBeenCalledWith("synthetic-resource-key", "westus3");
    expect(fixture.getWaveFormatPCM).toHaveBeenCalledWith(8000, 16, 1);
    expect(fixture.speechConfig.setProperty).toHaveBeenCalledWith(
      "SPEECH-Error-MaxRetryCount",
      "0",
    );
    expect(fixture.stream.write).toHaveBeenCalledOnce();
    const audio = fixture.stream.write.mock.calls[0]?.[0];
    expect(audio && [...new Uint8Array(audio)]).toEqual([0x00, 0x00, 0x84, 0x82, 0x7c, 0x7d]);
    session.close();
    fixture.recognizer.sessionStopped?.();
  });

  it("emits interim words and separate finals across continuous speech turns", async () => {
    const onPartial = vi.fn();
    const onTranscript = vi.fn();
    const session = await openSession({ onPartial, onTranscript });
    fixture.recognizer.recognizing?.(undefined, { result: { reason: 2, text: "first" } });
    fixture.recognizer.recognized?.(undefined, { result: { reason: 3, text: "First sentence." } });
    fixture.recognizer.recognizing?.(undefined, { result: { reason: 2, text: "second" } });
    fixture.recognizer.recognized?.(undefined, { result: { reason: 3, text: "Second sentence." } });
    expect(onPartial.mock.calls.map(([text]) => text)).toEqual(["first", "", "second", ""]);
    expect(onTranscript.mock.calls.map(([text]) => text)).toEqual([
      "First sentence.",
      "Second sentence.",
    ]);
    session.close();
    fixture.recognizer.sessionStopped?.();
  });

  it("preserves audio arriving before SDK import and connection readiness, in order", async () => {
    const session = provider.createSession({ providerConfig });
    const connecting = session.connect();
    session.sendAudio(Buffer.from([0xff]));
    await vi.waitFor(() =>
      expect(fixture.recognizer.startContinuousRecognitionAsync).toHaveBeenCalled(),
    );
    session.sendAudio(Buffer.from([0x00]));
    expect(fixture.stream.write).not.toHaveBeenCalled();
    const finishing = session.finish();
    fixture.start.ready();
    await connecting;
    expect(fixture.stream.write.mock.calls.map(([audio]) => [...new Uint8Array(audio)])).toEqual([
      [0x00, 0x00],
      [0x84, 0x82],
    ]);
    expect(fixture.stream.close).toHaveBeenCalledOnce();
    fixture.recognizer.sessionStopped?.();
    await finishing;
  });

  it("bounds audio queued for a connection that has not become ready", () => {
    const session = provider.createSession({ providerConfig });
    session.sendAudio(Buffer.alloc(2 * 1024 * 1024));
    expect(() => session.sendAudio(Buffer.from([0xff]))).toThrow("2 MiB pending audio limit");
    expect(fixture.stream.write).not.toHaveBeenCalled();
  });

  it("drains the final phrase after EOF and ignores callbacks after resources close", async () => {
    const onTranscript = vi.fn();
    const session = await openSession({ onTranscript });
    const finishing = session.finish();
    expect(session.finish()).toBe(finishing);
    let completed = false;
    void finishing.then(() => {
      completed = true;
    });
    expect(session.isConnected()).toBe(false);
    expect(fixture.stream.close).toHaveBeenCalledOnce();
    expect(fixture.recognizer.close).not.toHaveBeenCalled();
    fixture.recognizer.recognized?.(undefined, {
      result: { reason: 3, text: "Keep this in the draft." },
    });
    fixture.recognizer.canceled?.(undefined, { reason: 0, errorCode: 0, errorDetails: "" });
    await Promise.resolve();
    expect(completed).toBe(false);
    fixture.recognizer.sessionStopped?.();
    await finishing;
    expect(completed).toBe(true);
    fixture.recognizer.recognized?.(undefined, { result: { reason: 3, text: "Stale callback." } });
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("Keep this in the draft.");
    expect(fixture.recognizer.close).toHaveBeenCalledOnce();
    expect(fixture.stream.close).toHaveBeenCalledOnce();
    // The recognizer owns this configuration. Speech SDK 1.53's separate
    // AudioConfig.close() assumes a Promise from a push stream that returns void.
    expect(fixture.audioConfig.close).not.toHaveBeenCalled();
  });

  it("clears an unconfirmed hypothesis when Azure reports no match", async () => {
    const onPartial = vi.fn();
    const onTranscript = vi.fn();
    const session = await openSession({ onPartial, onTranscript });
    fixture.recognizer.recognizing?.(undefined, { result: { reason: 2, text: "unconfirmed" } });
    fixture.recognizer.recognized?.(undefined, { result: { reason: 0, text: "" } });
    expect(onPartial).toHaveBeenLastCalledWith("");
    expect(onTranscript).not.toHaveBeenCalled();
    session.close();
    fixture.recognizer.sessionStopped?.();
  });

  it("keeps SDK cancellation diagnostics private and closes the failed stream", async () => {
    const onError = vi.fn();
    const session = await openSession({ onError });
    const finishing = session.finish();
    const rejected = expect(finishing).rejects.toThrow("failed (code 3)");
    fixture.recognizer.canceled?.(undefined, {
      reason: 1,
      errorCode: 3,
      errorDetails: "private transport diagnostic synthetic-resource-key",
    });
    await rejected;
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      new Error(
        "Azure streaming transcription failed (code 3); check resource access, region, and quota",
      ),
    );
    expect(session.isConnected()).toBe(false);
    expect(fixture.recognizer.close).toHaveBeenCalledOnce();
  });

  it("releases a session canceled during connection without reviving it on late readiness", async () => {
    const onError = vi.fn();
    const session = provider.createSession({ providerConfig, onError });
    const connecting = session.connect();
    await vi.waitFor(() =>
      expect(fixture.recognizer.startContinuousRecognitionAsync).toHaveBeenCalled(),
    );
    session.close();
    fixture.start.ready();
    await connecting;
    expect(session.isConnected()).toBe(false);
    expect(fixture.recognizer.close).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("stops the SDK connection owner after transport loss instead of reconnecting it", async () => {
    const onError = vi.fn();
    const session = await openSession({ onError });
    const finishing = session.finish();
    const rejected = expect(finishing).rejects.toThrow("connection was interrupted");
    fixture.connection.disconnected?.();
    await rejected;
    expect(session.isConnected()).toBe(false);
    expect(fixture.connection.closeConnection).toHaveBeenCalledOnce();
    expect(fixture.recognizer.close).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      new Error("Azure streaming transcription connection was interrupted; start a new dictation"),
    );
  });

  it("bounds a provider that never delivers its final completion", async () => {
    const onError = vi.fn();
    const session = await openSession({ onError });
    vi.useFakeTimers();
    const finishing = session.finish();
    const rejected = expect(finishing).rejects.toThrow("finalization timed out");
    await vi.advanceTimersByTimeAsync(4_500);
    await rejected;
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      new Error("Azure streaming transcription finalization timed out; try dictation again"),
    );
    expect(fixture.recognizer.close).toHaveBeenCalledOnce();
    expect(() => session.sendAudio(Buffer.from([0xff]))).toThrow("not connected");
  });

  it("discards queued audio on immediate close and blocks all late callbacks", async () => {
    const onPartial = vi.fn();
    const onTranscript = vi.fn();
    const onError = vi.fn();
    const session = provider.createSession({ providerConfig, onPartial, onTranscript, onError });
    const connecting = session.connect();
    session.sendAudio(Buffer.from([0xff]));
    await vi.waitFor(() =>
      expect(fixture.recognizer.startContinuousRecognitionAsync).toHaveBeenCalled(),
    );
    const finishing = session.finish();
    const rejected = expect(finishing).rejects.toThrow("was canceled");
    session.close();
    session.close();
    fixture.start.ready();
    fixture.recognizer.recognizing?.(undefined, {
      result: { reason: 2, text: "discarded partial" },
    });
    fixture.recognizer.recognized?.(undefined, { result: { reason: 3, text: "discarded final" } });
    fixture.recognizer.sessionStopped?.();
    await connecting;
    await rejected;
    expect(fixture.stream.write).not.toHaveBeenCalled();
    expect(fixture.stream.close).toHaveBeenCalledOnce();
    expect(fixture.recognizer.close).toHaveBeenCalledOnce();
    expect(onPartial).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(session.finish()).toBe(finishing);
  });

  it("rejects missing credentials and routes that could move a resource key", () => {
    expect(provider.isConfigured({ providerConfig: {} })).toBe(false);
    expect(() => provider.createSession({ providerConfig: {} })).toThrow("resource key and region");
    expect(() =>
      provider.createSession({
        providerConfig: { ...providerConfig, region: "westus3.attacker.invalid" },
      }),
    ).toThrow("standard Azure region");
    expect(() =>
      provider.createSession({
        providerConfig: { ...providerConfig, endpoint: "https://attacker.invalid" },
      }),
    ).toThrow("custom endpoints are unsupported");
    expect(fixture.fromSubscription).not.toHaveBeenCalled();
  });
});
