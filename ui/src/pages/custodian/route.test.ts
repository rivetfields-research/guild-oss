/* @vitest-environment jsdom */

import type { RouteLoaderOptions, RouteLocation } from "@openclaw/uirouter";
import { createComponent, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationContext } from "../../app/context.ts";
import { guildPresentation } from "../../app/guild-presentation.ts";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { createSolidApplicationContextProvider } from "../../test-helpers/solid-application-context.tsx";
import { createContext as createCustodianContext } from "./custodian-page.test-harness.ts";
import { CustodianRoute } from "./custodian-page.tsx";
import { page, type CustodianRouteData } from "./route.ts";

function location(search: string): RouteLocation {
  return { pathname: "/custodian", search, hash: "" };
}

function loadRoute(
  search: string,
  context: ApplicationContext = {} as ApplicationContext,
): CustodianRouteData {
  if (!page.loader) {
    throw new Error("custodian route has no loader");
  }
  return page.loader(context, {
    signal: new AbortController().signal,
    shouldRun: () => true,
    revalidating: false,
    location: location(search),
    deps: search,
    cause: "navigation",
  } satisfies RouteLoaderOptions) as CustodianRouteData;
}

function createContext(): ApplicationContext {
  const harness = createCustodianContext(vi.fn(), []);
  harness.setGatewaySnapshot({ client: null, phase: "stopped", hello: null });
  harness.context.agents.state.agentsList = null;
  return harness.context;
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("custodian route in Guild builds (one Chief)", () => {
  function guildContext(): ApplicationContext {
    const context = createContext();
    context.agents.state.agentsList = {
      defaultId: "main",
      mainKey: "main",
      scope: "per-sender",
      agents: [{ id: "main", name: "Chief of Staff" }],
    } as ApplicationContext["agents"]["state"]["agentsList"];
    return context;
  }

  function redirectTarget(search: string) {
    const result = loadRoute(search, guildContext()) as unknown as {
      type: string;
      location: { pathname: string; search: string };
    };
    expect(result.type).toBe("redirect");
    return result.location;
  }

  // Draft intents hand the chat location to the page, which navigates there itself: a loader
  // redirect into an already loaded chat drops the draft.
  function chiefChat(search: string) {
    const result = loadRoute(search, guildContext()) as { chiefChat?: RouteLocation };
    expect(result).not.toHaveProperty("type");
    expect(result.chiefChat).toBeDefined();
    return result.chiefChat ?? { pathname: "", search: "", hash: "" };
  }

  it("is on by default", () => {
    expect(guildPresentation.oneChief()).toBe(true);
  });

  it("starts a new Chief session instead of the system-agent screen", () => {
    const target = redirectTarget("");
    expect(target.pathname).toBe("/new");
    expect(target.search).toBe("?agent=main");
  });

  it("opens a new-worker intent in the main chat with a draft", () => {
    const target = chiefChat("?intent=new-agent");
    expect(target.pathname).toBe("/chat/main");
    expect(new URLSearchParams(target.search).get("draft")).toBe("Set up a new worker for me: ");
  });

  it("opens Telegram and Google setup in the main chat with a request for the Chief", () => {
    const telegram = chiefChat("?intent=connect-telegram");
    expect(telegram.pathname).toBe("/chat/main");
    const telegramDraft = new URLSearchParams(telegram.search).get("draft") ?? "";
    expect(telegramDraft).toContain("@BotFather");
    expect(telegramDraft).toContain("config_set_ref at channels.telegram.botToken");
    expect(telegramDraft).not.toContain("{brand}");
    const google = chiefChat("?intent=connect-google");
    expect(google.pathname).toBe("/chat/main");
    const googleDraft = new URLSearchParams(google.search).get("draft") ?? "";
    expect(googleDraft).toContain("Desktop app");
    expect(googleDraft).toContain("Choose the downloaded file");
  });

  it("opens the Chief chat with its draft through a normal navigation", async () => {
    const context = guildContext();
    const replace = vi.spyOn(context, "replace").mockImplementation(() => {});
    const provider = createSolidApplicationContextProvider(context);
    const data = loadRoute("?intent=connect-telegram", context);
    const { container } = mountSolid(() => createComponent(CustodianRoute, { data }), {
      wrapper: provider.wrapper,
    });
    flush();
    await Promise.resolve();
    expect(container.querySelector("openclaw-custodian-page")).toBeNull();
    expect(replace).toHaveBeenCalledExactlyOnceWith("chat", data.chiefChat);
  });

  it("keeps first-run setup and the browser check on the system-agent screen", () => {
    expect(loadRoute("?onboarding=1", guildContext())).toEqual({ onboarding: true, intent: null });
    expect(loadRoute("?chief=1&browserCheck=1", guildContext())).toEqual({
      onboarding: false,
      intent: null,
      browserCheck: true,
    });
  });
});

describe("custodian route", () => {
  beforeEach(() => {
    vi.spyOn(guildPresentation, "oneChief").mockReturnValue(false);
  });

  it("keys and resolves route data from onboarding search", () => {
    const context = {} as ApplicationContext;
    expect(page.loaderDeps?.(context, location(""))).toBe("");
    expect(loadRoute("")).toEqual({ onboarding: false, intent: null });
    expect(loadRoute("?onboarding=1")).toEqual({ onboarding: true, intent: null });
    expect(loadRoute("?intent=new-agent")).toEqual({ onboarding: false, intent: "new-agent" });
    expect(loadRoute("?intent=connect-google")).toEqual({
      onboarding: false,
      intent: "connect-google",
    });
    expect(loadRoute("?intent=connect-fax")).toEqual({ onboarding: false, intent: null });
    expect(loadRoute("?prototype=chief-of-staff")).toEqual({
      onboarding: false,
      intent: null,
    });
    expect(loadRoute("?prototype=unknown")).toEqual({ onboarding: false, intent: null });
    expect(loadRoute("?chief=1")).toEqual({ onboarding: false, intent: null });
    expect(loadRoute("?chief=1&browserCheck=1")).toEqual({
      onboarding: false,
      intent: null,
      browserCheck: true,
    });
  });

  it("renders mode-specific framing", async () => {
    const context = createContext();
    const provider = createSolidApplicationContextProvider(context);

    const [data, setData] = createSignal<CustodianRouteData>();
    const { container } = mountSolid(
      () =>
        createComponent(CustodianRoute, {
          get data() {
            return data();
          },
        }),
      { wrapper: provider.wrapper },
    );
    flush();
    expect(container.querySelector("openclaw-custodian-page")).toBeNull();

    setData({ onboarding: false, intent: null });
    flush();
    const normalPage = container.querySelector<HTMLElement & { updateComplete: Promise<boolean> }>(
      "openclaw-custodian-page",
    );
    await normalPage?.updateComplete;
    expect(normalPage?.querySelector(".custodian__header .btn")?.textContent?.trim()).toBe("Team");
    expect(normalPage?.querySelector(".custodian__identity h1")?.textContent).toBe(
      "Chief of Staff",
    );
    expect(
      normalPage?.querySelector(".custodian__mark .identity-avatar__agent-face"),
    ).not.toBeNull();
    expect(normalPage?.querySelector(".custodian__header p")).toBeNull();
    normalPage?.querySelector<HTMLButtonElement>(".custodian__header .btn")?.click();
    expect(context.navigate).toHaveBeenCalledExactlyOnceWith("agents-home");

    setData({ onboarding: true, intent: null });
    flush();
    const onboardingPage = container.querySelector<
      HTMLElement & { updateComplete: Promise<boolean> }
    >("openclaw-custodian-page");
    await onboardingPage?.updateComplete;
    expect(onboardingPage?.querySelector(".custodian__header .btn")).not.toBeNull();
    // Onboarding renders the minimal header: actions only, no identity block.
    expect(onboardingPage?.querySelector(".custodian__header--minimal")).not.toBeNull();
    expect(onboardingPage?.querySelector(".custodian__header p")).toBeNull();
    expect(onboardingPage?.querySelector(".custodian__identity")).toBeNull();
  });

  it.each([
    { search: "", browserCheck: false },
    { search: "?chief=1", browserCheck: false },
    { search: "?prototype=chief-of-staff", browserCheck: false },
    { search: "?chief=1&browserCheck=1", browserCheck: true },
  ])(
    "uses the real Chief assistant for $search with browser check $browserCheck",
    async ({ search, browserCheck }) => {
      const provider = createSolidApplicationContextProvider(createContext());
      const { container } = mountSolid(
        () =>
          createComponent(CustodianRoute, {
            data: loadRoute(search),
          }),
        { wrapper: provider.wrapper },
      );
      flush();
      const workingPage = container.querySelector<
        HTMLElement & { updateComplete: Promise<boolean> }
      >("openclaw-custodian-page");
      await workingPage?.updateComplete;
      expect(workingPage?.querySelector(".custodian__identity h1")?.textContent).toBe(
        "Chief of Staff",
      );
      expect(workingPage?.querySelector(".custodian__browser-check") !== null).toBe(browserCheck);
      expect(workingPage?.querySelector(".custodian__header p")).toBeNull();
      expect(workingPage?.querySelector(".custodian__history-toggle")).toBeNull();
      expect(workingPage?.textContent).not.toContain("Original assistant");
      expect(workingPage?.textContent).not.toContain("Preview Chief of Staff");
      expect(workingPage?.textContent).not.toContain("Try working version");
      expect(workingPage?.querySelector(".guild-prototype")).toBeNull();
      expect(workingPage?.querySelector("openclaw-custodian-surface")).not.toBeNull();
      expect(workingPage?.querySelector(".custodian__header .btn")?.textContent?.trim()).toBe(
        "Team",
      );
    },
  );
});
