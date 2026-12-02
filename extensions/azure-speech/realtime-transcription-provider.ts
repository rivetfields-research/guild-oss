import type * as SpeechSdk from "microsoft-cognitiveservices-speech-sdk";
import type {
  RealtimeTranscriptionProviderConfig,
  RealtimeTranscriptionProviderConfiguredContext,
  RealtimeTranscriptionProviderPlugin,
  RealtimeTranscriptionProviderResolveConfigContext,
  RealtimeTranscriptionSession,
  RealtimeTranscriptionSessionCreateRequest,
} from "openclaw/plugin-sdk/realtime-transcription-session";
import { mulawToPcm } from "openclaw/plugin-sdk/realtime-voice-provider";
import { normalizeResolvedSecretInputString } from "openclaw/plugin-sdk/secret-input";
import {
  asOptionalRecord,
  normalizeOptionalString,
} from "openclaw/plugin-sdk/string-coerce-runtime";

const DEFAULT_MODEL = "speech-to-text";
const DEFAULT_LANGUAGE = "en-US";
const CONNECT_TIMEOUT_MS = 10_000;
const FINAL_DRAIN_MS = 4_500;
const MAX_SESSION_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_AUDIO_BYTES = 2 * 1024 * 1024;

type ConfigContext = {
  cfg?: RealtimeTranscriptionProviderConfiguredContext["cfg"];
  rawConfig: RealtimeTranscriptionProviderConfig;
};

type AzureTranscriptionSession = RealtimeTranscriptionSession & { finish(): Promise<void> };

type AzureTranscriptionProvider = Omit<RealtimeTranscriptionProviderPlugin, "createSession"> & {
  createSession(req: RealtimeTranscriptionSessionCreateRequest): AzureTranscriptionSession;
};

function resolveConfig({ cfg, rawConfig }: ConfigContext) {
  const central = asOptionalRecord(cfg?.talk?.providers?.["azure-speech"]);
  if (rawConfig.endpoint || rawConfig.baseUrl) {
    throw new Error(
      "Azure streaming transcription uses a region; custom endpoints are unsupported",
    );
  }
  const apiKey =
    normalizeResolvedSecretInputString({
      value: rawConfig.apiKey,
      path: "plugins.entries.voice-call.config.streaming.providers.azure-speech.apiKey",
    }) ??
    normalizeResolvedSecretInputString({
      value: central?.apiKey,
      path: "talk.providers.azure-speech.apiKey",
    }) ??
    normalizeOptionalString(process.env.AZURE_SPEECH_KEY) ??
    normalizeOptionalString(process.env.AZURE_SPEECH_API_KEY) ??
    normalizeOptionalString(process.env.SPEECH_KEY);
  const region =
    normalizeOptionalString(rawConfig.region) ??
    normalizeOptionalString(central?.region) ??
    normalizeOptionalString(process.env.AZURE_SPEECH_REGION) ??
    normalizeOptionalString(process.env.SPEECH_REGION);
  if (region && !/^[a-z][a-z0-9]*$/.test(region)) {
    throw new Error("Azure Speech region must be a standard Azure region identifier");
  }
  const language =
    normalizeOptionalString(rawConfig.language) ??
    normalizeOptionalString(central?.lang) ??
    DEFAULT_LANGUAGE;
  const model = normalizeOptionalString(rawConfig.model) ?? DEFAULT_MODEL;
  if (model !== DEFAULT_MODEL) {
    throw new Error(`Azure streaming transcription supports the ${DEFAULT_MODEL} model`);
  }
  return { apiKey, region, language, model };
}

