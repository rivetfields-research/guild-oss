/* @vitest-environment jsdom */
import { flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { createSolidApplicationContextProvider } from "../../test-helpers/solid-application-context.tsx";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { ChiefBrowserCheck } from "./chief-browser-check.tsx";
import { createContext } from "./custodian-page.test-harness.ts";

const status = {
  enabled: true,
  profile: "openclaw",
  driver: "openclaw",
  engine: "chromium",
  transport: "cdp",
  attachOnly: false,
  cdpUrl: "http://127.0.0.1:18800",
  running: true,
  cdpReady: true,
  pageReady: true,
};
const tab = {
  targetId: "native-id",
  tabId: "t1",
  title: "Example Domain",
  url: "https://example.com/",
};
type Envelope = { method: string; path: string; query?: Record<string, unknown>; body?: unknown };

function fixture(
  options: {
    methods?: string[];
    status?: unknown;
    snapshot?: () => Promise<unknown>;
    open?: () => Promise<unknown>;
  } = {},
) {
  let opened = false;
  const request = vi.fn(async (method: string, params: Envelope) => {
    expect(method).toBe("browser.request");
    if (params.path === "/") {
      return options.status ?? status;
    }
    if (params.path === "/tabs") {
      return { running: true, tabs: opened ? [tab] : [] };
    }
    if (params.path === "/tabs/open") {
      opened = true;
      return options.open ? options.open() : tab;
    }
    if (params.path === "/snapshot") {
      return options.snapshot
        ? options.snapshot()
        : {
            ok: true,
            targetId: "native-id",
            url: tab.url,
            format: "ai",
            snapshot:
              '- heading "Example Domain"\n- paragraph: This domain is for use in illustrative examples.',
          };
    }
    throw new Error(`Unexpected browser operation: ${params.path}`);
  });
  const harness = createContext(request, options.methods ?? ["browser.request"]);
  const provider = createSolidApplicationContextProvider(harness.context);
  const { container } = mountSolid(() => <ChiefBrowserCheck />, { wrapper: provider.wrapper });
  flush();
  return {
    ...harness,
    container,
    request,
    click: () => {
      container.querySelector<HTMLButtonElement>("button")!.click();
      flush();
    },
  };
}

describe("Chief of Staff browser check", () => {
  it("reads through the host managed browser and shows actual page evidence, without creating another tab on repeat", async () => {
    const page = fixture();
    expect(page.request).not.toHaveBeenCalled();
    page.click();
    await waitForFast(() => expect(page.container.textContent).toContain("Page read verified"));
    expect(page.container.textContent).toContain("Example Domain");
    expect(page.container.querySelector("pre")?.textContent).toContain("illustrative examples");
    for (const [, params] of page.request.mock.calls) {
      expect(params).toMatchObject({ target: "host", query: { profile: "openclaw" } });
      expect(["/", "/tabs", "/tabs/open", "/snapshot"]).toContain(params.path);
    }
    page.click();
    await waitForFast(() =>
      expect(page.container.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false),
    );
    expect(
      page.request.mock.calls.filter(([, params]) => params.path === "/tabs/open"),
    ).toHaveLength(1);
  });

  it("does not call browser APIs when the connected operator lacks the browser method", () => {
    const page = fixture({ methods: [] });
    expect(page.container.textContent).toContain("Browser access is unavailable");
    expect(page.container.querySelector("button")).toBeNull();
    expect(page.request).not.toHaveBeenCalled();
  });

  it("refuses an attached profile before any tab is opened", async () => {
    const page = fixture({ status: { ...status, driver: "existing-session", attachOnly: true } });
    page.click();
    await waitForFast(() =>
      expect(page.container.querySelector('[role="alert"]')?.textContent).toContain(
        "local Guild-managed",
      ),
    );
    expect(page.request.mock.calls.filter(([, params]) => params.method === "POST")).toHaveLength(
      0,
    );
    expect(page.container.textContent).not.toContain("Page read verified");
  });

  it("waits for page evidence and discards it after the Gateway disconnects", async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const page = fixture({ snapshot: () => pending });
    page.click();
    await waitForFast(() =>
      expect(page.request.mock.calls.some(([, params]) => params.path === "/snapshot")).toBe(true),
    );
    expect(page.container.textContent).not.toContain("Page read verified");
    page.setGatewaySnapshot({ phase: "stopped", client: null });
    flush();
    finish({
      ok: true,
      targetId: "native-id",
      url: tab.url,
      format: "ai",
      snapshot: "old page evidence",
    });
    await pending;
    flush();
    expect(page.container.textContent).toContain("Connect to Guild");
    expect(page.container.textContent).not.toContain("old page evidence");
  });

  it("retains the current check and its evidence across unrelated updates on the same connection", async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const page = fixture({ snapshot: () => pending });
    page.click();
    await waitForFast(() =>
      expect(page.request.mock.calls.some(([, params]) => params.path === "/snapshot")).toBe(true),
    );
    page.setGatewaySnapshot({ sessionKey: "another-open-session" });
    flush();
    finish({
      ok: true,
      targetId: "native-id",
      url: tab.url,
      format: "ai",
      snapshot: "Current page evidence",
    });
    await waitForFast(() => expect(page.container.textContent).toContain("Page read verified"));
    page.setGatewaySnapshot({ sessionKey: "main" });
    flush();
    expect(page.container.querySelector("pre")?.textContent).toBe("Current page evidence");
    page.click();
    await waitForFast(() =>
      expect(page.container.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false),
    );
    expect(
      page.request.mock.calls.filter(([, params]) => params.path === "/tabs/open"),
    ).toHaveLength(1);
  });

  it("reconciles a timed-out open before retrying and never treats a blocking dialog as a successful read", async () => {
    const page = fixture({
      open: async () => {
        throw new Error("Browser open timed out");
      },
      snapshot: async () => ({
        ok: true,
        targetId: "native-id",
        url: tab.url,
        format: "ai",
        snapshot: "",
        blockedByDialog: true,
      }),
    });
    page.click();
    await waitForFast(() =>
      expect(page.container.querySelector('[role="alert"]')?.textContent).toContain("timed out"),
    );
    page.click();
    await waitForFast(() =>
      expect(page.container.querySelector('[role="alert"]')?.textContent).toContain(
        "browser dialog",
      ),
    );
    expect(
      page.request.mock.calls.filter(([, params]) => params.path === "/tabs/open"),
    ).toHaveLength(1);
    expect(page.container.textContent).not.toContain("Page read verified");
  });
});
