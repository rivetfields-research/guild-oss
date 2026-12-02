import { createMemo } from "solid-js";
import { normalizeAgentModelRefForConfig } from "../../../../src/config/model-input.js";
import type {
  AgentsFilesListResult,
  ModelCatalogEntry,
  ModelCatalogResult,
} from "../../api/types.ts";
import {
  renderDecisionModelPicker,
  type DecisionModelEntry,
} from "../../components/decision-model-picker.ts";
import "../../components/multi-select-registration.ts";
import { renderModelPicker } from "../../components/model-picker.ts";
import "../../components/tooltip.ts";
import type { PanelRefreshStatus } from "../../components/panel-refresh-status-state.ts";
import { PanelRefreshStatus as PanelRefreshNotice } from "../../components/solid/panel-refresh-status.tsx";
import { SettingsRow, SettingsSection } from "../../components/solid/settings-ui.tsx";
import {
  type AgentContext,
  buildAgentContext,
  buildModelOptions,
  createPrimaryModelExclusion,
  resolveAgentConfig,
  resolveEffectiveModelFallbacks,
  resolveModelFallbacks,
  resolveModelPrimary,
} from "../../lib/agents/display.ts";
import type { AgentsPanel } from "../../lib/agents/index.ts";
import { t } from "../../lib/reactive/i18n.ts";
import { LitContent } from "../../lit/solid-bridge.ts";
import { AgentConfigButtons, type AgentConfigActions } from "./config-actions.tsx";
import { AgentIdentityEditor, type AgentIdentityEditorProps } from "./identity-editor.tsx";
import { renderAgentPanelFacts } from "./panel-ui.tsx";

export type AgentIdentityDraft = {
  name: string | null;
  emoji: string | null;
  avatar: string | null;
};

