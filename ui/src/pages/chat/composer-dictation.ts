import type { GatewayBrowserClient } from "../../api/gateway.ts";
import { t } from "../../i18n/index.ts";
import { GatewaySpeechPlayback } from "../../lib/speech-playback.ts";
import { showToast } from "../../lib/toast.ts";
import { ComposerDictationSession, formatDictationError } from "./composer-dictation-session.ts";
import { RealtimeTalkLevelSignal } from "./talk/level.ts";

const HOLD_ARM_DELAY_MS = 150,
  HOLD_PROGRESS_MS = 350;

type DictationPhase = "idle" | "pressing" | "holding" | "connecting" | "recording" | "stopping";

type ComposerDictationFailure = {
  kind: "interrupted" | "start";
  preservesText: boolean;
};

type ComposerDictationControllerOptions = {
  client: GatewayBrowserClient | null;
  sessionKey?: string;
  connected: boolean;
  enabled: boolean;
  dictationAvailable?: boolean;
  realtimeTalkActive: boolean;
  onCommit: (text: string, late?: true) => void;
  onError: (message: string, failure: ComposerDictationFailure) => void;
  onStateChange: () => void;
  onTap?: () => void;
  onDictationUnavailable?: () => void;
};

export { insertComposerDictation } from "./composer-dictation-text.ts";

export class ComposerDictationController {
  readonly inputLevel = new RealtimeTalkLevelSignal();
  private readonly playback = new GatewaySpeechPlayback();
  private options: ComposerDictationControllerOptions;
  private phase: DictationPhase = "idle";
  private pointerId: number | null = null;
  private pointerTarget: HTMLElement | null = null;
  private pointerBounds: DOMRect | null = null;
  private holdTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private session: ComposerDictationSession | null = null;
  private suppressedPointerId: number | null = null;
  private suppressClickTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private pendingCommitSession: ComposerDictationSession | null = null;
  private pendingFinish: Promise<boolean> | null = null;
  private detachedCommit: ((transcript: string) => void | Promise<void>) | null = null;
  private detached = false;
  private recordingConnection: { client: GatewayBrowserClient; generation: number } | null = null;
  private disposed = false;

  constructor(options: ComposerDictationControllerOptions) {
    this.options = options;
  }

  get active(): boolean {
    return this.phase === "connecting" || this.phase === "recording" || this.phase === "stopping";
  }

  get connecting(): boolean {
    return this.phase === "connecting";
  }

  get arming(): boolean {
    return this.phase === "holding";
  }

  get finalizing(): boolean {
    return this.phase === "stopping";
  }

  get locksComposer(): boolean {
    return this.phase !== "idle";
  }

  get transcript(): string {
    return this.session?.transcriptSnapshot() ?? "";
  }

  // Returns the stop promise so the confirming control can remain tied to the
  // session that actually inserted text into the draft.
  finishActive(): Promise<boolean> {
    return this.stop({ commit: true });
  }

  /** The original draft owner receives the final even after its view has left. */
  finishAndDetach(onCommit: (transcript: string) => void | Promise<void>): Promise<boolean> {
    if (this.detached) {
      return this.pendingFinish ?? Promise.resolve(false);
    }
    if (this.disposed || !this.active) {
      this.dispose();
      return Promise.resolve(false);
    }
    this.detached = true;
    this.disposed = true;
    this.detachedCommit = onCommit;
    this.clearClickSuppression();
    this.syncCancellationListeners();
    const finished = this.stop({ commit: true });
    // Capture has released the mic. Another view may start voice input while
    // this recording's provider is still finishing its original draft.
    this.playback.stop();
    return finished;
  }

  startDirect(): boolean {
    if (this.phase !== "idle" || !this.canHold()) {
      return false;
    }
    // Surfaces without Talk do not need the hold discriminator. Enter the same
    // session start path directly so capture, errors, partials and finalization stay canonical.
    this.setPhase("holding");
    void this.start();
    return true;
  }

  update(options: ComposerDictationControllerOptions): void {
    if (this.disposed) {
      return;
    }
    this.options = options;
    if (!options.connected && (this.active || this.pendingCommitSession)) {
      void this.stop({ commit: false });
      options.onError(t("chat.composer.dictationDisconnected"), {
        kind: "interrupted",
        preservesText: false,
      });
      return;
    }
    if (this.phase === "stopping") {
      if (!this.canHold()) {
        void this.stop({ commit: false });
      }
      return;
    }
    if ((this.phase !== "idle" && !this.canHold()) || (this.active && !options.connected)) {
      void this.stop({ commit: false });
    }
  }

