import { isGatewayMethodAdvertised } from "../gateway-methods.ts";

const AGENT_PANEL_IDS = [
  "overview",
  "files",
  "tools",
  "skills",
  "channels",
  "cron",
  "memory",
] as const;

export type AgentsPanel = (typeof AGENT_PANEL_IDS)[number];

export const DEFAULT_AGENT_PANEL: AgentsPanel = "overview";

export function isAgentsPanel(value: string): value is AgentsPanel {
  return AGENT_PANEL_IDS.some((panel) => panel === value);
}

// A narrowed runtime (the hosted app) leaves these panels' methods out of its hello; an unknown
// list keeps every panel, so local and device workspaces are unchanged.
const AGENT_PANEL_METHODS: Partial<Record<AgentsPanel, string>> = {
  channels: "channels.status",
  cron: "cron.add",
  memory: "doctor.memory.status",
};

/** Agent settings panels the connected runtime says it can't serve. */
export function unavailableAgentPanels(
  host: Parameters<typeof isGatewayMethodAdvertised>[0],
): AgentsPanel[] {
  return AGENT_PANEL_IDS.filter((panel) => {
    const method = AGENT_PANEL_METHODS[panel];
    return method !== undefined && isGatewayMethodAdvertised(host, method) === false;
  });
}
