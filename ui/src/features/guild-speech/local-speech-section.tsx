import { createSignal, onCleanup, Show } from "solid-js";
import {
  SettingsRow,
  SettingsSection,
  SettingsStatus,
  SettingsValue,
} from "../../components/solid/settings-ui.tsx";
import {
  formatMegabytes,
  localSpeechBridge,
  type LocalSpeechState,
  useLocalSpeech,
} from "./local-speech.ts";

/**
 * Settings → Voice in Guild for Mac: is speech-to-text on this Mac set up, and if not, the
 * steps. whisper.cpp comes from Homebrew for now (the command, with a copy button); the speech
 * model Guild downloads into its own folder, only when the person clicks Download.
 */
export function LocalSpeechSection(props: { bridge?: ReturnType<typeof localSpeechBridge> }) {
  // The app's bridge is fixed for the window's life; it is read once on mount.
  // oxlint-disable-next-line solid/reactivity
  const speech = useLocalSpeech(props.bridge ?? localSpeechBridge());
  onCleanup(speech.stop);
  return (
    <Show when={speech.bridge}>
      <SettingsSection
        title="Speech-to-text on this Mac"
        description="Dictation and Talk turn what you say into text on this Mac with whisper.cpp, so your audio stays here."
      >
        <Show when={speech.view()} fallback={<SettingsRow title="Status" description="…" />}>
          {(view) => (
            <>
              <StatusRow view={view()} />
              <Show when={!view().whisper}>
                <WhisperRow view={view()} onCheckAgain={speech.refresh} />
              </Show>
              <ModelRow
                view={view()}
                onDownload={() => speech.bridge!.download()}
                onCancel={() => speech.bridge!.cancel()}
              />
            </>
          )}
        </Show>
      </SettingsSection>
    </Show>
  );
}

function StatusRow(props: { view: LocalSpeechState }) {
  const description = () => {
    const { whisper, model } = props.view;
    if (whisper && model) {
      return "Guild uses it for Dictation and Talk.";
    }
    if (!whisper && !model) {
      return "It needs whisper.cpp and a speech model.";
    }
    return whisper ? "It needs a speech model." : "It needs whisper.cpp.";
  };
  return (
    <SettingsRow
      title="Status"
      role="status"
      description={description()}
      control={
        <SettingsStatus
          kind={props.view.ready ? "ok" : "warn"}
          label={props.view.ready ? "Ready" : "Not set up"}
        />
      }
    />
  );
}

function WhisperRow(props: { view: LocalSpeechState; onCheckAgain: () => void }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = () => {
    void navigator.clipboard
      ?.writeText(props.view.installCommand)
      .then(() => {
        setCopied(true);
        clearTimeout(timer);
        timer = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };
  return (
    <SettingsRow
      title="whisper.cpp"
      description="Install it with Homebrew: run this in Terminal, then check again."
      stacked
      control={
        <div class="local-speech__command">
          <code>{props.view.installCommand}</code>
          <button class="btn btn--sm" type="button" onClick={copy}>
            {copied() ? "Copied" : "Copy"}
          </button>
          <button class="btn btn--sm" type="button" onClick={() => props.onCheckAgain()}>
            Check again
          </button>
        </div>
      }
    />
  );
}

function ModelRow(props: { view: LocalSpeechState; onDownload: () => void; onCancel: () => void }) {
  const size = () => formatMegabytes(props.view.downloadSize);
  const download = () => props.view.download;
  const progress = () => {
    const step = download();
    if (step.state !== "downloading" || !step.total) {
      return undefined;
    }
    return {
      received: step.received,
      total: step.total,
      percent: Math.min(100, Math.floor((step.received / step.total) * 100)),
    };
  };
  const description = () => {
    const step = download();
    const current = progress();
    if (step.state === "downloading") {
      return current
        ? `Downloading… ${formatMegabytes(current.received)} of ${formatMegabytes(current.total)} (${current.percent}%)`
        : "Downloading…";
    }
    const offer = `whisper small.en (${size()}) from Hugging Face, saved in Guild's own folder. Guild checks the file before using it.`;
    if (step.state === "error") {
      return `${step.error} ${offer}`;
    }
    if (step.state === "cancelled") {
      return `Download cancelled. ${offer}`;
    }
    return offer;
  };
  return (
    <Show
      when={!props.view.model}
      fallback={
        <SettingsRow
          title="Speech model"
          control={<SettingsValue mono value={props.view.modelName ?? "…"} />}
        />
      }
    >
      <SettingsRow
        title="Speech model"
        role="status"
        description={description()}
        stacked
        control={
          <Show
            when={download().state === "downloading"}
            fallback={
              <button class="btn btn--sm primary" type="button" onClick={() => props.onDownload()}>
                {download().state === "error" ? `Try again (${size()})` : `Download ${size()}`}
              </button>
            }
          >
            <div class="local-speech__progress">
              <progress
                max={100}
                value={progress()?.percent ?? 0}
                aria-label="Speech model download"
              />
              <button class="btn btn--sm" type="button" onClick={() => props.onCancel()}>
                Cancel
              </button>
            </div>
          </Show>
        }
      />
    </Show>
  );
}
