/* @vitest-environment jsdom */

import type { TalkCatalogResult } from "@openclaw/gateway-protocol";
import { createComponent, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../../api/gateway.ts";
import type { ApplicationContext, ApplicationGatewaySnapshot } from "../../app/context.ts";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { createSolidApplicationContextProvider } from "../../test-helpers/solid-application-context.tsx";
import { flush, waitForSolid } from "../../test-helpers/solid-settle.ts";
import { TalkSettingsPage } from "./talk-page.tsx";
import {
  talkProviderKeyStatus,
  talkProviderSecretName,
  talkProviderSecretPrefix,
} from "./talk-provider-keys.tsx";
import { TALK_REALTIME_SECTION_ID } from "./talk-schema.ts";

const FAKE_KEY = "fake-test-key-not-real-0000";

type Provider = TalkCatalogResult["realtime"]["providers"][number];

function catalogProviders(overrides: Partial<Record<string, Partial<Provider>>> = {}): Provider[] {
  return [
    {
      id: "openai",
      label: "OpenAI Realtime Voice",
      configured: true,
      supportsBrowserSession: true,
      transports: ["webrtc", "gateway-relay"],
      ...overrides.openai,
    },
    {
      id: "google",
      label: "Google Gemini Live",
      configured: false,
      supportsBrowserSession: true,
      transports: ["provider-websocket", "gateway-relay"],
      ...overrides.google,
    },
    {
      id: "xai",
      label: "xAI Grok Voice",
      aliases: ["grok-voice"],
      configured: false,
      supportsBrowserSession: false,
      transports: ["gateway-relay"],
      ...overrides.xai,
    },
  ] as Provider[];
}

function createHarness(
  options: {
    transport?: string | null;
    providers?: Provider[];
    googleEntry?: Record<string, unknown>;
    patch?: () => Promise<boolean>;
  } = {},
) {
  const providers = options.providers ?? catalogProviders();
  const request = vi.fn(async (method: string, _params?: Record<string, unknown>) => {
    if (method === "talk.catalog") {
      return {
        modes: ["realtime"],
        transports: ["gateway-relay", "webrtc"],
        brains: ["agent-consult"],
        speech: { providers: [] },
        transcription: { providers: [] },
        realtime: { ready: true, activeProvider: "openai", providers },
      } satisfies TalkCatalogResult;
    }
    if (method === "secrets.store.set") {
      return { ok: true };
    }
    if (method === "secrets.store.delete") {
      return { ok: true };
    }
    throw new Error(`unexpected ${method}`);
  });
  const snapshot = {
    client: { request } as unknown as GatewayBrowserClient,
    phase: "connected",
    offlineStable: false,
    canvasPluginSurfaceUrl: null,
    hello: null,
    assistantAgentId: "main",
    sessionKey: "main",
    lastError: null,
    lastErrorCode: null,
  } as ApplicationGatewaySnapshot;
  const configForm: Record<string, unknown> = {
    talk: {
      realtime: {
        mode: "realtime",
        ...(options.transport === null ? {} : { transport: options.transport ?? "gateway-relay" }),
        ...(options.googleEntry ? { providers: { google: options.googleEntry } } : {}),
      },
    },
  };
  const patch = vi.fn(options.patch ?? (async () => true));
  const runtimeConfig = {
    state: {
      configForm,
      configSnapshot: { hash: "hash" },
      configLoading: false,
      configSaving: false,
      configApplying: false,
      lastError: null,
    },
    canPatch: true,
    patch,
    patchForm: vi.fn(),
    removeFormValue: vi.fn(),
    subscribe: () => () => undefined,
  };
  const context = {
    nativeDeviceSettings: null,
    gateway: {
      snapshot,
      connection: { gatewayUrl: "wss://gateway.example.test" },
      subscribe: () => () => undefined,
    },
    runtimeConfig,
  } as unknown as ApplicationContext;
  const page = document.createElement("div");
  document.body.append(page);
  const [config] = createSignal(configForm);
  const provider = createSolidApplicationContextProvider(context);
  mountSolid(
    () =>
      createComponent(TalkSettingsPage, {
        get configObject() {
          return config();
        },
      }),
    { container: page, wrapper: provider.wrapper },
  );
  flush();
  return {
    page,
    request,
    patch,
  };
}

function row(page: HTMLElement, providerId: string): HTMLElement {
  const element = page.querySelector<HTMLElement>(`[data-talk-provider="${providerId}"]`);
  if (!element) {
    throw new Error(`no row for ${providerId}`);
  }
  return element;
}

async function typeAndSave(page: HTMLElement, providerId: string, value: string) {
  const input = row(page, providerId).querySelector<HTMLInputElement>("input")!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  row(page, providerId).querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  flush();
}

afterEach(() => {
  cleanupSolid();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("Talk realtime provider keys", () => {
  it("shows each provider's status and what it needs", async () => {
    const { page } = createHarness();
    await waitForSolid(() =>
      expect(page.querySelector('[data-talk-provider="xai"]')).not.toBeNull(),
    );
    expect(row(page, "openai").textContent).toContain("Ready");
    expect(row(page, "google").textContent).toContain("Needs a Gemini API key");
    expect(row(page, "google").textContent).toContain("free tier");
    expect(row(page, "xai").textContent).toContain("Needs an xAI API key");
    for (const id of ["openai", "google", "xai"]) {
      const input = row(page, id).querySelector("input");
      expect(input?.type).toBe("password");
      expect(input?.value).toBe("");
    }
    expect(page.querySelector(`#${TALK_REALTIME_SECTION_ID}`)?.textContent).toContain(
      "Provider keys",
    );
  });

  it("says plainly when a provider cannot run with this window's transport", async () => {
    const { page } = createHarness({ transport: "webrtc" });
    await waitForSolid(() =>
      expect(page.querySelector('[data-talk-provider="xai"]')).not.toBeNull(),
    );
    expect(row(page, "xai").textContent).toContain("Can’t run here");
    expect(row(page, "xai").textContent).toContain("Talk is set to webrtc");
    expect(row(page, "google").textContent).not.toContain("Can’t run here");
  });

  it("stores the key in the secret store and points config at it", async () => {
    const { page, request, patch } = createHarness();
    await waitForSolid(() => expect(row(page, "google")).toBeTruthy());
    await typeAndSave(page, "google", FAKE_KEY);
    await waitForSolid(() => expect(patch).toHaveBeenCalledTimes(1));

    const setCall = request.mock.calls.find(([method]) => method === "secrets.store.set");
    const setParams = setCall?.[1] as { name: string; value: string; kind: string };
    expect(setParams.value).toBe(FAKE_KEY);
    expect(setParams.kind).toBe("secret");
    expect(setParams.name).toMatch(/^TALK_REALTIME_PROVIDERS_GOOGLE_API_KEY_[A-Z0-9]+$/u);
    expect(patch).toHaveBeenCalledWith({
      raw: {
        talk: {
          realtime: {
            providers: {
              google: { apiKey: { source: "store", provider: "default", id: setParams.name } },
            },
          },
        },
      },
      note: "talk: save google realtime voice key",
    });
    await waitForSolid(() => expect(row(page, "google").textContent).toContain("Key saved."));
    expect(row(page, "google").querySelector("input")?.value).toBe("");
    expect(page.innerHTML).not.toContain(FAKE_KEY);
    expect(request).not.toHaveBeenCalledWith("secrets.store.delete", expect.anything());
  });

  it("removes the new secret when the config write fails", async () => {
    const { page, request } = createHarness({ patch: async () => false });
    await waitForSolid(() => expect(row(page, "xai")).toBeTruthy());
    await typeAndSave(page, "xai", FAKE_KEY);
    await waitForSolid(() =>
      expect(request).toHaveBeenCalledWith("secrets.store.delete", {
        name: expect.stringMatching(/^TALK_REALTIME_PROVIDERS_XAI_API_KEY_/u),
      }),
    );
    await waitForSolid(() =>
      expect(row(page, "xai").textContent).toContain("Couldn’t save the key"),
    );
    expect(page.innerHTML).not.toContain(FAKE_KEY);
  });

  it("replaces a saved key without showing it and keeps the old entry", async () => {
    const previousId = "TALK_REALTIME_PROVIDERS_GOOGLE_API_KEY_OLD1";
    const { page, request, patch } = createHarness({
      googleEntry: { apiKey: { source: "store", provider: "default", id: previousId } },
    });
    await waitForSolid(() => expect(row(page, "google")).toBeTruthy());
    expect(row(page, "google").textContent).toContain("Replace key");
    expect(row(page, "google").textContent).toContain("A key is saved");
    await typeAndSave(page, "google", FAKE_KEY);
    await waitForSolid(() => expect(patch).toHaveBeenCalledTimes(1));
    // Another config key or auth profile may use the old entry, so it is never deleted here.
    expect(request).not.toHaveBeenCalledWith("secrets.store.delete", { name: previousId });
    expect(page.innerHTML).not.toContain(FAKE_KEY);
  });

  it("never renders a key that config holds in plain text", async () => {
    const literal = "fake-plaintext-key-should-not-render";
    const { page } = createHarness({ googleEntry: { apiKey: literal } });
    await waitForSolid(() => expect(row(page, "google")).toBeTruthy());
    expect(row(page, "google").textContent).toContain("A key is saved");
    expect(page.innerHTML).not.toContain(literal);
  });
});

describe("Talk provider key helpers", () => {
  it("builds secret store names the Gateway accepts", () => {
    expect(talkProviderSecretPrefix("xai-realtime-voice")).toBe(
      "TALK_REALTIME_PROVIDERS_XAI_REALTIME_VOICE_API_KEY_",
    );
    const name = talkProviderSecretName("google", "3f2a-9c1b-77de-0000");
    expect(name).toMatch(/^[A-Z][A-Z0-9_]{0,127}$/u);
    expect(name.startsWith("TALK_REALTIME_PROVIDERS_GOOGLE_API_KEY_")).toBe(true);
  });

  it("treats an unset transport as relay-capable", () => {
    const [, , xai] = catalogProviders();
    expect(talkProviderKeyStatus(xai!, null).runsHere).toBe(true);
    expect(talkProviderKeyStatus(xai!, "provider-websocket").runsHere).toBe(false);
  });
});