  handlePointerDown(event: PointerEvent): boolean {
    if (event.button !== 0 || this.phase !== "idle" || !this.canHold()) {
      return false;
    }
    event.preventDefault();
    this.pointerId = event.pointerId;
    this.pointerTarget = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.pointerBounds = this.pointerTarget?.getBoundingClientRect() ?? null;
    this.pointerTarget?.setPointerCapture?.(event.pointerId);
    this.pointerTarget?.addEventListener("lostpointercapture", this.handleDocumentPointerCancel);
    this.suppressedPointerId = event.pointerId;
    this.setPhase("pressing");
    // A normal click gets a quiet grace period. Only a sustained press enters
    // the visible 350ms ring, so the hold affordance cannot steal tap-to-talk.
    this.holdTimer = globalThis.setTimeout(() => {
      if (this.phase !== "pressing") {
        return;
      }
      this.setPhase("holding");
      this.holdTimer = globalThis.setTimeout(() => void this.start(), HOLD_PROGRESS_MS);
    }, HOLD_ARM_DELAY_MS);
    document.addEventListener("pointermove", this.handleDocumentPointerMove);
    document.addEventListener("pointerup", this.handleDocumentPointerUp);
    document.addEventListener("pointercancel", this.handleDocumentPointerCancel);
    document.addEventListener("pointerup", this.handleSuppressedPointerRelease);
    document.addEventListener("pointercancel", this.handleSuppressedPointerRelease);
    return true;
  }

  handleClick(event: MouseEvent): void {
    if (this.suppressedPointerId !== null) {
      this.clearClickSuppression();
      event.preventDefault();
      return;
    }
    if (this.active) {
      event.preventDefault();
      void this.finishActive();
      return;
    }
    if (this.phase !== "idle") {
      event.preventDefault();
      return;
    }
    this.options.onTap?.();
  }

  handleContextMenu(event: MouseEvent): void {
    if (this.phase !== "idle") {
      event.preventDefault();
    }
  }

  dispose(): void {
    if (this.detached) {
      return;
    }
    this.disposed = true;
    this.retirePendingCommit();
    this.clearClickSuppression();
    void this.stop({ commit: false });
  }

