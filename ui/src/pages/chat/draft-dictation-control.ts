import type { GatewayBrowserClient } from "../../api/gateway.ts";
import { patchSettings } from "../../app/settings.ts";
import { t } from "../../i18n/index.ts";
import type { ComposerDictationDraft } from "./composer-dictation-draft.ts";
import type { ComposerDictationSelection } from "./composer-dictation-text.ts";
import { ComposerDictationController } from "./composer-dictation.ts";
import { ComposerMicrophonePicker } from "./composer-microphone-picker.ts";

type DraftDictationOptions = {
  textarea: Pick<ComposerDictationDraft, "captureSelection" | "insertTranscript">;
  getClient: () => GatewayBrowserClient | null;
  isConnected: () => boolean;
  canCommit: () => boolean;
  onMessage: (message: string) => void;
  onError: (message: string) => void;
  captureDetachedCommit?: (
    selection: ComposerDictationSelection,
  ) => ((transcript: string) => void | Promise<void>) | undefined;
  idleLabel?: () => string;
  onOpenSettings?: () => void;
  requestUpdate?: () => void;
};

/**
 * Draft-only dictation shares capture and transcription with chat, without
 * starting Talk or sending a message when capture stops.
 */
export class DraftDictationControl {
  private readonly listeners = new Set<() => void>();
  private readonly requestUpdate = () => {
    this.options.requestUpdate?.();
    for (const listener of this.listeners) {
      listener();
    }
  };
  private readonly devicePicker: ComposerMicrophonePicker;
  private dictation: ComposerDictationController | null = null;
  private detachedCommit: ((transcript: string) => void | Promise<void>) | undefined;
  private owner: {
    key: string;
    client: GatewayBrowserClient | null;
    enabled: boolean;
    connected: boolean;
  } | null = null;

  constructor(private readonly options: DraftDictationOptions) {
    this.devicePicker = new ComposerMicrophonePicker(this.requestUpdate);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.retireDictation(true);
    this.owner = null;
    this.devicePicker.dispose();
  }

  cancel(): void {
    this.retireDictation(false);
    this.owner = null;
    this.devicePicker.dispose();
    this.requestUpdate();
  }

  private retireDictation(preserve: boolean): void {
    const controller = this.dictation;
    const commit = this.detachedCommit;
    this.dictation = null;
    this.detachedCommit = undefined;
    if (
      preserve &&
      commit &&
      this.owner?.connected &&
      this.owner.enabled &&
      this.options.isConnected() &&
      this.options.canCommit() &&
      this.options.getClient() === this.owner.client
    ) {
      void controller?.finishAndDetach(commit);
    } else {
      controller?.dispose();
    }
  }

  get active(): boolean {
    return this.dictation?.active === true;
  }

  get controller() {
    return this.dictation ?? undefined;
  }

  prepare(ownerKey: string, inputDeviceId?: string) {
    const client = this.options.getClient();
    const connected = this.options.isConnected() && client !== null;
    const enabled = this.options.canCommit();
    if (
      this.owner?.key !== ownerKey ||
      this.owner.client !== client ||
      this.owner.enabled !== enabled ||
      this.owner.connected !== connected
    ) {
      // Navigation can finish into a captured original draft. Permission,
      // connection and input-mode changes retain their explicit discard behavior.
      const navigated =
        this.owner !== null &&
        this.owner.key !== ownerKey &&
        this.owner.client === client &&
        this.owner.enabled === enabled &&
        this.owner.connected === connected;
      this.retireDictation(navigated);
      this.owner = { key: ownerKey, client, enabled, connected };
      this.devicePicker.dispose();
    }
    const owner = this.owner;
    const ownsDraft = () => this.owner === owner;
    this.devicePicker.syncCatalog(client, connected && enabled);
    const dictationOptions = {
      client,
      connected,
      enabled,
      dictationAvailable: this.devicePicker.dictationStatus === "ready",
      realtimeTalkActive: false,
      onCommit: (transcript: string, late?: true) => {
        // Route changes replace draft ownership. Object identity keeps even an
        // A -> B -> A transition from accepting the prior route's snapshot.
        if (
          !ownsDraft() ||
          !this.options.canCommit() ||
          !this.options.isConnected() ||
          this.options.getClient() !== client
        ) {
          return;
        }
        const next = this.options.textarea.insertTranscript(transcript, late);
        if (next !== null) {
          this.options.onMessage(next);
        }
        this.requestUpdate();
      },
      onError: (message: string) => {
        if (ownsDraft()) {
          this.options.onError(message);
        }
      },
      onStateChange: () => {
        if (ownsDraft()) {
          this.requestUpdate();
        }
      },
      onDictationUnavailable: this.devicePicker.handleOpen,
    };
    this.dictation ??= new ComposerDictationController(dictationOptions);
    this.dictation.update(dictationOptions);
    const dictation = this.dictation;

    return {
      voice: {
        connected,
        disabled: !enabled,
        dictationStatus: this.devicePicker.dictationStatus,
        readDictation: () => dictation,
        idleLabel: this.options.idleLabel?.() ?? t("chat.composer.dictationCapability"),
        microphonePicker: {
          devices: this.devicePicker.devices,
          loading: this.devicePicker.loading,
          open: this.devicePicker.open,
          selectedDeviceId: inputDeviceId?.trim() ?? "",
          voiceActive: false,
          issue: this.devicePicker.issue,
          showRealtimeCapability: false,
          onOpenDictationSettings: this.options.onOpenSettings,
          realtimeStatus: this.devicePicker.realtimeStatus,
          dictationStatus: this.devicePicker.dictationStatus,
          onOpen: this.devicePicker.handleOpen,
          onClose: this.devicePicker.handleClose,
          onRefreshCapabilities: this.devicePicker.refreshCatalog,
          onSelect: (deviceId: string) => {
            patchSettings({ realtimeTalkInputDeviceId: deviceId.trim() || undefined });
            this.devicePicker.handleClose();
          },
        },
        onDirectDictationStart: () => {
          const selection = this.options.textarea.captureSelection();
          this.detachedCommit = selection
            ? this.options.captureDetachedCommit?.(selection)
            : undefined;
        },
      },
    };
  }
}
