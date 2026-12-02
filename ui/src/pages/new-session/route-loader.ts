import type { RouteLoadCause } from "@openclaw/uirouter";
import type { ApplicationContext } from "../../app/context.ts";
import { guildPresentation } from "../../app/guild-presentation.ts";
import { listRunnableAgents } from "../../lib/agents/display.ts";
import { resolveAgentId, resolveCreateTarget } from "./catalog-target.ts";
import { takeInstantThreadRestore } from "./instant-thread-restore.ts";
import type { NewSessionRouteData } from "./location.ts";
import { newSessionModelLocationFromSearch } from "./model-location.ts";

export async function load(
  context: ApplicationContext,
  search: string,
  cause?: RouteLoadCause,
): Promise<NewSessionRouteData> {
  const route = await loadRoute(context, search, cause);
  // Guild builds never open the native CLI start screen unless a host can start the CLI:
  // a stale link or saved draft falls back to an ordinary new chat.
  if (
    guildPresentation.hideNativeCliAgents() &&
    route.catalogId &&
    !(route.startTerminal && route.terminalHosts?.length)
  ) {
    return { ...route, catalogId: "", catalogLabel: "", startTerminal: false };
  }
  return route;
}

async function loadRoute(
  context: ApplicationContext,
  search: string,
  cause?: RouteLoadCause,
): Promise<NewSessionRouteData> {
  const restored = cause && cause !== "preload" && takeInstantThreadRestore(context, search);
  if (restored) {
    return restored;
  }
  const requestedLocation = newSessionModelLocationFromSearch(search);
  let groupCwd = "";
  let groupWorktree = false;
  let groupStatus: NewSessionRouteData["groupStatus"];
  if (requestedLocation.group) {
    const settings = await context.sessions.groupsLoad();
    const group = settings?.find((candidate) => candidate.name === requestedLocation.group);
    groupStatus = settings === null ? "unavailable" : group ? "resolved" : "missing";
    groupCwd = group?.cwd ?? "";
    groupWorktree = group?.worktree === true;
  }
  const route: NewSessionRouteData = {
    ...requestedLocation,
    requestedAgentId: requestedLocation.agentId,
    groupStatus,
    groupCwd,
    groupWorktree,
    catalogLabel: "",
    startTerminal: false,
  };
  if (!requestedLocation.catalogId) {
    return route;
  }
  const unresolved = (agentId = ""): NewSessionRouteData => ({ ...route, agentId });
  const initialGateway = context.gateway.snapshot;
  const initialAgentsState = context.agents.state;
  if (
    initialGateway.phase !== "connected" ||
    !initialGateway.client ||
    !initialAgentsState.connected ||
    initialAgentsState.client !== initialGateway.client
  ) {
    return unresolved();
  }
  // Current discovery must confirm catalog targets; unavailable rosters can retry.
  const loadedAgentsList = initialAgentsState.agentsList ?? (await context.agents.ensureList());
  const gateway = context.gateway.snapshot;
  const agentsState = context.agents.state;
  if (
    gateway.phase !== "connected" ||
    !gateway.client ||
    gateway.client !== initialGateway.client ||
    !agentsState.connected ||
    agentsState.client !== gateway.client ||
    !loadedAgentsList ||
    agentsState.agentsList !== loadedAgentsList
  ) {
    return unresolved();
  }
  const availableAgents = listRunnableAgents(loadedAgentsList.agents);
  const archivedTarget = loadedAgentsList.agents.find(
    (agent) => agent.id === requestedLocation.agentId && agent.archivedAt !== undefined,
  );
  if (archivedTarget) {
    return unresolved(archivedTarget.id);
  }
  const fallbackAgentId = availableAgents.some((agent) => agent.id === loadedAgentsList.defaultId)
    ? loadedAgentsList.defaultId
    : availableAgents[0]?.id;
  const agentId = fallbackAgentId
    ? resolveAgentId(requestedLocation, availableAgents, fallbackAgentId)
    : "";
  const plain = unresolved(agentId);
  if (!agentId) {
    return plain;
  }
  const target = await resolveCreateTarget(gateway.client, requestedLocation.catalogId, agentId);
  return target ? { ...plain, ...target } : plain;
}
