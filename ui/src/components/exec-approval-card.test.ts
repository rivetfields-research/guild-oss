/* @vitest-environment jsdom */

import { createComponent, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseApprovalRequestedEvent,
  resolveApprovalRequest,
  type ExecApprovalDecision,
  type ExecApprovalRequest,
} from "../app/exec-approval.ts";
import { i18n } from "../i18n/index.ts";
import { projectSessionApprovalReplay } from "../pages/chat/session-approval-projection.ts";
import { mountSolid } from "../test-helpers/mount-solid.ts";
import { flush } from "../test-helpers/solid-settle.ts";
import {
  ExecApprovalCard,
  SidebarApprovalRow,
  type ExecApprovalCardProps,
} from "./exec-approval-card-solid.tsx";

let container: HTMLDivElement;

function approval(overrides: Partial<ExecApprovalRequest> = {}): ExecApprovalRequest {
  return {
    id: "approval-1",
    kind: "plugin",
    request: {
      command: "Codex approval",
      agentId: "main",
      sessionKey: "agent:main:session-1",
    },
    pluginTitle: "Codex approval",
    pluginDescription: "Command: pnpm test",
    pluginId: "codex",
    createdAtMs: 1,
    expiresAtMs: 61_000,
    ...overrides,
  };
}

function renderCard(request: ExecApprovalRequest, variant: "inline" | "modal" = "modal") {
  mountSolid(
    () =>
      createComponent(ExecApprovalCard, {
        props: {
          approval: request,
          busy: false,
          canGrant: true,
          error: null,
          variant,
          onDecision: vi.fn(),
        },
      }),
    { container },
  );
  return container.querySelector<HTMLElement>(".exec-approval-card");
}

