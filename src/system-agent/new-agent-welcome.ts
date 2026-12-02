import type { SystemAgentChatEngine } from "./chat-engine.js";

export async function buildNewAgentWelcome(params: {
  engine: Pick<SystemAgentChatEngine, "noteAssistantMessage">;
}): Promise<string> {
  const welcome =
    "What should this worker handle? I’ll ask only for missing details and propose one worker for your approval.";
  params.engine.noteAssistantMessage(welcome);
  return welcome;
}
