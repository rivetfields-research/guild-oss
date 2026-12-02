/* @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import type { ApplicationContext } from "../app/context.ts";
import { LitContent } from "../lit/solid-content.tsx";
import { renderToolPreview } from "../pages/chat/components/widget-card.ts";
import { mountSolid } from "../test-helpers/mount-solid.ts";
import { createSolidApplicationContextProvider } from "../test-helpers/solid-application-context.tsx";
import { flush, waitForSolid } from "../test-helpers/solid-settle.ts";
import { MCP_APP_OPEN_EVENT } from "./mcp-app-launch.ts";

vi.mock("../lib/reactive/mcp-app-catalog.ts", () => ({
  useMcpAppCatalog: () => () => ({
    servers: ["other-box", "worker-box"].map((serverName) => ({
      serverName,
      entrypoints: [
        {
          toolName: "box_view",
          resourceUri: "ui://box/live",
          title: "Computer",
          entrypoint: { type: "thread" },
        },
      ],
    })),
  }),
}));

function fixture(request: ReturnType<typeof vi.fn>) {
  const client = { request };
  const context = {
    gateway: {
      snapshot: { client, phase: "connected" },
      connectionRevision: 1,
      subscribe: () => () => {},
    },
  } as unknown as ApplicationContext;
  const preview = {
    kind: "canvas",
    surface: "assistant_message",
    render: "url",
    mcpApp: {
      viewId: "worker-view",
      serverName: "worker-box",
      toolName: "box_view",
      uiResourceUri: "ui://box/live",
    },
  } as const;
  const view = mountSolid(
    () => (
      <LitContent
        value={renderToolPreview(preview, "chat_message", { sessionKey: "agent:worker:chat" })}
      />
    ),
    { wrapper: createSolidApplicationContextProvider(context).wrapper },
  );
  return { ...view, context, client };
}

describe("transcript Box computer action", () => {
  it("releases the worker view and opens the canonical computer with its exact server and session", async () => {
    let release!: () => void;
    const request = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { container, client } = fixture(request);
    flush();
    expect(container.querySelector("mcp-app-view, iframe")).toBeNull();
    expect(request).toHaveBeenCalledExactlyOnceWith("mcp.app.release", {
      sessionKey: "agent:worker:chat",
      agentId: "worker",
      viewId: "worker-view",
    });
    const opened = vi.fn((event: Event) => event.preventDefault());
    container.addEventListener(MCP_APP_OPEN_EVENT, opened);
    container.querySelector<HTMLButtonElement>(".guild-computer-action")!.click();
    expect(opened).not.toHaveBeenCalled();
    release();
    await waitForSolid(() => expect(opened).toHaveBeenCalledOnce());
    expect((opened.mock.calls[0]![0] as CustomEvent).detail).toMatchObject({
      owner: client,
      sessionKey: "agent:worker:chat",
      agentId: "worker",
      serverName: "worker-box",
      entrypoint: {
        toolName: "box_view",
        resourceUri: "ui://box/live",
        entrypoint: { type: "thread" },
      },
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it("does not open after the connection retires while releasing", async () => {
    let release!: () => void;
    const request = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { container, context } = fixture(request);
    flush();
    const opened = vi.fn();
    container.addEventListener(MCP_APP_OPEN_EVENT, opened);
    container.querySelector<HTMLButtonElement>(".guild-computer-action")!.click();
    Object.assign(context.gateway, { connectionRevision: 2 });
    release();
    await Promise.resolve();
    flush();
    expect(opened).not.toHaveBeenCalled();
  });
  it("keeps release failures visible and never opens the computer", async () => {
    const request = vi.fn(async () => {
      throw new Error("Release denied");
    });
    const { container } = fixture(request);
    await waitForSolid(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Release denied"),
    );
    const opened = vi.fn();
    container.addEventListener(MCP_APP_OPEN_EVENT, opened);
    container.querySelector<HTMLButtonElement>(".guild-computer-action")!.click();
    await waitForSolid(() => expect(request).toHaveBeenCalledTimes(2));
    expect(opened).not.toHaveBeenCalled();
  });

  it("does not publish a pending open after the transcript action unmounts", async () => {
    let release!: () => void;
    const request = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { container, unmount } = fixture(request);
    flush();
    const opened = vi.fn();
    container.addEventListener(MCP_APP_OPEN_EVENT, opened);
    container.querySelector<HTMLButtonElement>(".guild-computer-action")!.click();
    unmount();
    release();
    await Promise.resolve();
    flush();
    expect(opened).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledExactlyOnceWith("mcp.app.release", {
      sessionKey: "agent:worker:chat",
      agentId: "worker",
      viewId: "worker-view",
    });
  });
});
