/* @vitest-environment jsdom */

import { createSignal, flush } from "solid-js";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createTestGatewayClient } from "../../test-helpers/gateway-client.ts";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import type * as ComposerDictationModule from "../chat/composer-dictation.ts";
import { DraftDictationView, DraftDictationStatus } from "../chat/draft-dictation-view.tsx";

const dictationHarness = vi.hoisted(() => ({
  status: "ready" as "checking" | "ready" | "unavailable" | "unknown",
  openPicker: vi.fn(),
  options: null as null | {
    onCommit: (transcript: string) => void;
    onStateChange?: () => void;
  },
  controllers: [] as Array<{
    active: boolean;
    finalizing: boolean;
    transcript: string;
    finishActive: ReturnType<typeof vi.fn>;
    handleClick: ReturnType<typeof vi.fn>;
    handlePointerDown: () => void;
    startDirect: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("../chat/composer-dictation.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof ComposerDictationModule>()),
  ComposerDictationController: class {
    active = false;
    connecting = false;
    finalizing = false;
    transcript = "";
    private options: { onCommit: (transcript: string) => void; onStateChange?: () => void };

    get locksComposer() {
      return this.active;
    }

    handleClick = vi.fn(() => {
      if (this.active) {
        void this.finishActive();
      }
    });
    startDirect = vi.fn(() => {
      this.active = true;
      this.options.onStateChange?.();
      return true;
    });
    finishActive = vi.fn(async () => {
      this.options.onCommit("spoken task");
      this.active = false;
      this.options.onStateChange?.();
      return true;
    });

    constructor(options: { onCommit: (transcript: string) => void; onStateChange?: () => void }) {
      this.options = options;
      dictationHarness.options = options;
      dictationHarness.controllers.push(this);
    }
    update(options: { onCommit: (transcript: string) => void; onStateChange?: () => void }) {
      this.options = options;
      dictationHarness.options = options;
    }
    dispose() {
      this.active = false;
    }
    handlePointerDown() {
      this.active = true;
    }
  },
}));

vi.mock("../chat/composer-microphone-picker.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../chat/composer-microphone-picker.ts")>()),
  ComposerMicrophonePicker: class {
    devices = [];
    loading = false;
    open = false;
    issue = null;
    realtimeStatus = "ready";
    get dictationStatus() {
      return dictationHarness.status;
    }
    syncCatalog() {}
    handleOpen = dictationHarness.openPicker;
    handleClose() {}
    dispose() {}
  },
}));

import { DraftDictationControl } from "../chat/draft-dictation-control.ts";

