import { createMemo } from "solid-js";
import { pathForRoute } from "../../app-route-paths.ts";
import { rosterActivityStore } from "../../lib/agents/roster-activity-store.ts";
import { canCallGatewayMethod } from "../../lib/gateway-methods.ts";
import { projectGateway } from "../../lib/reactive/application.ts";
import { useApplication } from "../../lib/reactive/context.ts";
import { projectAgents, projectRosterActivity } from "../../lib/reactive/domain-capabilities.ts";
import { createParkedProjection } from "../../lib/reactive/parked-projection.ts";
import { sessionNavigationTarget } from "../../lib/sessions/route-navigation.ts";
import { AgentsHomeView } from "./view.tsx";

export function AgentsHomePage(props: { active?: boolean }) {
  const context = useApplication();
  const store = rosterActivityStore(context);
  const roster = projectRosterActivity(store);
  const gateway = projectGateway(context.gateway);
  const agents = projectAgents(context.agents);
  const snapshot = createParkedProjection(
    () => {
      const currentGateway = gateway.read().snapshot;
      return {
        roster: roster.read(),
        defaultId: agents.read().agentsList?.defaultId,
        lifecyclePendingId: agents.read().lifecyclePendingId,
        lifecycleError: agents.read().lifecycleError,
        lifecycleNotice: agents.read().lifecycleNotice,
        canArchive: canCallGatewayMethod(currentGateway, "agents.archive", "operator.admin"),
        canRestore: canCallGatewayMethod(currentGateway, "agents.restore", "operator.admin"),
        connected: currentGateway.phase === "connected",
        canCreate: canCallGatewayMethod(currentGateway, "openclaw.chat", "operator.admin"),
      };
    },
    () => props.active ?? true,
  );
  const cards = createMemo(() => {
    const defaultId = snapshot().defaultId;
    return snapshot()
      .roster.cards.map((card) => {
        const sessionKey = card.archivedAt !== undefined ? card.historyKey : card.mainKey;
        return Object.assign({}, card, {
          browseHistory: !sessionKey,
          target: !sessionKey
            ? {
                href: `${pathForRoute("sessions", context.basePath)}?status=all`,
                options: { search: "?status=all" },
              }
            : sessionNavigationTarget({
                context,
                face: "chat",
                sessionKey,
                agentId: card.id,
              }),
        });
      })
      .toSorted(
        (a, b) =>
          Number(b.activeNow) - Number(a.activeNow) ||
          b.lastActiveAt - a.lastActiveAt ||
          Number(b.id === defaultId) - Number(a.id === defaultId) ||
          a.id.localeCompare(b.id),
      );
  });
  return (
    <openclaw-agents-home-page>
      <AgentsHomeView
        cards={cards()}
        context={context}
        connected={snapshot().connected}
        loading={snapshot().roster.loading}
        error={snapshot().roster.error ?? snapshot().roster.subscriptionError}
        onRetry={() => void store.refresh()}
        canCreate={snapshot().canCreate}
        lifecycle={{
          defaultId: snapshot().defaultId,
          canArchive: snapshot().canArchive,
          canRestore: snapshot().canRestore,
          pendingId: snapshot().lifecyclePendingId,
          error: snapshot().lifecycleError,
          notice: snapshot().lifecycleNotice,
          onChange: (agentId, archived) => {
            if (
              canCallGatewayMethod(
                context.gateway.snapshot,
                archived ? "agents.archive" : "agents.restore",
                "operator.admin",
              )
            ) {
              void context.agents.setArchived(agentId, archived);
            }
          },
        }}
      />
    </openclaw-agents-home-page>
  );
}

declare module "@solidjs/web" {
  namespace JSX {
    interface IntrinsicElements {
      "openclaw-agents-home-page": HTMLAttributes<HTMLElement>;
    }
  }
}
