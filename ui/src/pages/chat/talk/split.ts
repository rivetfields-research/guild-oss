import { mergeChatStreamMessage } from "@openclaw/gateway-client/browser";
import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import type { GatewayBrowserClient, GatewayEventFrame } from "../../../api/gateway.ts";
import { t } from "../../../i18n/index.ts";
import { formatUiError } from "../../../lib/format-error.ts";
import type { GatewaySpeechPlayback, SpeechStream } from "../../../lib/speech-playback.ts";
import { isTerminalFailureChatSendAck, type ChatSendAck } from "../chat-send-ack.ts";
import { ComposerDictationSession } from "../composer-dictation-session.ts";
import {
  waitForChatResult,
  type RealtimeTalkCallbacks,
  type RealtimeTalkTransport,
} from "./shared.ts";
import { SpokenReplyStream } from "./spoken-stream.ts";

export type SplitTalkOptions = {
  silenceTimeoutMs: number;
  speechMethod: "talk.speak" | "tts.speak";
  sendMessage: (
    message: string,
    runId: string,
    options?: { thinking?: string },
  ) => Promise<ChatSendAck>;
  playback: GatewaySpeechPlayback;
  maxTextLength?: number;
  /** Reasoning effort for voice turns (talk.consultThinkingLevel); the session's otherwise. */
  thinking?: string;
};

