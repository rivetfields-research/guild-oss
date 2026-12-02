import { createMemo, createRenderEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import { gatewayPresentationScope } from "../app/gateway-presentation-scope.ts";
import { registerMcpAppEnglish } from "../i18n/locales/en-mcp-app.ts";
import { projectGateway } from "../lib/reactive/application.ts";
import { useApplication } from "../lib/reactive/context.ts";
import { t } from "../lib/reactive/i18n.ts";
import { BoxComputerController } from "./box-computer-controller.ts";
import "../styles/box-computer.css";

registerMcpAppEnglish();

export function BoxComputer(props: {
  sessionKey: string;
  agentId?: string;
  initialViewId: string;
  serverName: string;
  onRetry: () => void;
}) {
  const context = useApplication();
  const gateway = projectGateway(context.gateway);
  const [viewport, setViewport] = createSignal<HTMLElement>();
  const [revision, setRevision] = createSignal(0, { ownedWrite: true });
  let controller: BoxComputerController | undefined;
  let pointer: { x: number; y: number; id: number; button: number } | undefined;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  const state = () => {
    revision();
    return controller;
  };
  const controlling = () => state()?.mode === "controlling";
  const identity = createMemo(() => {
    gateway.read();
    return JSON.stringify([
      gatewayPresentationScope(context.gateway).key,
      context.gateway.snapshot.phase,
      props.sessionKey,
      props.agentId,
      props.initialViewId,
      props.serverName,
    ]);
  });
  createRenderEffect(
    () => ({
      identity: identity(),
      viewport: viewport(),
    }),
    (presentation) =>
      untrack(() => {
        clearTimeout(wheelTimer);
        pointer = undefined;
        const binding = {
          client: context.gateway.snapshot.client,
          scope: gatewayPresentationScope(context.gateway).key,
          sessionKey: props.sessionKey,
          agentId: props.agentId,
          viewId: props.initialViewId,
          serverName: props.serverName,
          viewport: presentation.viewport,
        };
        if (
          !binding.client ||
          !binding.viewport ||
          context.gateway.snapshot.phase !== "connected"
        ) {
          controller = undefined;
          setRevision((value) => value + 1);
          return undefined;
        }
        const active = (controller = new BoxComputerController({
          client: binding.client,
          serverName: binding.serverName,
          target: {
            sessionKey: binding.sessionKey,
            agentId: binding.agentId,
            viewId: binding.viewId,
          },
          current: () =>
            context.gateway.snapshot.client === binding.client &&
            gatewayPresentationScope(context.gateway).key === binding.scope &&
            context.gateway.snapshot.phase === "connected" &&
            props.sessionKey === binding.sessionKey &&
            props.agentId === binding.agentId &&
            props.initialViewId === binding.viewId &&
            props.serverName === binding.serverName,
          changed: () => setRevision((value) => value + 1),
        }));
        setRevision((value) => value + 1);
        void active.open(binding.viewport);
        return () => active.close();
      }),
  );
  onCleanup(() => {
    clearTimeout(wheelTimer);
    controller?.close();
  });

  function point(event: PointerEvent) {
    const canvas = viewport()?.querySelector("canvas");
    if (!canvas || !canvas.width || !canvas.height) {
      return undefined;
    }
    const rect = canvas.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      return undefined;
    }
    return {
      x: Math.round((event.clientX - rect.left) * (canvas.width / rect.width)),
      y: Math.round((event.clientY - rect.top) * (canvas.height / rect.height)),
    };
  }
  function key(event: KeyboardEvent) {
    if (!controlling() || event.isComposing) {
      return;
    }
    // Let the paste event carry clipboard text rather than sending Ctrl+V to a different clipboard.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) {
      return;
    }
    const keys: Record<string, string> = {
      Enter: "return",
      ArrowLeft: "left",
      ArrowRight: "right",
      ArrowUp: "up",
      ArrowDown: "down",
    };
    const name = keys[event.key] ?? event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey || event.altKey) {
      controller?.act({
        action: "hotkey",
        keys: [
          ...(event.ctrlKey || event.metaKey ? ["ctrl"] : []),
          ...(event.altKey ? ["alt"] : []),
          ...(event.shiftKey ? ["shift"] : []),
          name,
        ],
      });
    } else if (event.key.length === 1) {
      controller?.type(event.key);
    } else {
      controller?.act({ action: "key", key: name });
    }
  }
  return (
    <section class="guild-computer" aria-label={t("mcpApp.computer.title")}>
      <div class="guild-computer__toolbar">
        <span role="status">
          {t(
            state()?.mode === "controlling"
              ? "mcpApp.computer.controlling"
              : state()?.mode === "pausing"
                ? "mcpApp.computer.paused"
                : state()?.mode === "authorizing"
                  ? "mcpApp.computer.authorizing"
                  : state()?.mode === "watching"
                    ? "mcpApp.computer.watching"
                    : "mcpApp.computer.connecting",
          )}
        </span>
        <button
          type="button"
          class="btn btn--sm"
          disabled={!state() || !["watching", "controlling"].includes(state()!.mode)}
          onClick={() => void (controlling() ? controller?.handBack() : controller?.takeOver())}
        >
          {t(
            controlling() || state()?.mode === "returning"
              ? "mcpApp.computer.handBack"
              : "mcpApp.computer.takeOver",
          )}
        </button>
      </div>
      <Show when={state()?.error}>
        {(error) => (
          <div role="alert" class="guild-computer__error">
            <span>{error()}</span>
            <button type="button" class="btn btn--sm" onClick={() => props.onRetry()}>
              {t("mcpApp.computer.retry")}
            </button>
          </div>
        )}
      </Show>
      <div
        class={["guild-computer__screen", { "guild-computer__screen--control": controlling() }]}
        data-chat-autotype-exempt
        tabindex={0}
        aria-label={t("mcpApp.computer.title")}
        onKeyDown={key}
        onPaste={(event) => {
          if (controlling()) {
            event.preventDefault();
            controller?.type(event.clipboardData?.getData("text/plain") ?? "");
          }
        }}
        onContextMenu={(event) => {
          if (controlling()) {
            event.preventDefault();
          }
        }}
        onPointerDown={(event) => {
          if (!controlling()) {
            return;
          }
          const p = point(event);
          if (!p) {
            return;
          }
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer = { ...p, id: event.pointerId, button: event.button };
        }}
        onPointerUp={(event) => {
          const start = pointer;
          pointer = undefined;
          if (!controlling() || !start || start.id !== event.pointerId) {
            return;
          }
          const end = point(event);
          if (!end) {
            return;
          }
          event.preventDefault();
          controller?.act(
            Math.hypot(start.x - end.x, start.y - end.y) > 5
              ? { action: "drag", x: start.x, y: start.y, to_x: end.x, to_y: end.y }
              : { action: start.button === 2 ? "right_click" : "click", x: end.x, y: end.y },
          );
        }}
        onPointerCancel={() => {
          pointer = undefined;
        }}
        onWheel={(event) => {
          if (!controlling()) {
            return;
          }
          event.preventDefault();
          clearTimeout(wheelTimer);
          const direction = event.deltaY > 0 ? "down" : "up";
          wheelTimer = setTimeout(
            () => controller?.act({ action: "scroll", direction, amount: 3 }),
            120,
          );
        }}
      >
        <div class="guild-computer__viewport" ref={(element) => setViewport(element)} />
        <Show when={controlling()}>
          <div class="guild-computer__input" />
        </Show>
      </div>
    </section>
  );
}
