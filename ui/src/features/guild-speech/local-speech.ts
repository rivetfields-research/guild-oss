/**
 * Speech-to-text on this Mac, as Settings → Voice shows it. Guild for Mac passes a small bridge
 * (window.guildApp.speech) into its workspace window: whether whisper.cpp and a speech model are
 * there, and the model download the person starts themselves. In a browser there is none.
 */
import { createSignal } from "solid-js";

export type SpeechDownload =
  | { state: "idle" | "done" | "cancelled" }
  | { state: "downloading"; received: number; total: number }
  | { state: "error"; error: string };

export type LocalSpeechState = {
  ready: boolean;
  whisper: boolean;
  model: boolean;
  modelName?: string;
  installCommand: string;
  downloadSize: number;
  download: SpeechDownload;
};

type Bridge = {
  state: () => Promise<unknown>;
  download: () => void;
  cancel: () => void;
  onChange: (callback: (state: unknown) => void) => () => void;
};

const MODEL_NAME = /^ggml-[\w.-]{1,80}\.bin$/;
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

function readDownload(value: unknown): SpeechDownload {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  switch (raw.state) {
    case "downloading": {
      const received = count(raw.received);
      const total = count(raw.total);
      return received !== undefined && total
        ? { state: "downloading", received, total }
        : { state: "downloading", received: 0, total: 0 };
    }
    case "error":
      return {
        state: "error",
        error:
          typeof raw.error === "string" && raw.error.length <= 200
            ? raw.error
            : "The download failed.",
      };
    case "done":
    case "cancelled":
      return { state: raw.state };
    default:
      return { state: "idle" };
  }
}

/** The main process's answer, checked field by field. */
export function readLocalSpeechState(value: unknown): LocalSpeechState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.whisper !== "boolean" || typeof raw.model !== "boolean") return undefined;
  const installCommand =
    typeof raw.installCommand === "string" && raw.installCommand.length <= 120
      ? raw.installCommand
      : "brew install whisper-cpp";
  return {
    ready: raw.whisper && raw.model,
    whisper: raw.whisper,
    model: raw.model,
    ...(typeof raw.modelName === "string" && MODEL_NAME.test(raw.modelName)
      ? { modelName: raw.modelName }
      : {}),
    installCommand,
    downloadSize: count(raw.downloadSize) ?? 0,
    download: readDownload(raw.download),
  };
}

export function localSpeechBridge(scope: unknown = globalThis): Bridge | undefined {
  const speech = (scope as { guildApp?: { speech?: Partial<Bridge> } } | null)?.guildApp?.speech;
  return speech &&
    typeof speech.state === "function" &&
    typeof speech.download === "function" &&
    typeof speech.cancel === "function" &&
    typeof speech.onChange === "function"
    ? (speech as Bridge)
    : undefined;
}

/** "488 MB" */
export function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

export function useLocalSpeech(bridge = localSpeechBridge()) {
  const [view, setView] = createSignal<LocalSpeechState | undefined>();
  const apply = (state: unknown) => {
    const next = readLocalSpeechState(state);
    if (next) setView(next);
  };
  if (!bridge) {
    return { view, bridge, refresh: () => {}, stop: () => {} };
  }
  const stop = bridge.onChange(apply);
  const refresh = () => void bridge.state().then(apply, () => {});
  refresh();
  return { view, bridge, refresh, stop };
}
