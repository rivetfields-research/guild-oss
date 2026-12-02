import type { JSX } from "@solidjs/web";
import { createMemo, onCleanup } from "solid-js";
import type { AgentIdentityResult, AgentsListResult } from "../../api/types.ts";
import type { ApplicationConfigCapability } from "../../app/config.ts";
import "../../components/agent-emoji-picker.ts";
import { renderAgentIdentityAvatar } from "../../components/identity-avatar-view.ts";
import { SettingsSection } from "../../components/solid/settings-ui.tsx";
import { resolveAgentTextAvatar } from "../../lib/agents/display.ts";
import { resolveAgentAvatarUrl } from "../../lib/avatar.ts";
import { IdentityAvatarController } from "../../lib/identity-avatar-loader.ts";
import { t } from "../../lib/reactive/i18n.ts";
import { projectSource } from "../../lib/reactive/projection.ts";
import { uploadsEnabled } from "../../lib/uploads.ts";
import { LitContent } from "../../lit/solid-bridge.ts";
import { ControllerHost } from "../../lit/subscriptions-controller.ts";
import "../../styles/agents.css";
import { WorkerIdentityPresets } from "./identity-presets.tsx";
import type { AgentIdentityDraft } from "./panels-overview.tsx";

export type AgentIdentityEditorProps = {
  applicationConfig?: ApplicationConfigCapability;
  agent: AgentsListResult["agents"][number];
  agentIdentity: AgentIdentityResult | null;
  identityDraft: AgentIdentityDraft;
  identitySaving: boolean;
  identityError: string | null;
  canUpdateIdentity: boolean;
  onIdentityFieldChange: (field: "name" | "emoji", value: string) => void;
  onIdentityAvatarSelect: (file: File, suggestedName?: string) => void;
  onIdentitySave: () => void;
};