describe("exec approval card", () => {
  beforeEach(async () => {
    await i18n.setLocale("en");
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([["error", "danger"]])(
    "maps plugin severity %s to the %s accent",
    (pluginSeverity, expected) => {
      const card = renderCard(approval({ pluginSeverity }));

      expect(card?.classList.contains(`exec-approval-card--severity-${expected}`)).toBe(true);
    },
  );

  it("expires a mounted sidebar approval and disables its decisions", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(0);
    const onDecision = vi.fn();
    const view = mountSolid(
      () =>
        createComponent(SidebarApprovalRow, {
          approval: approval({ expiresAtMs: 2_000 }),
          busy: false,
          canGrant: true,
          error: null,
          onDecision,
        }),
      { container },
    );
    const timer = view.getByRole("timer");
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons).toHaveLength(3);
    expect(timer.getAttribute("aria-label")).toBe("expires in 00:02");
    expect(buttons.every((button) => !button.disabled)).toBe(true);

    await vi.advanceTimersByTimeAsync(2_000);
    flush();

    expect(timer.textContent).toBe("00:00");
    expect(timer.getAttribute("aria-label")).toBe("expired");
    expect(timer.getAttribute("title")).toBe("expired");
    expect(buttons.every((button) => button.disabled)).toBe(true);
    for (const button of buttons) {
      button.click();
    }
    expect(onDecision).not.toHaveBeenCalled();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves command text while highlighting ordered, non-overlapping valid spans", () => {
    const command = "echo hello | cat";
    const card = renderCard(
      approval({
        kind: "exec",
        request: {
          command,
          commandSpans: [
            { startIndex: 13, endIndex: 16 },
            { startIndex: 0, endIndex: 2 },
            { startIndex: 0, endIndex: 4 },
            { startIndex: 3, endIndex: 7 },
            { startIndex: 5, endIndex: 10 },
            { startIndex: -1, endIndex: 1 },
            { startIndex: 11, endIndex: 11 },
            { startIndex: 12, endIndex: 99 },
          ],
        },
      }),
    );

    expect(card?.querySelector(".exec-approval-command")?.textContent).toBe(command);
    expect(Array.from(card?.querySelectorAll("mark") ?? [], (mark) => mark.textContent)).toEqual([
      "echo",
      "hello",
      "cat",
    ]);
  });

  it.each(["modal", "sidebar"] as const)(
    "uses plugin decision action labels and resolves their original decisions in the %s surface",
    async (variant) => {
      const request = parseApprovalRequestedEvent("plugin.approval.requested", {
        id: "mcp-app-search",
        request: {
          title: "Allow parts.search?",
          description:
            "Allow this MCP App to call parts/search once, or while this App stays open?",
          allowedDecisions: ["allow-once", "allow-always", "deny"],
          actions: [
            { kind: "decision", decision: "allow-once", label: "Allow once", command: "" },
            {
              kind: "decision",
              decision: "allow-always",
              label: "Allow while this App is open",
              command: "",
            },
            { kind: "command", decision: "deny", label: "Run a command", command: "status" },
            { kind: "decision", decision: "deny", label: "Deny", command: "" },
          ],
        },
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      });
      if (!request) {
        throw new Error("Plugin approval event was not parsed");
      }
      const client = { request: vi.fn(async () => ({})) };
      const onDecision = vi.fn((id: string, decision: ExecApprovalDecision) => {
        expect(id).toBe(request.id);
        return resolveApprovalRequest(client, request, decision);
      });
      const props = { approval: request, busy: false, canGrant: true, error: null };
      mountSolid(
        () =>
          variant === "sidebar"
            ? createComponent(SidebarApprovalRow, {
                ...props,
                onDecision: (_event, id, decision) => void onDecision(id, decision),
              })
            : createComponent(ExecApprovalCard, { props: { ...props, variant, onDecision } }),
        { container },
      );
      const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
      expect(buttons.map((button) => button.textContent?.trim())).toEqual([
        "Allow once",
        "Allow while this App is open",
        "Deny",
      ]);
      for (const button of buttons) {
        button.click();
      }
      await Promise.all(onDecision.mock.results.map((result) => result.value));
      expect(client.request.mock.calls).toEqual([
        ["plugin.approval.resolve", { id: request.id, decision: "allow-once" }],
        ["plugin.approval.resolve", { id: request.id, decision: "allow-always" }],
        ["plugin.approval.resolve", { id: request.id, decision: "deny" }],
      ]);
    },
  );

  it("renders scoped decision labels on the chat card restored from a session replay", () => {
    const [request] = projectSessionApprovalReplay(
      {
        sessionKey: "agent:main:session-1",
        updatedAtMs: Date.now(),
        truncated: false,
        approvals: [
          {
            id: "plugin:computer-input",
            urlPath: "/approve/plugin%3Acomputer-input",
            status: "pending",
            createdAtMs: Date.now(),
            expiresAtMs: Date.now() + 60_000,
            presentation: {
              kind: "plugin",
              title: "Allow computer input?",
              description: "Control this computer while the panel is open.",
              severity: "warning",
              allowedDecisions: ["allow-always", "deny"],
              decisionLabels: {
                "allow-always": "Allow while this App is open",
                deny: "Cancel",
              },
            },
          },
        ],
      },
      "agent:main:session-1",
    );
    if (!request) {
      throw new Error("Expected replay approval");
    }
    const card = renderCard(request, "inline");
    expect(card?.querySelector(".exec-approval-title")?.textContent).toBe("Allow computer input?");
    const buttons = Array.from(card?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      "Allow while this App is open",
      "Cancel",
    ]);
    expect(buttons.map((button) => button.title)).toEqual([
      "Allow while this App is open",
      "Cancel",
    ]);
  });

  it.each(["modal"] as const)(
    "shows the full plugin request detail as plain text in the %s card",
    (variant) => {
      const detail = `  Command: pnpm test\n${"review context\n".repeat(700)}<script>blocked()</script>`;
      const request = parseApprovalRequestedEvent("plugin.approval.requested", {
        id: "plugin-detail",
        request: {
          title: "Review command",
          description: "Run the test suite",
          detail,
        },
        createdAtMs: 1,
        expiresAtMs: 61_000,
      });
      expect(request).not.toBeNull();
      if (!request) {
        throw new Error("Plugin approval event was not parsed");
      }

      const card = renderCard(request, variant);
      const previews = Array.from(card?.querySelectorAll("pre") ?? []);

      expect(previews.map((preview) => preview.textContent)).toEqual([
        "Run the test suite",
        detail,
      ]);
      expect(previews[1]?.closest("details")).toBeNull();
      expect(card?.querySelector("script")).toBeNull();
    },
  );

  it.each([
    ["inline", "allow-always", "Allow"],
    ["inline", "deny", "Don't allow"],
    ["modal", "allow-always", "Allow"],
    ["modal", "deny", "Don't allow"],
  ] as const)(
    "keeps cloud computer permission simple and submits %s/%s unchanged",
    async (variant, decision, label) => {
      const presentation = {
        kind: "plugin" as const,
        title: "Use the cloud computer in Atlas's session?",
        description:
          "You can click and type until you hand back control or close this panel. Worker actions keep their own approvals.",
        detail: '{"server":"box","tool":"computer_act","arguments":{"box":"synthetic-computer"}}',
        severity: "warning" as const,
        pluginId: "bundle-mcp",
        toolName: "computer_act",
        agentId: "researcher",
        allowedDecisions: ["allow-always", "deny"] as const,
        decisionLabels: { "allow-always": "Allow", deny: "Don't allow" },
      };
      const request =
        variant === "inline"
          ? projectSessionApprovalReplay(
              {
                sessionKey: "agent:researcher:demo",
                updatedAtMs: Date.now(),
                truncated: false,
                approvals: [
                  {
                    id: "plugin:computer-input",
                    urlPath: "/approve/plugin%3Acomputer-input",
                    status: "pending",
                    createdAtMs: Date.now(),
                    expiresAtMs: Date.now() + 60_000,
                    presentation,
                  },
                ],
              },
              "agent:researcher:demo",
            )[0]
          : parseApprovalRequestedEvent("plugin.approval.requested", {
              id: "plugin:computer-input",
              createdAtMs: Date.now(),
              expiresAtMs: Date.now() + 60_000,
              request: {
                ...presentation,
                sessionKey: "agent:researcher:demo",
                actions: [
                  {
                    kind: "decision",
                    decision: "allow-always",
                    label: "Allow",
                    command: "allow-always",
                  },
                  { kind: "decision", decision: "deny", label: "Don't allow", command: "deny" },
                ],
              },
            });
      if (!request) {
        throw new Error("Expected computer approval");
      }
      const client = { request: vi.fn(async () => ({})) };
      const onDecision = vi.fn((id: string, selected: ExecApprovalDecision) => {
        expect(id).toBe("plugin:computer-input");
        return resolveApprovalRequest(client, request, selected);
      });
      mountSolid(
        () =>
          createComponent(ExecApprovalCard, {
            props: {
              approval: request,
              variant,
              busy: false,
              canGrant: true,
              error: null,
              onDecision,
            },
          }),
        { container },
      );
      const card = container.querySelector(".exec-approval-card");
      expect(card?.querySelector(".exec-approval-title")?.textContent).toBe(presentation.title);
      expect(card?.querySelector(".exec-approval-description")?.textContent).toBe(
        presentation.description,
      );
      expect(card?.querySelector(".exec-approval-header [data-approval-chip]")).toBeNull();
      const details = card?.querySelector<HTMLDetailsElement>("details");
      expect(details?.open).toBe(false);
      expect(details?.querySelector("pre")?.textContent).toBe(presentation.detail);
      const buttons = Array.from(card?.querySelectorAll<HTMLButtonElement>("button") ?? []);
      expect(buttons.map((button) => button.textContent?.trim())).toEqual(["Allow", "Don't allow"]);
      expect(buttons[0]?.classList.contains("primary")).toBe(true);
      buttons.find((button) => button.textContent?.trim() === label)?.click();
      await Promise.all(onDecision.mock.results.map((result) => result.value));
      expect(client.request).toHaveBeenCalledExactlyOnceWith("plugin.approval.resolve", {
        id: "plugin:computer-input",
        decision,
      });
    },
  );

  it("labels an approval projected from a child session", () => {
    const card = renderCard(approval({ sourceSessionKey: "agent:main:cloud-child" }), "inline");

    expect(card?.textContent).toContain("Approval requested by session cloud-child");
  });

  it("preserves computer permission Details across updates to the same approval", () => {
    const request = approval({
      pluginId: "bundle-mcp",
      pluginToolName: "computer_act",
      pluginDetail: '{"server":"box","arguments":{"box":"synthetic-computer"}}',
      request: { command: "Use the cloud computer?", allowedDecisions: ["allow-always", "deny"] },
    });
    const initial: ExecApprovalCardProps = {
      approval: request,
      variant: "inline",
      busy: false,
      canGrant: true,
      error: null,
      onDecision: vi.fn(),
    };
    const [props, setProps] = createSignal(initial);
    mountSolid(
      () =>
        createComponent(ExecApprovalCard, {
          get props() {
            return props();
          },
        }),
      { container },
    );
    container.querySelector<HTMLElement>("summary")!.click();
    flush();
    expect(container.querySelector<HTMLDetailsElement>("details")?.open).toBe(true);
    setProps({ ...initial, approval: { ...request } });
    flush();
    expect(container.querySelector<HTMLDetailsElement>("details")?.open).toBe(true);
    setProps({ ...initial, approval: { ...request, id: "another-approval" } });
    flush();
    expect(container.querySelector<HTMLDetailsElement>("details")?.open).toBe(false);
  });

  it("keeps host and cwd visible while collapsing lower-value exec metadata", () => {
    const card = renderCard(
      approval({
        kind: "exec",
        request: {
          command: "pnpm test",
          host: "gateway",
          cwd: "/workspace",
          resolvedPath: "/usr/bin/pnpm",
          security: "allowlist",
          ask: "on-request",
          agentId: "main",
          sessionKey: "agent:main:session-1",
        },
      }),
      "inline",
    );
    const details = card?.querySelector<HTMLDetailsElement>(".exec-approval-details");

    expect(card?.querySelector(".exec-approval-meta")?.textContent).toContain("gateway");
    expect(card?.querySelector(".exec-approval-meta")?.textContent).toContain("/workspace");
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain("Resolved");
    expect(details?.textContent).toContain("Security");
    expect(details?.textContent).toContain("Ask");
    expect(card?.querySelector('[data-approval-chip="agent"]')).toBeNull();
    expect(card?.textContent).not.toContain("agent:main:session-1");
  });
});
