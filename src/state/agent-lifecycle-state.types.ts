export type AgentLifecycleState = {
  agentId: string;
  archivedAt?: number;
};

export type AgentLifecycleTransition = {
  state: AgentLifecycleState;
  changed: boolean;
  cronStoreKeys: string[];
};
