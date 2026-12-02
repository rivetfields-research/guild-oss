import { Icon } from "../../components/solid/icon.tsx";
import "../../components/tooltip.ts";
import { t } from "../../lib/reactive/i18n.ts";

/**
 * The same Talk control existing chats have. Talk runs inside a session, so pressing it
 * starts this session (with whatever is typed, or nothing) as a Talk start; the chat that
 * opens starts Talk once (see DraftSubmissionFlow.submit).
 */
export function NewSessionTalkButton(props: {
  disabled: boolean;
  disabledReason?: string;
  onStartSession: () => void;
}) {
  const label = () => t("chat.composer.realtimeTalkCapability");
  return (
    <openclaw-tooltip
      class="chat-mobile-talk-action chat-talk-action"
      prop:content={props.disabledReason ?? label()}
    >
      <button
        class="chat-send-btn chat-send-btn--talk-mode"
        type="button"
        data-new-session-talk
        disabled={props.disabled}
        aria-label={label()}
        onClick={() => {
          if (props.disabled) {
            return;
          }
          props.onStartSession();
        }}
      >
        <Icon name="audioLines" />
        <span class="agent-chat__control-label">{label()}</span>
      </button>
    </openclaw-tooltip>
  );
}