function streamedText(message: unknown): string {
  const record = asOptionalObjectRecord(message);
  if (!record) {
    return "";
  }
  if (typeof record.content === "string") {
    return record.content;
  }
  const content = Array.isArray(record.content) ? record.content : [];
  return content
    .map((block) => {
      const entry = asOptionalObjectRecord(block);
      return entry?.type === "text" && typeof entry.text === "string" ? entry.text : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

type VoiceReply = {
  controller: AbortController;
  runId: string | undefined;
  answer: string;
};

function spokenWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function isStopCommand(text: string): boolean {
  // Require a complete recognized utterance: "stop by the store" and quoted
  // requests such as "say stop" must remain ordinary turns.
  return /^(?:please )?stop(?: talking| speaking)?(?: please)?(?:[.!?,; ]+(?:please )?stop(?: talking| speaking)?(?: please)?)*[.!?]*$/i.test(
    text.trim(),
  );
}

function stripPlaybackEcho(text: string, answer: string): string {
  if (!answer || isStopCommand(text)) {
    return text;
  }
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const reference = ` ${spokenWords(answer)} `;
  const matches = (start: number, end: number) =>
    reference.includes(
      ` ${words
        .slice(start, end)
        .map((word) => word[0].toLowerCase())
        .join(" ")} `,
    );
  let start = 0;
  let end = words.length;
  // Substantial exact copies at the edges can surround a control command.
  // Keep ordinary speech intact, including requested quotes of the assistant.
  for (let length = words.length; length >= 4; length -= 1) {
    if (matches(0, length)) {
      start = length;
      break;
    }
  }
  if (start === words.length && start > 0) {
    return "";
  }
  for (let length = words.length - start; length >= 4; length -= 1) {
    if (matches(words.length - length, words.length)) {
      end = words.length - length;
      break;
    }
  }
  if (start === 0 && end === words.length) {
    return text;
  }
  const from = start === 0 ? 0 : words[start - 1]!.index + words[start - 1]![0].length;
  const to = end === words.length ? text.length : words[end]!.index;
  const residual = text.slice(from, to).replace(/^[\s.!?,;:]+|[\s.!?,;:]+$/g, "");
  return !residual || isStopCommand(residual) ? residual : text;
}

/** Split Talk uses the same capture, chat, and speech owners as the composer. */
export class SplitTalkTransport implements RealtimeTalkTransport {
  private capture: ComposerDictationSession | null = null;
  private captureEchoText: string | undefined;
  private finishing: ComposerDictationSession | null = null;
  private closed = false;
  private reply: VoiceReply | undefined;

  constructor(
    private readonly client: GatewayBrowserClient,
    private readonly sessionKey: string,
    private readonly callbacks: RealtimeTalkCallbacks,
    private readonly options: SplitTalkOptions,
    private readonly inputDeviceId?: string,
  ) {}

  async start(): Promise<"ready" | "cancelled"> {
    this.callbacks.onVideoCapability?.(false);
    await this.listen();
    return this.closed ? "cancelled" : "ready";
  }

  stop(): void {
    this.closed = true;
    const capture = this.capture;
    this.capture = null;
    void capture?.cancel().catch(() => undefined);
    this.interruptReply();
    this.options.playback.stop();
    this.callbacks.onInputLevel?.(0);
  }

  private interruptReply(): void {
    const reply = this.reply;
    this.reply = undefined;
    if (reply) {
      this.options.playback.interrupt();
    }
    reply?.controller.abort();
    if (reply?.runId) {
      void this.abortRun(reply.runId);
    }
  }

  private async listen(): Promise<void> {
    if (this.closed || this.capture) {
      return;
    }
    const capture = new ComposerDictationSession(
      this.client,
      {
        onReady: () => {
          if (!this.reply) {
            this.callbacks.onStatus?.("listening");
          }
        },
        onError: (message) => this.fail(new Error(message)),
        onLevel: (level) => this.callbacks.onInputLevel?.(level),
        onTranscriptChange: () => undefined,
        onSpeechStart: () => {
          // A provider final may arrive after playback ends. Attribute echo to
          // when this utterance began, not when transcription finally settles.
          this.captureEchoText = this.options.playback.isPlaying()
            ? (this.reply?.answer ?? "")
            : "";
        },
        onFinalTranscript: (text) => this.onSpeech(capture, text),
        filterFinalTranscript: (text) =>
          stripPlaybackEcho(
            text,
            this.captureEchoText ??
              (this.options.playback.isPlaying() ? (this.reply?.answer ?? "") : ""),
          ),
        onSilence: () => void this.completeTurn(capture),
      },
      {
        sessionKey: this.sessionKey,
        inputDeviceId: this.inputDeviceId,
        silenceTimeoutMs: this.options.silenceTimeoutMs,
        // 128 ms at 8 kHz: observe the configured silence window promptly while
        // leaving dictation's batching and the user's endpoint setting intact.
        audioBatchSize: 1024,
      },
    );
    this.capture = capture;
    this.captureEchoText = undefined;
    await capture.start();
  }

  private onSpeech(capture: ComposerDictationSession, text: string): void {
    if (this.closed || this.capture !== capture || (!this.reply && !isStopCommand(text))) {
      return;
    }
    this.interruptReply();
    if (isStopCommand(text)) {
      this.callbacks.onStatus?.("connecting", t("chat.voice.preparing"));
      this.capture = null;
      void capture.cancel().catch(() => undefined);
      void this.listen().catch((error: unknown) => this.fail(error));
    } else {
      this.callbacks.onStatus?.(this.finishing === capture ? "connecting" : "listening");
    }
    // An ordinary interruption stays in its capture until endpointing, so its
    // words become the next turn rather than being discarded with the reply.
  }

  private async completeTurn(capture: ComposerDictationSession): Promise<void> {
    if (this.closed || this.capture !== capture || this.finishing === capture) {
      return;
    }
    this.finishing = capture;
    if (!this.reply) {
      this.callbacks.onStatus?.("thinking");
    }
    try {
      const text = await capture.finish(true);
      if (this.closed || this.capture !== capture) {
        return;
      }
      this.capture = null;
      if (text) {
        this.interruptReply();
        if (!isStopCommand(text)) {
          void this.respond(text);
          return;
        }
      }
      await this.listen();
    } catch (error) {
      this.fail(error);
    } finally {
      if (this.finishing === capture) {
        this.finishing = null;
      }
    }
  }

  private async respond(message: string): Promise<void> {
    const reply: VoiceReply = {
      controller: new AbortController(),
      runId: crypto.randomUUID(),
      answer: "",
    };
    this.reply = reply;
    this.callbacks.onStatus?.("thinking");
    // The user explicitly started a continuous Voice session. Listen during the
    // reply as well, so speech can interrupt model work and playback.
    const listening = this.listen();
    void listening.catch((error: unknown) => this.fail(error));
    const isCurrent = () => !this.closed && this.reply === reply;
    // The reply is spoken sentence by sentence while it is still being written: the first
    // sentence plays while the model writes the rest. A fast model must not begin speaking
    // before interruption capture is ready, so playback (not synthesis) waits for it.
    const spoken = new SpokenReplyStream();
    let speech: SpeechStream | undefined;
    const speak = (pieces: string[]) => {
      if (!pieces.length || !isCurrent()) {
        return;
      }
      if (!speech) {
        this.callbacks.onStatus?.("listening");
        speech = this.options.playback.openStream(
          this.client,
          this.options.speechMethod,
          isCurrent,
          this.options.maxTextLength,
          listening,
        );
        void speech.done.catch(() => undefined);
      }
      for (const piece of pieces) {
        speech.push(piece);
      }
      reply.answer = spoken.text;
    };
    try {
      const answer = await this.send(message, reply, (text) => speak(spoken.update(text)));
      if (!isCurrent()) {
        return;
      }
      speak(spoken.finish(answer));
      const playing = speech as SpeechStream | undefined;
      if (playing) {
        playing.end();
        await playing.done;
      }
      if (this.reply === reply) {
        this.reply = undefined;
        this.callbacks.onStatus?.("listening");
      }
    } catch (error) {
      if (this.reply === reply) {
        this.fail(error);
      }
    }
  }

  private async send(
    message: string,
    reply: VoiceReply,
    onText: (text: string) => void,
  ): Promise<string> {
    const runId = reply.runId!;
    const waiting = {
      client: this.client,
      runId,
      timeoutMs: 120_000,
      signal: reply.controller.signal,
    };
    // A terminal event can precede the admission ACK; subscribe before sending.
    const answer = waitForChatResult(waiting);
    void answer.catch(() => undefined);
    // The reply's text as it streams, so speech can start before the run finishes.
    const runIds = new Set([runId]);
    let streamed: unknown;
    const unsubscribe = this.client.addEventListener((evt: GatewayEventFrame) => {
      if (evt.event !== "chat") {
        return;
      }
      const payload = evt.payload as
        | {
            runId?: unknown;
            state?: unknown;
            message?: unknown;
            deltaText?: unknown;
            replace?: unknown;
          }
        | undefined;
      if (
        payload?.state !== "delta" ||
        typeof payload.runId !== "string" ||
        !runIds.has(payload.runId)
      ) {
        return;
      }
      streamed = mergeChatStreamMessage(streamed, payload);
      const text = streamedText(streamed);
      if (text && !reply.controller.signal.aborted) {
        onText(text);
      }
    });
    try {
      const ack = await this.options.sendMessage(
        message,
        runId,
        this.options.thinking ? { thinking: this.options.thinking } : undefined,
      );
      if (this.closed || this.reply !== reply) {
        await this.abortRun(ack.runId);
        return "";
      }
      if (isTerminalFailureChatSendAck(ack)) {
        throw new Error(t("chat.voice.replyFailed"));
      }
      waiting.runId = ack.runId;
      runIds.add(ack.runId);
      reply.runId = ack.runId;
      const result = await answer;
      reply.runId = undefined;
      return result;
    } finally {
      unsubscribe();
      reply.controller.abort();
    }
  }

  private async abortRun(runId: string): Promise<void> {
    await this.client
      .request("chat.abort", { sessionKey: this.sessionKey, runId })
      .catch(() => undefined);
  }

  private fail(error: unknown): void {
    if (this.closed) {
      return;
    }
    this.stop();
    this.callbacks.onStatus?.("error", formatUiError(error));
  }
}