/** Shared identity presentation; the caller owns drafts and the explicit save. */
export function AgentIdentityEditor(params: AgentIdentityEditorProps) {
  const avatarHost = new ControllerHost();
  const avatarLoader = new IdentityAvatarController(avatarHost);
  avatarHost.connect();
  onCleanup(() => avatarHost.disconnect());
  const avatarProjection = projectSource(avatarHost, {
    read: (host) => host,
    subscribe: (host, notify) => host.subscribe(notify),
    equality: "revision",
  });
  const identityDraft = createMemo(() => params.identityDraft, { equals: false });
  const identityName = createMemo(
    () =>
      identityDraft().name ??
      params.agentIdentity?.name ??
      params.agent.identity?.name ??
      params.agent.name ??
      "",
  );
  const identityEmoji = createMemo(
    () =>
      identityDraft().emoji ?? params.agentIdentity?.emoji ?? params.agent.identity?.emoji ?? "",
  );
  // Upload previews are local data URLs; persisted avatars live on a protected
  // Gateway route and must resolve through the authenticated image lease.
  const persistedAvatarUrl = createMemo(() =>
    identityDraft().avatar ? null : resolveAgentAvatarUrl(params.agent, params.agentIdentity),
  );
  const identityAvatarUrl = createMemo(() => {
    avatarProjection.revision();
    const source = persistedAvatarUrl();
    const draftAvatar = identityDraft().avatar;
    return avatarLoader.withActiveRoutes(
      () => draftAvatar ?? (source ? avatarLoader.resolve(source) : null),
    );
  });
  const identityImageError = createMemo(() => {
    identityAvatarUrl();
    const source = persistedAvatarUrl();
    return source ? avatarLoader.imageErrorHandler(source) : undefined;
  });
  const identityDirty = createMemo(
    () =>
      identityDraft().name !== null ||
      identityDraft().emoji !== null ||
      identityDraft().avatar !== null,
  );
  const identityInvalid = createMemo(() => {
    const draft = identityDraft();
    return (
      (draft.name !== null && !draft.name.trim()) || (draft.emoji !== null && !draft.emoji.trim())
    );
  });
  const identityBusy = createMemo(() => params.identitySaving || !params.canUpdateIdentity);
  const limitEmoji = (value: string) => {
    let result = "";
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      value,
    )) {
      if (result && result.length + segment.length > 8) {
        break;
      }
      if (!result && segment.length > 8) {
        return segment;
      }
      result += segment;
    }
    return result;
  };

  const handleAvatarFileSelect: JSX.EventHandler<HTMLInputElement, Event> = (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (file && uploadsEnabled(params.applicationConfig)) {
      params.onIdentityAvatarSelect(file);
    }
  };

  return (
    <SettingsSection title={t("agents.identity.title")} description={t("agents.identity.subtitle")}>
      <div class="settings-row settings-row--stacked">
        <div class="agent-identity-editor">
          <span class="agent-identity-editor__avatar" aria-hidden="true">
            <LitContent
              render={() =>
                renderAgentIdentityAvatar(
                  {
                    id: params.agent.id,
                    avatar: identityAvatarUrl(),
                    textAvatar:
                      identityDraft().emoji ??
                      resolveAgentTextAvatar(params.agent, params.agentIdentity),
                  },
                  "",
                  identityImageError(),
                )
              }
            />
          </span>
          <div class="agent-identity-editor__content">
            {uploadsEnabled(params.applicationConfig) ? (
              <WorkerIdentityPresets
                disabled={identityBusy()}
                onSelect={(name, avatar) => {
                  params.onIdentityAvatarSelect(avatar, name);
                }}
              />
            ) : undefined}
            <div class="agent-identity-editor__fields">
              <label class="field">
                <span>{t("agents.identity.name")}</span>
                <input
                  type="text"
                  maxlength="64"
                  value={identityName()}
                  placeholder={t("agents.identity.namePlaceholder")}
                  disabled={identityBusy()}
                  onInput={(event) =>
                    params.onIdentityFieldChange("name", event.currentTarget.value)
                  }
                />
              </label>
              <div class="field agent-identity-editor__emoji">
                <span>{t("agents.identity.emoji")}</span>
                <div class="agent-identity-editor__emoji-control">
                  <input
                    type="text"
                    maxlength="64"
                    aria-label={t("agents.identity.emoji")}
                    value={identityEmoji()}
                    disabled={identityBusy()}
                    onInput={(event: Event) => {
                      if (event.currentTarget instanceof HTMLInputElement) {
                        const emoji = limitEmoji(event.currentTarget.value);
                        event.currentTarget.value = emoji;
                        params.onIdentityFieldChange("emoji", emoji);
                      }
                    }}
                  />
                  <openclaw-agent-emoji-picker
                    prop:value={identityEmoji()}
                    prop:disabled={identityBusy()}
                    prop:onSelect={(emoji: string) =>
                      params.onIdentityFieldChange("emoji", limitEmoji(emoji))
                    }
                  />
                </div>
              </div>
            </div>
            {params.identityError ? (
              <div class="settings-row__desc" role="alert" style={{ color: "var(--danger)" }}>
                {params.identityError}
              </div>
            ) : undefined}
            <div class="agent-identity-editor__actions">
              {uploadsEnabled(params.applicationConfig) ? (
                <>
                  <button
                    type="button"
                    class="btn btn--sm"
                    disabled={identityBusy()}
                    onClick={(event: Event) => {
                      const button = event.currentTarget;
                      const input =
                        button instanceof HTMLButtonElement ? button.nextElementSibling : null;
                      if (
                        uploadsEnabled(params.applicationConfig) &&
                        input instanceof HTMLInputElement
                      ) {
                        input.click();
                      }
                    }}
                  >
                    {identityAvatarUrl()
                      ? t("agents.identity.replaceImage")
                      : t("agents.identity.chooseImage")}
                  </button>
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    disabled={identityBusy()}
                    onChange={handleAvatarFileSelect}
                  />
                </>
              ) : undefined}
              <button
                type="button"
                class="btn btn--sm primary"
                disabled={
                  identityBusy() ||
                  !identityDirty() ||
                  identityInvalid() ||
                  (identityDraft().avatar !== null && !uploadsEnabled(params.applicationConfig))
                }
                onClick={() => params.onIdentitySave()}
              >
                {params.identitySaving ? t("common.saving") : t("common.save")}
              </button>
            </div>
            <div class="settings-row__desc agent-identity-editor__hint">
              {uploadsEnabled(params.applicationConfig) ? t("agents.identity.fileHint") : undefined}
            </div>
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}