function createAzureSession(
  req: RealtimeTranscriptionSessionCreateRequest,
  config: ReturnType<typeof resolveConfig> & { apiKey: string; region: string },
): AzureTranscriptionSession {
  let phase: "idle" | "connecting" | "open" | "draining" | "closed" = "idle";
  let recognizer: SpeechSdk.SpeechRecognizer | undefined;
  let connection: SpeechSdk.Connection | undefined;
  let stream: SpeechSdk.PushAudioInputStream | undefined;
  let connectPromise: Promise<void> | undefined;
  let finishPromise: Promise<void> | undefined;
  let settleConnect: ((error?: Error) => void) | undefined;
  let settleFinish: ((error?: Error) => void) | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let bytes = 0;
  const pendingAudio: Buffer[] = [];
  let pendingBytes = 0;
  let inputEnded = false;

  const endAudio = () => {
    if (!inputEnded && stream) {
      inputEnded = true;
      stream.close();
    }
  };
  const release = (finishError?: Error) => {
    phase = "closed";
    clearTimeout(connectTimer);
    clearTimeout(drainTimer);
    settleConnect?.();
    settleFinish?.(finishError);
    pendingAudio.length = 0;
    pendingBytes = 0;
    // Stop the SDK's connection owner before disposal can attempt a final send.
    // Otherwise a lost transport after a recognized phrase can reconnect internally.
    connection?.closeConnection(undefined, () => {});
    endAudio();
    recognizer?.close();
    stream = undefined;
    recognizer = undefined;
    connection = undefined;
  };
  const fail = (error: Error) => {
    if (phase === "closed") {
      return;
    }
    settleConnect?.(error);
    release(error);
    req.onError?.(error);
  };
  const writeAudio = (audio: Buffer) => {
    if (!stream) {
      throw new Error("Azure streaming transcription input is unavailable");
    }
    // Speech SDK owns WAV framing, continuous-turn boundaries and its unrecognized tail.
    // Its ArrayBuffer API requires a standalone buffer rather than Buffer's pooled backing store.
    stream.write(Uint8Array.from(mulawToPcm(audio)).buffer);
  };
  const beginDrain = () => {
    if (phase !== "open") {
      return;
    }
    phase = "draining";
    drainTimer = setTimeout(
      () =>
        fail(
          new Error("Azure streaming transcription finalization timed out; try dictation again"),
        ),
      FINAL_DRAIN_MS,
    );
    // EOF follows queued samples. Stopping recognition here would cancel them.
    try {
      endAudio();
    } catch {
      fail(new Error("Azure streaming transcription could not finalize audio"));
    }
  };

  const session: AzureTranscriptionSession = {
    connect() {
      if (phase === "closed") {
        return Promise.resolve();
      }
      connectPromise ??= new Promise<void>((resolve, reject) => {
        phase = "connecting";
        settleConnect = (error) => {
          clearTimeout(connectTimer);
          settleConnect = undefined;
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        };
        connectTimer = setTimeout(
          () => fail(new Error("Azure streaming transcription connection timed out")),
          CONNECT_TIMEOUT_MS,
        );
        void import("microsoft-cognitiveservices-speech-sdk")
          .then(
            (sdk) => {
              if (phase === "closed") {
                return;
              }
              const speechConfig = sdk.SpeechConfig.fromSubscription(config.apiKey, config.region);
              speechConfig.speechRecognitionLanguage = config.language;
              speechConfig.outputFormat = sdk.OutputFormat.Simple;
              // Do not silently reconnect and replay microphone audio after a transport failure.
              speechConfig.setProperty("SPEECH-Error-MaxRetryCount", "0");
              stream = sdk.AudioInputStream.createPushStream(
                sdk.AudioStreamFormat.getWaveFormatPCM(8000, 16, 1),
              );
              const audioConfig = sdk.AudioConfig.fromStreamInput(stream);
              recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
              connection = sdk.Connection.fromRecognizer(recognizer);
              connection.disconnected = () => {
                if (phase !== "closed") {
                  fail(
                    new Error(
                      "Azure streaming transcription connection was interrupted; start a new dictation",
                    ),
                  );
                }
              };
              recognizer.speechStartDetected = () => {
                if (phase === "open") {
                  req.onSpeechStart?.();
                }
              };
              recognizer.recognizing = (_sender, event) => {
                if (phase === "open" || phase === "draining") {
                  req.onPartial?.(event.result.text);
                }
              };
              recognizer.recognized = (_sender, event) => {
                if (phase !== "open" && phase !== "draining") {
                  return;
                }
                req.onPartial?.("");
                if (
                  event.result.reason === sdk.ResultReason.RecognizedSpeech &&
                  event.result.text
                ) {
                  req.onTranscript?.(event.result.text);
                }
              };
              recognizer.canceled = (_sender, event) => {
                if (event.reason === sdk.CancellationReason.Error) {
                  // SDK errorDetails can include transport diagnostics; expose only the stable code.
                  fail(
                    new Error(
                      `Azure streaming transcription failed (code ${event.errorCode}); check resource access, region, and quota`,
                    ),
                  );
                } else if (phase !== "closed" && phase !== "draining") {
                  fail(new Error("Azure streaming transcription ended before recording stopped"));
                }
              };
              recognizer.sessionStopped = () => {
                if (phase === "draining") {
                  release();
                } else if (phase !== "closed") {
                  fail(new Error("Azure streaming transcription disconnected while recording"));
                }
              };
              recognizer.startContinuousRecognitionAsync(
                () => {
                  if (phase === "connecting") {
                    phase = "open";
                    try {
                      for (const audio of pendingAudio) {
                        writeAudio(audio);
                      }
                      pendingAudio.length = 0;
                      pendingBytes = 0;
                      settleConnect?.();
                      if (finishPromise) {
                        beginDrain();
                      }
                    } catch {
                      fail(
                        new Error("Azure streaming transcription could not accept buffered audio"),
                      );
                    }
                  }
                },
                () =>
                  fail(
                    new Error(
                      "Azure streaming transcription could not start; check resource access and region",
                    ),
                  ),
              );
            },
            () =>
              fail(
                new Error(
                  "Azure Speech SDK is unavailable; install the azure-speech plugin dependencies",
                ),
              ),
          )
          .catch(() => fail(new Error("Azure streaming transcription could not initialize")));
      });
      return connectPromise;
    },
    isConnected: () => phase === "open",
    sendAudio(audio) {
      if (phase === "closed" || phase === "draining") {
        throw new Error("Azure streaming transcription is not connected");
      }
      if (audio.length === 0) {
        return;
      }
      if (bytes + audio.length > MAX_SESSION_AUDIO_BYTES) {
        const error = new Error(
          "Azure streaming transcription exceeded the 16 MiB session audio limit",
        );
        release(error);
        throw error;
      }
      bytes += audio.length;
      if (phase !== "open") {
        if (pendingBytes + audio.length > MAX_PENDING_AUDIO_BYTES) {
          const error = new Error(
            "Azure streaming transcription exceeded the 2 MiB pending audio limit",
          );
          release(error);
          throw error;
        }
        pendingAudio.push(audio);
        pendingBytes += audio.length;
        return;
      }
      try {
        writeAudio(audio);
      } catch {
        const error = new Error("Azure streaming transcription could not accept audio");
        release(error);
        throw error;
      }
    },
    finish() {
      if (finishPromise) {
        return finishPromise;
      }
      finishPromise = new Promise<void>((resolve, reject) => {
        settleFinish = (error) => {
          settleFinish = undefined;
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        };
      });
      // A disconnect can discard the owner while its finish request is outstanding.
      // Keep that rejection observed without changing the promise returned to callers.
      void finishPromise.catch(() => {});
      if (phase === "closed") {
        settleFinish?.(new Error("Azure streaming transcription session is closed"));
      } else if (phase === "idle") {
        // Finish also supports queued audio before the connection was explicitly started.
        void session.connect().catch(() => {});
      } else {
        beginDrain();
      }
      return finishPromise;
    },
    close() {
      if (phase !== "closed") {
        release(new Error("Azure streaming transcription was canceled"));
      }
    },
  };
  return session;
}

export function buildAzureRealtimeTranscriptionProvider(): AzureTranscriptionProvider {
  const isConfigured = ({
    cfg,
    providerConfig,
  }: RealtimeTranscriptionProviderConfiguredContext) => {
    const config = resolveConfig({ cfg, rawConfig: providerConfig });
    return Boolean(config.apiKey && config.region);
  };
  return {
    id: "azure-speech",
    label: "Azure Speech Streaming Transcription",
    defaultModel: DEFAULT_MODEL,
    models: [DEFAULT_MODEL],
    autoSelectOrder: 30,
    resolveConfig: (context: RealtimeTranscriptionProviderResolveConfigContext) =>
      resolveConfig(context),
    isConfigured,
    isConfiguredAsync: async (context) => isConfigured(context),
    createSession(req) {
      const config = resolveConfig({ cfg: req.cfg, rawConfig: req.providerConfig });
      if (!config.apiKey || !config.region) {
        throw new Error("Azure streaming transcription requires a resource key and region");
      }
      return createAzureSession(req, { ...config, apiKey: config.apiKey, region: config.region });
    },
  };
}
