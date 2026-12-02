import type { RouteId } from "../app-route-paths.ts";
import { canCallGatewayMethod, isGatewayMethodAdvertised } from "../lib/gateway-methods.ts";
import type { ApplicationContext } from "./context.ts";
import { hasNativeBrowserBridge } from "./native-browser-host.ts";
import { hasOperatorAdminAccess } from "./operator-access.ts";

type GatewaySnapshot = Pick<ApplicationContext["gateway"]["snapshot"], "phase" | "hello">;

function isPanelAvailable(snapshot: GatewaySnapshot, method: string): boolean {
  return (
    snapshot.phase === "connected" &&
    hasOperatorAdminAccess(snapshot.hello?.auth ?? null) &&
    isGatewayMethodAdvertised(snapshot, method) === true
  );
}

export function isBrowserPanelAvailable(snapshot: GatewaySnapshot): boolean {
  return isPanelAvailable(snapshot, "browser.request");
}

/** The session owner checks target membership, tool policy, and sandbox requirements. */
export function isBrowserDashboardAvailable(
  snapshot: Pick<ApplicationContext["gateway"]["snapshot"], "client" | "phase" | "hello">,
): boolean {
  return (
    isBrowserPanelAvailable(snapshot) ||
    canCallGatewayMethod(snapshot, "browser.dashboard.request", "operator.sessions.write")
  );
}

export function isBrowserPanelSurfaceAvailable(snapshot: GatewaySnapshot): boolean {
  return hasNativeBrowserBridge() || isBrowserPanelAvailable(snapshot);
}

export function isDesktopPanelAvailable(snapshot: GatewaySnapshot): boolean {
  return isPanelAvailable(snapshot, "desktop.observe");
}

const homePanelAccess = new WeakMap<
  ApplicationContext["gateway"],
  { gatewayUrl: string; allowed: boolean }
>();

/** Presentation access survives reconnect; the chat send/outbox owner still authorizes delivery. */
export function isHomePanelAvailable(gateway: ApplicationContext["gateway"] | undefined): boolean {
  if (!gateway) {
    return false;
  }
  const snapshot = gateway.snapshot;
  const gatewayUrl = gateway.connection.gatewayUrl;
  if (snapshot.phase === "connected") {
    const allowed =
      canCallGatewayMethod(snapshot, "chat.history", "operator.read") &&
      canCallGatewayMethod(snapshot, "chat.send", "operator.write");
    homePanelAccess.set(gateway, { gatewayUrl, allowed });
    return allowed;
  }
  const previous = homePanelAccess.get(gateway);
  if (previous?.gatewayUrl !== gatewayUrl || snapshot.phase === "reload-required") {
    homePanelAccess.delete(gateway);
    return false;
  }
  return previous.allowed;
}

// Pages that need a runtime feature a narrowed runtime (the hosted app) leaves out of its hello,
// keyed by the method each page first loads (or, for config editors, writes with).
// Hosted schedules are the metered `schedule_task` tools; the engine scheduler is off there.
// Guild Cloud memory is the agent's own search tool; the engine's memory admin isn't served.
// The rest are engine administration that Guild Cloud runs for the user.
const ROUTE_METHODS: Partial<Record<RouteId, string>> = {
  cron: "cron.add",
  memory: "doctor.memory.status",
  connection: "system.info",
  channels: "channels.status",
  devices: "node.list",
  approvals: "approval.history",
  logs: "logs.tail",
  advanced: "config.set",
  communications: "config.set",
  security: "config.set",
  secrets: "secrets.store.list",
  "cloud-workers": "environments.list",
  updates: "update.status",
  search: "webSearch.status",
  "plugin-settings": "plugins.list",
};
const NO_ROUTES: readonly RouteId[] = [];

/** Pages the runtime's method list leaves out; an unknown list hides none. */
export function unservedRouteIds(
  snapshot: Pick<ApplicationContext["gateway"]["snapshot"], "hello">,
): readonly RouteId[] {
  const hidden = (Object.keys(ROUTE_METHODS) as RouteId[]).filter(
    (routeId) => isGatewayMethodAdvertised(snapshot, ROUTE_METHODS[routeId]!) === false,
  );
  return hidden.length === 0 ? NO_ROUTES : hidden;
}
const servedRouteCache = new WeakMap<readonly RouteId[], Map<string, readonly RouteId[]>>();

/** Drops pages whose method the runtime's list leaves out; an unknown list keeps every page. */
export function servedRouteIds(
  snapshot: Pick<ApplicationContext["gateway"]["snapshot"], "hello">,
  routeIds: readonly RouteId[],
): readonly RouteId[] {
  const unserved = unservedRouteIds(snapshot);
  const hidden = routeIds.filter((routeId) => unserved.includes(routeId));
  if (hidden.length === 0) {
    return routeIds;
  }
  // Keep one array per hidden set so the sidebar sees a stable property value.
  const key = hidden.join(",");
  const cached = servedRouteCache.get(routeIds) ?? new Map<string, readonly RouteId[]>();
  servedRouteCache.set(routeIds, cached);
  const served = cached.get(key) ?? routeIds.filter((routeId) => !hidden.includes(routeId));
  cached.set(key, served);
  return served;
}
