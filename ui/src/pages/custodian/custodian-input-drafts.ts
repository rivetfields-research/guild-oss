import type { GatewayBrowserClient } from "../../api/gateway.ts";
import type { ApplicationContext } from "../../app/context.ts";
import { insertComposerDictation } from "../chat/composer-dictation-text.ts";
import { CustodianSessionOwner } from "./custodian-session-owner.ts";
import type { GuildWorkerBrief } from "./guild-prototype.tsx";
import { subscribePluginHelp } from "./plugin-help-state.ts";
import { currentPluginHelpReference, takePluginHelpDraft } from "./plugin-help.ts";
import type { CustodianSessionVariant } from "./session-lifecycle.ts";

type DictationHost = {
  activeClient: GatewayBrowserClient | null;
  conversationId: string;
  activeVariant: CustodianSessionVariant;
  sensitive: boolean;
  wizardInputPending: boolean;
};

/** Ordinary questions survive prompt replacement; hosted secrets use a separate draft. */
export class CustodianInputDrafts {
  private ordinaryDraft = { value: "" };
  private ordinaryRetirement = 0;
  sensitive = { value: "" };
  private context: ApplicationContext | null = null;
  private readonly owner = new CustodianSessionOwner();
  private pendingAgentBrief: { context: ApplicationContext; owner: string; text: string } | null =
    null;

  get ordinary() {
    return this.ordinaryDraft;
  }

  set ordinary(draft: { value: string }) {
    // Clear and admitted Send both retire the old input, including an empty
    // draft. Later typing must not revive dictation captured before that intent.
    if (draft.value === "") {
      this.ordinaryRetirement += 1;
    }
    this.ordinaryDraft = draft;
  }

  captureDictationDraft(
    host: DictationHost,
    selection: { value: string; start: number; end: number },
    notify: () => void,
  ) {
    const context = this.context;
    const client = host.activeClient;
    const draft = this.ordinary;
    if (!context || !client?.connected || host.sensitive || draft.value !== selection.value) {
      return undefined;
    }
    const connectionGeneration = client.connectionGeneration;
    const retirement = this.ordinaryRetirement;
    const owner = this.owner.key(context.gateway);
    const conversation = host.conversationId;
    const variant = host.activeVariant;
    return (transcript: string): void => {
      if (
        this.context !== context ||
        !client.connected ||
        client.connectionGeneration !== connectionGeneration ||
        host.activeClient !== client ||
        context.gateway.snapshot.phase !== "connected" ||
        context.gateway.snapshot.client !== client ||
        this.owner.key(context.gateway) !== owner ||
        host.conversationId !== conversation ||
        host.activeVariant !== variant ||
        host.sensitive ||
        host.wizardInputPending ||
        this.ordinaryRetirement !== retirement
      ) {
        return;
      }
      // Keep the original caret only while that exact input survives. Later
      // typing keeps its text and receives dictation at the end; clear/Send wins.
      const current = this.ordinary;
      const unchanged = current === draft;
      const insertion = insertComposerDictation(
        current.value,
        transcript,
        unchanged ? selection.start : current.value.length,
        unchanged ? selection.end : current.value.length,
      );
      this.ordinary = { value: insertion.value };
      notify();
    };
  }

  /** Route/model setup must never submit this ordinary draft as a setup reply. */
  prepareAgentBrief(context: ApplicationContext, brief: GuildWorkerBrief): void {
    const fields: Array<[string, string]> = [
      ["Job", brief.job],
      ["Worker name", brief.name],
      ["Proposed source (not connected yet)", brief.source],
      ["Policy", brief.policy],
      ["Reviewer", brief.approver],
    ];
    const text = [
      "Help me create a worker from this brief. Confirm missing details and access before doing work. Do not submit reimbursements or make payments.",
      ...fields
        .filter(([, value]) => value.trim())
        .map(([label, value]) => `${label}: ${value.trim()}`),
    ].join("\n");
    const current = this.context === context ? this.ordinary.value : "";
    this.pendingAgentBrief = {
      context,
      owner: this.owner.key(context.gateway),
      text: current.endsWith(text) ? current : [current, text].filter(Boolean).join("\n\n"),
    };
  }
  private cleanup: (() => void) | null = null;

  connect(context: ApplicationContext, notify: () => void): void {
    this.cleanup?.();
    this.context = context;
    this.cleanup = subscribePluginHelp(context, notify);
  }

  resetPrompt(
    host: { sensitive: boolean; wizardValue: unknown; wizardSecretVisible: boolean },
    sensitive: boolean,
  ): void {
    // Retire prompt input at admission or replacement, even if the reply fails.
    // Ordinary composer drafts survive explicit actions and prompt replacement.
    this.sensitive = { value: "" };
    [host.wizardValue, host.wizardSecretVisible] = [undefined, false];
    host.sensitive = sensitive;
  }

  get pluginReference() {
    return this.context ? currentPluginHelpReference(this.context) : undefined;
  }

  reconcile(
    prompt: {
      sensitive: boolean;
      wizardInputPending: boolean;
      hasUnresolvedQuestion(): boolean;
    },
    acceptAgentBrief = false,
  ): void {
    if (
      !this.context ||
      prompt.sensitive ||
      prompt.wizardInputPending ||
      prompt.hasUnresolvedQuestion()
    ) {
      return;
    }
    const pending = this.pendingAgentBrief;
    if (pending) {
      if (
        pending.context !== this.context ||
        pending.owner !== this.owner.key(this.context.gateway)
      ) {
        this.pendingAgentBrief = null;
      } else if (acceptAgentBrief) {
        this.pendingAgentBrief = null;
        const current = this.ordinary.value;
        this.ordinary = {
          value:
            current && !pending.text.startsWith(current)
              ? `${current}\n\n${pending.text}`
              : pending.text,
        };
      }
    }
    const draft = takePluginHelpDraft(this.context);
    if (draft) {
      this.ordinary = { value: [this.ordinary.value, draft].filter(Boolean).join("\n\n") };
    }
  }
}