  private readonly handleDocumentPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId || !this.pointerBounds) {
      return;
    }
    const rect = this.pointerBounds;
    const outside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    if (outside) {
      void this.stop({ commit: false });
    }
  };

  private readonly handleDocumentPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) {
      return;
    }
    if (this.phase === "pressing" || this.phase === "holding") {
      const cleanTap = this.phase === "pressing";
      this.clearPointerGesture();
      this.setPhase("idle");
      if (cleanTap) {
        this.options.onTap?.();
      }
      this.expireClickSuppression();
      return;
    }
    void this.stop({ commit: true });
  };

  private readonly handleDocumentPointerCancel = (event: PointerEvent): void => {
    if (event.pointerId === this.pointerId) {
      void this.stop({ commit: false });
    }
  };

  private readonly handleSuppressedPointerRelease = (event: PointerEvent): void => {
    if (event.pointerId === this.suppressedPointerId) {
      this.expireClickSuppression();
    }
  };

  private readonly handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || (this.phase === "idle" && !this.pendingCommitSession)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void this.stop({ commit: false });
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      this.handleWindowBlur();
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.clearClickSuppression();
    void this.stop({ commit: this.active });
  };

  private canHold(): boolean {
    return (
      !this.disposed &&
      this.options.enabled &&
      this.options.connected &&
      !this.options.realtimeTalkActive &&
      this.options.client !== null
    );
  }

  private async start(): Promise<void> {
    const client = this.options.client;
    if (this.phase !== "holding" || !client || !this.canHold()) {
      await this.stop({ commit: false });
      return;
    }
    if (this.options.dictationAvailable === false) {
      this.clearPointerGesture();
      this.setPhase("idle");
      this.options.onDictationUnavailable?.();
      // The held pointer still owns a synthetic click. Its release expires this
      // suppression only after handleClick has had a chance to consume the tail.
      return;
    }
    // Crossing the threshold latches dictation. Pointer ownership ends here,
    // while Escape/visibility/blur keep guarding the live capture lifecycle.
    this.clearPointerGesture();
    this.recordingConnection = { client, generation: client.connectionGeneration };
    this.setPhase("connecting");
    const session = new ComposerDictationSession(
      client,
      {
        onError: (message) => {
          if (this.session !== session && this.pendingCommitSession !== session) {
            return;
          }
          try {
            if (!this.detached) {
              this.options.onError(message, { kind: "interrupted", preservesText: false });
            } else {
              showToast({ message: t("chat.composer.dictationFailed") });
            }
          } finally {
            if (this.session === session) {
              void this.stop({ commit: false });
            } else if (this.pendingCommitSession === session) {
              this.retirePendingCommit();
            }
          }
        },
        onLevel: (level) => this.inputLevel.set(level),
        onTranscriptChange: () => this.options.onStateChange(),
        onReady: () => {
          if (this.session === session && this.phase === "connecting") {
            this.setPhase("recording");
          }
        },
      },
      { sessionKey: this.options.sessionKey },
    );
    this.retirePendingCommit();
    this.session = session;
    try {
      this.playback.prepare(client, () => void this.stop({ commit: false }));
      await session.start();
    } catch (error) {
      if (this.session !== session || this.disposed || this.finalizing) {
        return;
      }
      this.options.onError(formatDictationError(error), { kind: "start", preservesText: false });
      await this.stop({ commit: false });
    }
  }

  private stop(options: { commit: boolean }): Promise<boolean> {
    const wasActive = this.active;
    const session = this.session;
    if (!options.commit) {
      const wasPending = session !== null && this.pendingCommitSession === session;
      this.retirePendingCommit();
      this.clearPointerGesture();
      this.session = null;
      this.reset();
      if (!wasPending) {
        void session?.cancel().catch(() => undefined);
      }
      return Promise.resolve(false);
    }
    if (this.phase === "idle" || this.phase === "stopping") {
      return this.pendingFinish ?? Promise.resolve(false);
    }
    this.clearPointerGesture();
    if (!session) {
      this.reset();
      return Promise.resolve(false);
    }
    this.setPhase("stopping");
    // Keep recording and processing equally draft-only. Insert once Stop has
    // drained every final utterance; failure or cancellation leaves the draft alone.
    this.pendingCommitSession = session;
    this.syncCancellationListeners();
    const finished = session
      .finish(true)
      .then(async (lateTranscript) => {
        const ownsPendingCommit = this.pendingCommitSession === session;
        if (ownsPendingCommit) {
          this.pendingCommitSession = null;
          if (this.session === session) {
            this.session = null;
            this.reset();
          }
          this.playback.stop();
          this.syncCancellationListeners();
        }
        if (
          !ownsPendingCommit ||
          !lateTranscript ||
          !wasActive ||
          (this.disposed && !this.detached)
        ) {
          return false;
        }
        if (this.detached) {
          const connection = this.recordingConnection;
          if (
            !connection?.client.connected ||
            connection.client.connectionGeneration !== connection.generation
          ) {
            return false;
          }
          await this.detachedCommit?.(lateTranscript);
        } else {
          this.options.onCommit(lateTranscript);
        }
        return true;
      })
      .catch(() => {
        if (this.detached) {
          showToast({ message: t("chat.composer.dictationFailed") });
        }
        if (this.pendingCommitSession === session) {
          this.pendingCommitSession = null;
          if (this.session === session) {
            this.session = null;
            this.reset();
          }
          this.playback.stop();
          this.syncCancellationListeners();
        }
        return false;
      })
      .finally(() => {
        if (this.pendingFinish === finished) {
          this.pendingFinish = null;
        }
        this.detachedCommit = null;
      });
    this.pendingFinish = finished;
    return finished;
  }

  private reset(): void {
    this.inputLevel.set(0);
    this.setPhase("idle");
  }

  private retirePendingCommit(): void {
    const session = this.pendingCommitSession;
    this.pendingCommitSession = null;
    if (session && this.session === session) {
      this.session = null;
      this.reset();
    }
    this.playback.stop();
    this.syncCancellationListeners();
    void session?.cancel().catch(() => undefined);
  }

  private clearPointerGesture(): void {
    if (this.holdTimer !== null) {
      globalThis.clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    if (this.pointerId !== null) {
      this.pointerTarget?.removeEventListener(
        "lostpointercapture",
        this.handleDocumentPointerCancel,
      );
      try {
        this.pointerTarget?.releasePointerCapture?.(this.pointerId);
      } catch {
        // A reactive render can replace the button and implicitly release capture first.
      }
    }
    this.pointerId = null;
    this.pointerTarget = null;
    this.pointerBounds = null;
    document.removeEventListener("pointermove", this.handleDocumentPointerMove);
    document.removeEventListener("pointerup", this.handleDocumentPointerUp);
    document.removeEventListener("pointercancel", this.handleDocumentPointerCancel);
  }

  private expireClickSuppression(): void {
    if (this.suppressedPointerId === null || this.suppressClickTimer !== null) {
      return;
    }
    this.suppressClickTimer = globalThis.setTimeout(() => this.clearClickSuppression(), 0);
  }

  private clearClickSuppression(): void {
    if (this.suppressClickTimer !== null) {
      globalThis.clearTimeout(this.suppressClickTimer);
      this.suppressClickTimer = null;
    }
    document.removeEventListener("pointerup", this.handleSuppressedPointerRelease);
    document.removeEventListener("pointercancel", this.handleSuppressedPointerRelease);
    this.suppressedPointerId = null;
  }

  private setPhase(phase: DictationPhase): void {
    if (this.phase === phase) {
      return;
    }
    this.phase = phase;
    this.syncCancellationListeners();
    if (!this.detached) {
      this.options.onStateChange();
    }
  }

  private syncCancellationListeners(): void {
    if (!this.detached && (this.phase !== "idle" || this.pendingCommitSession)) {
      document.addEventListener("keydown", this.handleDocumentKeyDown);
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
      window.addEventListener("blur", this.handleWindowBlur);
    } else {
      document.removeEventListener("keydown", this.handleDocumentKeyDown);
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
      window.removeEventListener("blur", this.handleWindowBlur);
    }
  }
}