export function AgentOverview(
  params: AgentConfigActions &
    AgentIdentityEditorProps & {
      defaultId: string | null;
      configForm: Record<string, unknown> | null;
      agentFilesList: AgentsFilesListResult | null;
      modelCatalog: ModelCatalogEntry[];
      modelSelectionPolicy?: ModelCatalogResult["modelSelectionPolicy"];
      modelCatalogRetired?: boolean;
      decisionModels: DecisionModelEntry[];
      modelCatalogStatus: PanelRefreshStatus;
      onModelChange: (agentId: string, modelId: string | null) => void;
      onDecisionModelChange: (agentId: string, modelId: string | null) => void;
      onModelFallbacksChange: (agentId: string, fallbacks: string[]) => void;
      onModelCatalogOpen: () => void;
      onSelectPanel: (panel: AgentsPanel) => void;
    },
) {
  const catalogOwnsChoices = createMemo(
    () => params.modelCatalogRetired || params.modelSelectionPolicy?.restricted,
  );
  const configForm = createMemo(() => (catalogOwnsChoices() ? null : params.configForm), {
    equals: false,
  });
  const visibleAgent = createMemo(
    () =>
      catalogOwnsChoices()
        ? {
            ...params.agent,
            model: params.modelSelectionPolicy?.defaultModel
              ? { primary: params.modelSelectionPolicy.defaultModel }
              : undefined,
          }
        : params.agent,
    { equals: false },
  );
  const context = createMemo(() =>
    buildAgentContext(
      visibleAgent(),
      configForm(),
      params.agentFilesList,
      params.defaultId,
      params.agentIdentity,
    ),
  );
  const isDefault = createMemo(() => context().isDefault);
  const primaryModelLabel = createMemo(() =>
    t(`agents.overview.primaryModel${isDefault() ? "Default" : ""}`),
  );
  const config = createMemo(() => resolveAgentConfig(configForm(), params.agent.id));
  const agentModel = createMemo(() => visibleAgent().model, { equals: false });
  const entryPrimary = createMemo(() => resolveModelPrimary(config().entry?.model));
  const inheritedPrimary = createMemo(() =>
    resolveModelPrimary(config().defaults?.model ?? agentModel()),
  );
  const defaultPrimary = createMemo(
    () =>
      resolveModelPrimary(config().defaults?.model) ||
      (inheritedPrimary() !== "-" ? inheritedPrimary() : null) ||
      (configForm() ? null : resolveModelPrimary(agentModel())),
  );
  const effectivePrimary = createMemo(() => entryPrimary() ?? defaultPrimary() ?? null);
  const selectedPrimary = createMemo(() => (isDefault() ? effectivePrimary() : entryPrimary()));
  const modelFallbacks = createMemo(
    () =>
      resolveEffectiveModelFallbacks(config().entry?.model, config().defaults?.model) ??
      (configForm() ? null : resolveModelFallbacks(agentModel())),
  );
  const fallbackChips = createMemo(() => modelFallbacks() ?? []);
  const disabled = createMemo(
    () => !params.canUpdateConfig || !configForm() || params.configLoading || params.configSaving,
  );
  const thinkingDefault = createMemo(() => params.agent.thinkingDefault ?? "-");

  // Same catalog the primary picker offers; the field hides the effective
  // primary and current chain itself. Order is preserved: a pick appends.
  const fallbackOptions = createMemo(() =>
    buildModelOptions(configForm(), null, params.modelCatalog, params.agent.id),
  );
  const isPrimaryModel = createMemo(() =>
    createPrimaryModelExclusion(configForm(), effectivePrimary(), params.agent.id),
  );

  return (
    <>
      <AgentIdentityEditor {...params} />
      <SettingsSection
        title={t("agents.overview.title")}
        description={t("agents.overview.subtitle")}
      >
        {renderAgentPanelFacts([
          [
            "agents.context.workspace",
            <openclaw-tooltip prop:content={t("agents.context.openFilesTab")}>
              <button
                type="button"
                class="workspace-link mono"
                onClick={() => params.onSelectPanel("files")}
                aria-label={t("agents.context.openFilesTab")}
              >
                {context().workspace}
              </button>
            </openclaw-tooltip>,
          ],
          ["agents.context.primaryModel", <code>{context().model}</code>],
          ["agents.context.runtime", <code>{context().runtime}</code>],
          ["agents.context.thinkingDefault", <code>{thinkingDefault()}</code>],
          ["agents.context.skillsFilter", context().skillsLabel],
        ])}
      </SettingsSection>
      {params.configDirty ? (
        <div class="callout warn">{t("agents.overview.unsavedConfig")}</div>
      ) : undefined}
      <SettingsSection
        title={t("agents.overview.modelSelection")}
        notice={<PanelRefreshNotice status={params.modelCatalogStatus} />}
        actions={<AgentConfigButtons {...params} buttonType="button" />}
      >
        <SettingsRow
          title={primaryModelLabel()}
          control={
            <LitContent
              render={() => {
                const inherited = defaultPrimary();
                return renderModelPicker({
                  label: primaryModelLabel(),
                  value: selectedPrimary() ?? "",
                  options: [
                    {
                      value: "",
                      label: isDefault()
                        ? t("agents.overview.notSet")
                        : inherited
                          ? t("agents.overview.inheritDefaultModel", {
                              model: inherited,
                            })
                          : t("agents.overview.inheritDefault"),
                    },
                    ...buildModelOptions(
                      configForm(),
                      effectivePrimary() ?? undefined,
                      params.modelCatalog,
                      params.agent.id,
                    ),
                  ],
                  disabled: disabled(),
                  onChange: (value) => params.onModelChange(params.agent.id, value || null),
                  onOpen: params.onModelCatalogOpen,
                });
              }}
            />
          }
        />
        <SettingsRow
          title={t("chat.modelControls.decisionLabel")}
          description={t("chat.modelControls.decisionAgentHelp")}
          control={
            <LitContent
              render={() => {
                const agentConfig = config();
                const decisionModel = agentConfig.entry?.decisionModel;
                const inheritedDecisionModel = agentConfig.defaults?.decisionModel;
                return renderDecisionModelPicker({
                  id: "agent-decision-model",
                  models: params.decisionModels,
                  value: typeof decisionModel === "string" ? decisionModel : undefined,
                  inherit: {
                    model:
                      typeof inheritedDecisionModel === "string"
                        ? inheritedDecisionModel
                        : undefined,
                  },
                  disabled: disabled(),
                  onChange: (value) => params.onDecisionModelChange(params.agent.id, value),
                  onOpen: params.onModelCatalogOpen,
                });
              }}
            />
          }
        />
        <SettingsRow
          title={t("agents.overview.fallbacks")}
          stacked={true}
          control={
            <openclaw-multi-select
              class="agent-fallbacks"
              prop:options={fallbackOptions()}
              prop:value={fallbackChips()}
              prop:isExcluded={isPrimaryModel()}
              prop:getValueKey={normalizeAgentModelRefForConfig}
              prop:placeholder={t("agents.overview.addFallback")}
              prop:accessibleLabel={t("agents.overview.fallbacks")}
              prop:allowCustom={!catalogOwnsChoices()}
              prop:disabled={disabled()}
              prop:onChange={(next: string[]) =>
                params.onModelFallbacksChange(params.agent.id, next)
              }
              prop:onOpen={params.onModelCatalogOpen}
            />
          }
        />
      </SettingsSection>
    </>
  );
}

export function renderAgentContextSection(
  context: AgentContext,
  subtitle: string,
  onSelectPanel: (panel: AgentsPanel) => void,
) {
  return (
    <SettingsSection title={t("agents.context.title")} description={subtitle}>
      {renderAgentPanelFacts([
        [
          "agents.context.workspace",
          <button type="button" class="workspace-link mono" onClick={() => onSelectPanel("files")}>
            {context.workspace}
          </button>,
        ],
        ["agents.context.primaryModel", <code>{context.model}</code>],
        ["agents.context.runtime", <code>{context.runtime}</code>],
        ["agents.context.identityName", context.identityName],
        ["agents.context.identityAvatar", context.identityAvatar],
        ["agents.context.skillsFilter", context.skillsLabel],
        ["agents.context.default", t(context.isDefault ? "common.yes" : "common.no")],
      ])}
    </SettingsSection>
  );
}
