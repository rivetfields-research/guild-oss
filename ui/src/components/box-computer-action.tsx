import { createMemo, createRenderEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import { gatewayPresentationScope } from "../app/gateway-presentation-scope.ts";
import { registerMcpAppEnglish } from "../i18n/locales/en-mcp-app.ts";
import { projectGateway } from "../lib/reactive/application.ts";
import { useOptionalApplication } from "../lib/reactive/context.ts";
import type { ApplicationContext } from "../app/context-types.ts";
import { t } from "../lib/reactive/i18n.ts";
import { useMcpAppCatalog } from "../lib/reactive/mcp-app-catalog.ts";
import { parseAgentSessionKey } from "../lib/sessions/session-key.ts";
import { requestMcpAppOpen } from "./mcp-app-launch.ts";
import { Icon } from "./solid/icon.tsx";

registerMcpAppEnglish();

type BoxComputerActionProps = {
  sessionKey: string;
  serverName?: string;
  transcriptViewId?: string;
};

/** The Box computer button; it needs the app's Gateway, so it stays out of standalone renders. */
export function BoxComputerAction(props: BoxComputerActionProps) {
  const context = useOptionalApplication();
  return context ? <ConnectedBoxComputerAction {...props} context={context} /> : null;
}

function ConnectedBoxComputerAction(
  props: BoxComputerActionProps & { context: ApplicationContext },
) {
  const context = props.context;
  let live = true;
  onCleanup(() => {
    live = false;
  });
  const target = () => ({
    sessionKey: props.sessionKey,
    agentId: parseAgentSessionKey(props.sessionKey)?.agentId,
  });
  const gateway = projectGateway(context.gateway);
  const [error, setError] = createSignal<string | undefined>(undefined, { ownedWrite: true });
  const identity = createMemo(() => {
    gateway.read();
    return JSON.stringify([
      gatewayPresentationScope(context.gateway).key,
      context.gateway.snapshot.phase,
      props.sessionKey,
      props.serverName,
      props.transcriptViewId,
    ]);
  });
  const retirement = createMemo(() => {
    const key = identity();
    return untrack(() => {
      const client = context.gateway.snapshot.client;
      const viewId = props.transcriptViewId;
      const scope = gatewayPresentationScope(context.gateway).key;
      const serverName = props.serverName;
      const initialRequest = { ...target(), viewId };
      const current = () =>
        untrack(
          () =>
            live &&
            identity() === key &&
            gatewayPresentationScope(context.gateway).key === scope &&
            context.gateway.snapshot.client === client &&
            context.gateway.snapshot.phase === "connected" &&
            props.sessionKey === initialRequest.sessionKey &&
            props.transcriptViewId === viewId &&
            props.serverName === serverName,
        );
      let pending: Promise<unknown> | undefined;
      return {
        current,
        release: () => {
          if (!current() || !client || context.gateway.snapshot.phase !== "connected") {
            return Promise.reject(new Error("Computer connection is no longer active"));
          }
          // A transcript preview is presentation, not a persistent native App borrower.
          // Opening the Computer panel obtains its own current scoped view grant.
          return (pending ??= viewId
            ? client.request("mcp.app.release", initialRequest).catch((cause: unknown) => {
                pending = undefined;
                throw cause;
              })
            : Promise.resolve());
        },
      };
    });
  });
  createRenderEffect(retirement, (lease) =>
    untrack(() => {
      setError(undefined);
      if (
        props.sessionKey &&
        props.transcriptViewId &&
        context.gateway.snapshot.phase === "connected"
      ) {
        void lease.release().catch((cause: unknown) => {
          if (lease.current()) {
            setError(String(cause));
          }
        });
      }
    }),
  );
  const catalog = useMcpAppCatalog(context, target);
  const computer = createMemo(() =>
    catalog()
      .servers.flatMap((server) => server.entrypoints.map((entry) => ({ server, entry })))
      .find(
        ({ server, entry }) =>
          (!props.serverName || server.serverName === props.serverName) &&
          entry.resourceUri === "ui://box/live" &&
          entry.toolName === "box_view",
      ),
  );
  return (
    <>
      <Show when={props.sessionKey && computer()}>
        {(item) => (
          <button
            class="btn btn--sm guild-computer-action"
            type="button"
            onClick={async (event) => {
              const selected = item();
              const element = event.currentTarget;
              const lease = retirement();
              const owner = context.gateway.snapshot.client;
              const requestTarget = target();
              if (!selected) {
                return;
              }
              try {
                if (props.transcriptViewId) {
                  await lease.release();
                }
                if (!lease.current()) {
                  return;
                }
                setError(undefined);
                requestMcpAppOpen(element, {
                  owner,
                  ...requestTarget,
                  serverName: selected.server.serverName,
                  entrypoint: { ...selected.entry, title: t("mcpApp.computer.title") },
                });
              } catch (cause) {
                if (lease.current()) {
                  setError(String(cause));
                }
              }
            }}
          >
            <Icon name="monitor" />
            {t("mcpApp.computer.view")}
          </button>
        )}
      </Show>
      <Show when={error()}>{(message) => <span role="alert">{message()}</span>}</Show>
    </>
  );
}
