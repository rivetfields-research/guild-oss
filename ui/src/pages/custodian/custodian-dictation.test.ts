/* @vitest-environment jsdom */

import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayEventListener } from "../../api/gateway.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { MockAudioContext, processors } from "../chat/composer-dictation.test-fixtures.ts";
import { createContext, mountPage } from "./custodian-page.test-harness.ts";
import { CustodianSessionStore } from "./custodian-session-store.ts";

const listeners = new Set<GatewayEventListener>();
const stopTrack = vi.fn();
const closeAudio = vi.fn(async () => undefined);
const getUserMedia = vi.fn(async () => ({
  getTracks: () => [Object.assign(new EventTarget(), { stop: stopTrack })],
}));
let mediaDevicesDescriptor: PropertyDescriptor | undefined;

class AudioContextFixture extends MockAudioContext {
  override readonly close = closeAudio;
}

function emit(payload: Record<string, unknown>) {
  for (const listener of listeners) {
    listener({ type: "event", event: "talk.event", payload });
  }
}

async function mount(
  transcriptionReady = true,
  agentsList?: NonNullable<Parameters<typeof createContext>[2]>["agentsList"],
) {
  const request = vi.fn(async (method: string) => {
    if (method === "openclaw.chat") {
      return { sessionId: "chief-conversation", reply: "Ready.", action: "none" };
    }
    if (method === "talk.session.create") {
      return {
        sessionId: "chief-dictation",
        transcriptionSessionId: "chief-dictation",
        audio: { inputEncoding: "g711_ulaw", inputSampleRateHz: 8000 },
      };
    }
    return {};
  });
  const harness = createContext(request, ["openclaw.chat"], { transcriptionReady, agentsList });
  Object.assign(harness.context.gateway.snapshot.client!, {
    addEventListener: (listener: GatewayEventListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const mounted = await mountPage(harness.context, { onboarding: false });
  if (!mounted.page.store.setupRequired) {
    await waitForFast(() => expect(mounted.page.store.canSend).toBe(true));
  }
  await mounted.page.updateComplete;
  return { ...harness, ...mounted, request };
}

function microphone(page: HTMLElement) {
  const button = page.querySelector<HTMLButtonElement>(".chat-send-btn--voice");
  expect(button).not.toBeNull();
  return button!;
}

async function start(page: HTMLElement, request: ReturnType<typeof vi.fn>) {
  // Chief readiness and transcription readiness are independent. Check the
  // rendered capability picker before asking the microphone to start capture.
  const picker = page.querySelector<HTMLButtonElement>(".chat-talk-input-picker__trigger")!;
  picker.click();
  await waitForFast(() => {
    expect(page.querySelector("[data-chat-talk-device]")).not.toBeNull();
    expect(page.querySelector('[data-chat-talk-capability="dictation"]')).toBeNull();
  });
  picker.click();
  await waitForFast(() => expect(picker.getAttribute("aria-expanded")).toBe("false"));
  microphone(page).click();
  await waitForFast(() =>
    expect(request).toHaveBeenCalledWith("talk.session.create", {
      mode: "transcription",
      transport: "gateway-relay",
      brain: "none",
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState({}, "", "/");
  listeners.clear();
  processors.length = 0;
  stopTrack.mockClear();
  closeAudio.mockClear();
  getUserMedia.mockClear();
  mediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices: async () => [
        { kind: "audioinput", deviceId: "test-mic", label: "Test microphone" },
      ],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
  vi.stubGlobal("AudioContext", AudioContextFixture);
  vi.stubGlobal(
    "Audio",
    class {
      play = async () => undefined;
      pause() {}
    },
  );
});

afterEach(async () => {
  document.body.replaceChildren();
  await Promise.resolve();
  if (mediaDevicesDescriptor) {
    Object.defineProperty(navigator, "mediaDevices", mediaDevicesDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Chief draft dictation", () => {
  it("inserts at the caret and sends only after an explicit Send", async () => {
    const { page, request } = await mount();
    expect(getUserMedia).not.toHaveBeenCalled();
    page.store.setInput("ship it");
    await page.updateComplete;
    const textarea = page.querySelector<HTMLTextAreaElement>("textarea")!;
    textarea.setSelectionRange(5, 5);
    await start(page, request);
    emit({ transcriptionSessionId: "chief-dictation", type: "partial", text: "please" });
    await page.updateComplete;
    expect(textarea.value).toBe("ship it");
    expect(page.querySelector(".agent-chat__dictation-status")?.textContent).toContain("Recording");
    expect(page.textContent).not.toContain("please");
    expect(page.querySelector(".chat-send-btn--dictation-commit")).toBeNull();
    expect(page.store.input).toBe("ship it");
    page.querySelector<HTMLButtonElement>(".chat-send-btn--dictating")!.click();
    expect(page.store.input).toBe("ship it");
    emit({
      transcriptionSessionId: "chief-dictation",
      type: "transcript",
      text: "please",
      final: true,
    });
    emit({ transcriptionSessionId: "chief-dictation", type: "close", reason: "completed" });
    await waitForFast(() => expect(page.store.input).toBe("ship please it"));
    expect(request.mock.calls.filter(([method]) => method === "openclaw.chat")).toHaveLength(1);
    expect(page.querySelector(".chat-send-btn--dictation-commit")).toBeNull();
    expect(textarea.disabled).toBe(false);
    expect(textarea.readOnly).toBe(false);
    textarea.value = "ship please it edited";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(page.store.input).toBe("ship please it edited");
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(closeAudio).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
    page
      .querySelector<HTMLButtonElement>(".agent-chat__composer-actions > .chat-send-btn")!
      .click();
    await waitForFast(() =>
      expect(request).toHaveBeenCalledWith(
        "openclaw.chat",
        expect.objectContaining({ message: "ship please it edited" }),
        expect.anything(),
      ),
    );
  });

  it.each(["disconnect", "variant", "store", "sensitive", "wizard"] as const)(
    "retires pending transcripts on %s and keeps them out of the replacement draft",
    async (replacement) => {
      const { page, request, setGatewaySnapshot } = await mount();
      page.store.setInput("original draft");
      await page.updateComplete;
      await start(page, request);
      if (replacement !== "sensitive") {
        page.querySelector<HTMLButtonElement>(".chat-send-btn--dictating")!.click();
        await waitForFast(() => expect(stopTrack).toHaveBeenCalledOnce());
      }
      if (replacement === "disconnect") {
        setGatewaySnapshot({ phase: "reconnecting" });
        setGatewaySnapshot({ phase: "connected" });
      } else if (replacement === "store") {
        const previousId = page.store.conversationId;
        page.store = new CustodianSessionStore();
        expect(page.store.conversationId).toBe(previousId);
        await page.updateComplete;
        await waitForFast(() => expect(page.store.canSend).toBe(true));
      } else if (replacement === "variant") {
        page.onboarding = true;
        await page.updateComplete;
      } else {
        page.store.sensitive = replacement === "sensitive";
        page.store.wizardInputPending = replacement === "wizard";
        page.store.setInput(replacement === "sensitive" ? "private test value" : "original draft");
        flush();
        expect(page.querySelector(".chat-send-btn--voice")).toBeNull();
        page.store.sensitive = false;
        page.store.wizardInputPending = false;
      }
      page.store.setInput("replacement draft");
      await page.updateComplete;
      emit({
        transcriptionSessionId: "chief-dictation",
        type: "transcript",
        text: "late text",
        final: true,
      });
      emit({ transcriptionSessionId: "chief-dictation", type: "close" });
      await Promise.resolve();
      flush();
      expect(page.store.input).toBe("replacement draft");
      expect(stopTrack).toHaveBeenCalledOnce();
      expect(listeners.size).toBe(0);
      expect(
        request.mock.calls.filter(([method]) => method === "talk.session.create"),
      ).toHaveLength(1);
    },
  );

  it("shows the unavailable provider and setup action without starting capture", async () => {
    const { page, context } = await mount(false);
    expect(microphone(page).disabled).toBe(true);
    page.querySelector<HTMLButtonElement>(".chat-talk-input-picker__trigger")!.click();
    await waitForFast(() =>
      expect(page.textContent).toContain("No transcription provider is configured."),
    );
    expect(getUserMedia).not.toHaveBeenCalled();
    const item = page.querySelector<HTMLElement>('[data-chat-talk-capability="dictation"]')!;
    expect(item.dataset.status).toBe("unavailable");
    item.closest("wa-dropdown")!.dispatchEvent(new CustomEvent("wa-select", { detail: { item } }));
    expect(context.navigate).toHaveBeenCalledWith("model-setup");
  });

  it("keeps dictation out of model setup", async () => {
    const { page, request } = await mount(true, {
      defaultId: "main",
      mainKey: "main",
      scope: "global",
      agents: [{ id: "main" }],
    });
    expect(page.store.setupRequired).toBe(true);
    expect(page.querySelector(".chat-send-btn--voice")).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([method]) => method === "talk.session.create")).toBe(false);
  });

  it.each(["route", "unmount"])(
    "finishes into the original Chief draft after %s without sending",
    async (departure) => {
      const { page, provider, request, setPathname } = await mount();
      const store = page.store;
      store.setInput("ship it");
      await page.updateComplete;
      page.querySelector<HTMLTextAreaElement>("textarea")!.setSelectionRange(5, 5);
      await start(page, request);
      if (departure === "route") {
        setPathname("/settings/channels");
      } else {
        provider.remove();
      }
      await waitForFast(() => expect(stopTrack).toHaveBeenCalledOnce());
      emit({
        transcriptionSessionId: "chief-dictation",
        type: "transcript",
        text: "please",
        final: true,
      });
      emit({ transcriptionSessionId: "chief-dictation", type: "close", reason: "completed" });
      await waitForFast(() => expect(store.input).toBe("ship please it"));
      expect(closeAudio).toHaveBeenCalledOnce();
      expect(listeners.size).toBe(0);
      expect(request.mock.calls.filter(([method]) => method === "openclaw.chat")).toHaveLength(1);
      expect(request).toHaveBeenCalledWith(
        "talk.session.close",
        { sessionId: "chief-dictation" },
        { timeoutMs: null },
      );
    },
  );

  it.each(["empty edit", "same-value edit", "clear", "send"] as const)(
    "preserves a newer Chief draft after detached dictation: %s",
    async (change) => {
      const { page, request, setPathname } = await mount();
      const store = page.store;
      const initial = change === "same-value edit" ? "ship it" : "";
      store.setInput(initial);
      await page.updateComplete;
      page.querySelector<HTMLTextAreaElement>("textarea")!.setSelectionRange(0, 0);
      await start(page, request);
      setPathname("/settings/channels");
      await waitForFast(() => expect(stopTrack).toHaveBeenCalledOnce());
      if (change === "clear") {
        // An explicit clear is meaningful even when capture began empty.
        store.setInput("");
      } else if (change === "send") {
        store.setInput("send this");
        await store.send();
      }
      const next = change === "same-value edit" ? initial : "newer draft";
      store.setInput(next);
      emit({
        transcriptionSessionId: "chief-dictation",
        type: "transcript",
        text: "please",
        final: true,
      });
      emit({ transcriptionSessionId: "chief-dictation", type: "close", reason: "completed" });
      await waitForFast(() => expect(listeners.size).toBe(0));
      if (change === "clear" || change === "send") {
        await Promise.resolve();
        expect(store.input).toBe(next);
      } else {
        await waitForFast(() => expect(store.input).toBe(`${next} please`));
      }
      expect(request.mock.calls.filter(([method]) => method === "openclaw.chat")).toHaveLength(
        change === "send" ? 2 : 1,
      );
    },
  );
});
