import type { ApplicationContext } from "../../app/context.ts";
import { hasOperatorWriteAccess } from "../../app/operator-access.ts";
import type { ChatPaneComposerHandoff } from "./chat-pane-attachment-handoff.ts";
import type { ChatPageHost } from "./chat-state-host.ts";
import {
  insertComposerDictation,
  type ComposerDictationSelection,
} from "./composer-dictation-text.ts";
import {
  captureChatComposerOwner,
  isChatComposerOwnerCurrent,
} from "./composer-persistence-state.ts";
import type { ChatComposerPersistence } from "./composer-persistence.ts";

/** Bind finalization to the starting account and the existing draft custody owner. */
export function captureChatPaneDictationDraft(
  context: ApplicationContext,
  state: ChatPageHost,
  persistence: ChatComposerPersistence,
  custody: ReturnType<ChatPaneComposerHandoff["captureOwner"]>,
  selection: ComposerDictationSelection,
) {
  const owner = captureChatComposerOwner(state);
  const client = state.client;
  const canCommit = () =>
    context.gateway.snapshot.phase === "connected" &&
    context.gateway.snapshot.client === client &&
    hasOperatorWriteAccess(context.gateway.snapshot.hello?.auth ?? null) &&
    isChatComposerOwnerCurrent(
      {
        client: context.gateway.snapshot.client,
        connected: true,
        settings: { gatewayUrl: context.gateway.connection.gatewayUrl },
      },
      owner,
    );
  return persistence.captureDictationDraft(selection, canCommit, (_snapshot, transcript) => {
    const original = custody?.resolveOwner();
    if (!original) {
      return false;
    }
    const before = original.chatMessage;
    const next = insertComposerDictation(
      before,
      transcript,
      before === selection.value ? selection.start : before.length,
      before === selection.value ? selection.end : before.length,
    ).value;
    original.handleChatDraftChange(next);
    original.requestUpdate?.();
    return true;
  });
}