describe("DraftDictationControl", () => {
  const client = createTestGatewayClient(async () => ({}));
  beforeEach(() => {
    dictationHarness.options = null;
    dictationHarness.controllers = [];
    dictationHarness.status = "ready";
    dictationHarness.openPicker.mockClear();
  });

  it("drops a final transcript when cloud placement claims the draft in flight", () => {
    let canCommit = true;
    const insertTranscript = vi.fn(() => "spoken task");
    const onMessage = vi.fn();
    const control = new DraftDictationControl({
      idleLabel: () => "Dictate",
      textarea: { captureSelection: vi.fn(), insertTranscript } as never,
      getClient: () => client,
      isConnected: () => true,
      canCommit: () => canCommit,
      onMessage,
      onError: vi.fn(),
      requestUpdate: vi.fn(),
    });

    control.prepare("agent-a");
    canCommit = false;
    dictationHarness.options?.onCommit("spoken task");

    expect(insertTranscript).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("starts canonical dictation from a plain microphone click", () => {
    const onError = vi.fn();
    const captureSelection = vi.fn();
    const control = new DraftDictationControl({
      idleLabel: () => "Dictate",
      textarea: {
        captureSelection,
        insertTranscript: vi.fn(() => "spoken task"),
      } as never,
      getClient: () => client,
      isConnected: () => true,
      canCommit: () => true,
      onMessage: vi.fn(),
      onError,
      requestUpdate: vi.fn(),
    });
    const container = document.createElement("div");
    mountSolid(() => <DraftDictationView control={control} ownerKey="agent-a" />, {
      container,
    });
    const microphone = container.querySelector<HTMLButtonElement>(".chat-send-btn--voice");

    microphone?.click();

    expect(microphone).not.toBeNull();
    expect(microphone?.classList.contains("chat-send-btn--hold-enabled")).toBe(false);
    expect(
      (microphone?.closest("openclaw-tooltip") as (HTMLElement & { content?: string }) | null)
        ?.content,
    ).toContain("Dictate");
    expect(captureSelection).toHaveBeenCalledOnce();
    expect(dictationHarness.controllers[0]?.startDirect).toHaveBeenCalledOnce();
    expect(dictationHarness.controllers[0]?.handleClick).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    control.dispose();
  });

  it("waits for draft dictation readiness while keeping an active Stop usable", () => {
    dictationHarness.status = "checking";
    const captureSelection = vi.fn();
    const onMessage = vi.fn();
    const control = new DraftDictationControl({
      textarea: { captureSelection, insertTranscript: vi.fn(() => "final draft") },
      getClient: () => client,
      isConnected: () => true,
      canCommit: () => true,
      onMessage,
      onError: vi.fn(),
    });
    onTestFinished(() => control.dispose());
    const [revision, setRevision] = createSignal({});
    const { container } = mountSolid(() => (
      <DraftDictationView control={control} ownerKey="agent-a" renderRevision={revision()} />
    ));
    const refresh = () => {
      setRevision({});
      flush();
    };
    const microphone = container.querySelector<HTMLButtonElement>(".chat-send-btn--voice")!;
    for (const status of ["checking", "unknown", "unavailable"] as const) {
      dictationHarness.status = status;
      refresh();
      expect(microphone.disabled).toBe(true);
      microphone.click();
      expect(dictationHarness.controllers[0]?.startDirect).not.toHaveBeenCalled();
      expect(dictationHarness.openPicker).not.toHaveBeenCalled();
      expect(captureSelection).not.toHaveBeenCalled();
    }
    dictationHarness.status = "ready";
    refresh();
    expect(microphone.disabled).toBe(false);
    microphone.click();
    expect(dictationHarness.controllers[0]?.startDirect).toHaveBeenCalledOnce();
    expect(captureSelection).toHaveBeenCalledOnce();
    expect(onMessage).not.toHaveBeenCalled();

    dictationHarness.status = "unknown";
    refresh();
    expect(microphone.disabled).toBe(false);
    microphone.click();
    expect(dictationHarness.controllers[0]?.finishActive).toHaveBeenCalledOnce();
  });

  it("shows recording and processing without exposing text or a Send shortcut", async () => {
    const onMessage = vi.fn();
    const control = new DraftDictationControl({
      textarea: { captureSelection: vi.fn(), insertTranscript: vi.fn(() => "draft spoken task") },
      getClient: () => client,
      isConnected: () => true,
      canCommit: () => true,
      onMessage,
      onError: vi.fn(),
    });
    onTestFinished(() => control.dispose());
    control.prepare("agent-a");
    const controller = dictationHarness.controllers[0]!;
    controller.active = true;
    controller.transcript = "private partial words";
    const [revision, setRevision] = createSignal({});
    const refresh = () => {
      setRevision({});
      flush();
    };
    const { container } = mountSolid(() => (
      <>
        <DraftDictationStatus control={control} renderRevision={revision()} />
        <DraftDictationView control={control} ownerKey="agent-a" renderRevision={revision()} />
      </>
    ));
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Recording");
    expect(container.textContent).not.toContain("private partial words");
    expect(onMessage).not.toHaveBeenCalled();
    expect(container.querySelector(".chat-send-btn--dictation-commit")).toBeNull();

    controller.finalizing = true;
    refresh();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Finishing");
    const stop = container.querySelector<HTMLButtonElement>(".chat-send-btn--dictating");
    expect(stop?.querySelector(".btn__spinner")).not.toBeNull();
    stop?.click();
    expect(controller.finishActive).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();

    controller.finalizing = false;
    refresh();
    stop?.click();
    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledExactlyOnceWith("draft spoken task"));
  });

  it("cancels active dictation and drops its late transcript when the route owner changes", () => {
    const insertTranscript = vi.fn(() => "route B draft");
    const onMessage = vi.fn();
    const control = new DraftDictationControl({
      idleLabel: () => "Dictate",
      textarea: { captureSelection: vi.fn(), insertTranscript } as never,
      getClient: () => client,
      isConnected: () => true,
      canCommit: () => true,
      onMessage,
      onError: vi.fn(),
      requestUpdate: vi.fn(),
    });

    control.prepare("agent-a");
    const routeAController = dictationHarness.controllers[0];
    routeAController?.handlePointerDown();
    const routeACommit = dictationHarness.options?.onCommit;

    control.prepare("agent-a");
    expect(dictationHarness.controllers).toHaveLength(1);
    expect(routeAController?.active).toBe(true);

    control.prepare("agent-b");
    routeACommit?.("late route A transcript");

    expect(routeAController?.active).toBe(false);
    expect(dictationHarness.controllers).toHaveLength(2);
    expect(insertTranscript).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });
});
