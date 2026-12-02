import { Show, createMemo } from "solid-js";
import { Icon } from "../../../components/solid/icon.tsx";
import type { ToolCard } from "../../../lib/chat/chat-types.ts";
import type { resolveToolApprovalReviewOutcome } from "../../../lib/chat/tool-approval-reviews.ts";
import { t } from "../../../lib/reactive/i18n.ts";
import { defineSolidBridge } from "../../../lit/solid-bridge.ts";
import { summarizeToolCardOutcomes } from "./chat-tool-render-model.ts";

export type ToolOutcomeSummaryProps = {
  cards: readonly ToolCard[];
  includeCount?: boolean;
  reviewFailures?: boolean;
  activity?: Parameters<typeof summarizeToolCardOutcomes>[1];
};

/** Status belongs in the disclosure; diagnostics stay in the expanded tool output. */
export function ToolOutcomeSummary(props: ToolOutcomeSummaryProps) {
  const outcomes = createMemo(() => summarizeToolCardOutcomes(props.cards, props.activity));
  const failureLabel = () => {
    const { failed, exitCode } = outcomes();
    if (props.reviewFailures) {
      return t(`chat.toolCards.reviewToolErrors${failed === 1 ? "One" : "Many"}`, {
        count: String(failed),
      });
    }
    if (props.includeCount !== false) {
      return t("chat.toolCards.failureCount", { count: String(failed) });
    }
    return exitCode === undefined
      ? t("chat.toolCards.failed")
      : t("chat.toolCards.exitCode", { code: String(exitCode) });
  };
  return (
    <>
      <Show when={outcomes().failed > 0}>
        <span class="chat-tool-failure">{failureLabel()}</span>
      </Show>
      <Show when={outcomes().skipped > 0}>
        <span class="chat-tool-skipped">
          {props.includeCount !== false
            ? t("chat.toolCards.skippedCount", { count: String(outcomes().skipped) })
            : t("chat.toolCards.skipped")}
        </span>
      </Show>
    </>
  );
}

type ReviewOutcome = ReturnType<typeof resolveToolApprovalReviewOutcome>;
function ToolReviewOutcome(props: { outcome: ReviewOutcome; reviewer?: string }) {
  return (
    <Show when={props.outcome}>
      <span
        class="chat-activity-group__review-status"
        data-outcome={props.outcome}
        role="img"
        aria-label={t(`chat.toolCards.review.${props.outcome}`, {
          reviewer: props.reviewer ?? "Review",
        })}
      >
        <Icon
          name={
            props.outcome === "denied"
              ? "shieldX"
              : props.outcome === "reviewing"
                ? "shieldQuestion"
                : "shieldCheck"
          }
        />
      </span>
    </Show>
  );
}

export const ChatToolOutcomeSummary = defineSolidBridge<ToolOutcomeSummaryProps>(
  "openclaw-chat-tool-outcome-summary",
  ToolOutcomeSummary,
  {
    properties: {
      cards: { default: [], attribute: false },
      includeCount: { default: true, attribute: false },
      reviewFailures: { default: false, attribute: false },
      activity: { default: undefined, attribute: false },
    },
  },
);
export const ChatToolReviewOutcome = defineSolidBridge<{
  outcome: ReviewOutcome;
  reviewer: string;
}>("openclaw-chat-tool-review-outcome", ToolReviewOutcome, {
  properties: {
    outcome: { default: null, attribute: false },
    reviewer: { default: "Review", attribute: false },
  },
});
