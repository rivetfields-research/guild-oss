import { createMemo, createSignal, For, Show } from "solid-js";
import { subtitleForRoute, titleForRoute } from "../../app-navigation.ts";
import { pathForRoute, type RouteId } from "../../app-route-paths.ts";
import type { ApplicationContext, ApplicationNavigationOptions } from "../../app/context-types.ts";
import { renderAgentIdentityAvatar } from "../../components/identity-avatar-view.ts";
import { SettingsPageHeader, SettingsSegmented } from "../../components/solid/settings-ui.tsx";
import { i18n } from "../../i18n/index.ts";
import { registerAgentsHomeEnglish } from "../../i18n/locales/en-agents-home.ts";
import type { agentRosterCards } from "../../lib/agents/roster-activity.ts";
import { formatRelativeTimestamp } from "../../lib/format.ts";
import { registerAvatarGatewayReset } from "../../lib/identity-avatar-context.ts";
import { shouldHandleNavigationClick } from "../../lib/navigation-click.ts";
import { projectI18n, registerEnglishCatalog, t } from "../../lib/reactive/i18n.ts";
import { projectSource } from "../../lib/reactive/projection.ts";
import { LitContent } from "../../lit/solid-bridge.ts";
import "../../styles/agents-home.css";

registerEnglishCatalog(registerAgentsHomeEnglish);

type AgentCard = Omit<ReturnType<typeof agentRosterCards>[number], "mainKey" | "unreadCount"> & {
  browseHistory: boolean;
  target: { href: string; options: ApplicationNavigationOptions };
};

type AgentsHomeProps = {
  lifecycle?: {
    defaultId: string | undefined;
    canArchive: boolean;
    canRestore: boolean;
    pendingId: string | null;
    error: string | null;
    notice: string | null;
    onChange: (agentId: string, archived: boolean) => void;
  };
  cards: AgentCard[];
  context: ApplicationContext;
  connected: boolean;
  loading: boolean;
  error: string | null;
  canCreate: boolean;
  onRetry: () => void;
};

export function AgentsHomeView(props: AgentsHomeProps) {
  const [stateFilter, setStateFilter] = createSignal<"active" | "archived">("active");
  const visibleCards = createMemo(() =>
    props.cards.filter(
      (card) => (card.archivedAt !== undefined) === (stateFilter() === "archived"),
    ),
  );
  const locale = projectI18n(i18n);
  const title = () => {
    locale.revision();
    return titleForRoute("agents-home");
  };
  const subtitle = () => {
    locale.revision();
    return subtitleForRoute("agents-home");
  };
  const avatarContext = projectSource(undefined, {
    read: () => undefined,
    subscribe: (_, notify) => registerAvatarGatewayReset(notify),
    equality: "revision",
  });
  const navigate = (event: MouseEvent, route: RouteId, options?: ApplicationNavigationOptions) => {
    if (shouldHandleNavigationClick(event)) {
      event.preventDefault();
      props.context.navigate(route, options);
    }
  };
  const manage = () => (
    <a
      class="btn"
      href={pathForRoute("agents", props.context.basePath)}
      onClick={(event) => navigate(event, "agents")}
    >
      {t("agentsHome.manage")}
    </a>
  );
  return (
    <>
      <div class="agents-home__header">
        <SettingsPageHeader
          title={title()}
          subtitle={subtitle()}
          actions={
            <>
              {manage()}
              <a
                class="btn primary"
                href={
                  props.canCreate
                    ? `${pathForRoute("custodian", props.context.basePath)}?intent=new-agent`
                    : pathForRoute("agents", props.context.basePath)
                }
                onClick={(event) =>
                  navigate(
                    event,
                    props.canCreate ? "custodian" : "agents",
                    props.canCreate ? { search: "?intent=new-agent" } : undefined,
                  )
                }
              >
                {t("agentsHome.create")}
              </a>
            </>
          }
        />
      </div>
      <section class="agents-home" aria-label={title()}>
        <SettingsSegmented<"active" | "archived">
          value={stateFilter()}
          ariaLabel={t("agentsHome.stateFilter")}
          options={[
            { value: "active", label: t("agentsHome.active") },
            { value: "archived", label: t("agentsHome.archived") },
          ]}
          onChange={(value) => {
            setStateFilter(value);
          }}
        />
        <Show when={props.lifecycle?.error}>
          <div class="callout danger" role="alert">
            {props.lifecycle?.error}
          </div>
        </Show>
        <Show when={props.lifecycle?.notice}>
          <div class="callout" role="status">
            {props.lifecycle?.notice}
          </div>
        </Show>
        <Show when={!props.connected}>
          <div class="callout warn" role="status">
            {t("agentsHome.disconnected")}
          </div>
        </Show>
        <Show when={props.connected && props.error}>
          <div class="callout danger" role="alert">
            {props.error}
            <button class="btn btn--sm" onClick={() => props.onRetry()}>
              {t("common.retry")}
            </button>
          </div>
        </Show>
        <Show when={props.connected && props.loading && props.cards.length === 0}>
          <div role="status" aria-label={t("agentsHome.loading")} class="agents-home__grid">
            <For each={[0, 1, 2, 3]}>
              {() => <div class="agents-home__skeleton" aria-hidden="true" />}
            </For>
          </div>
        </Show>
        <Show
          when={props.connected && !props.loading && !props.error && visibleCards().length === 0}
        >
          <div class="agents-home__empty">
            <p>{t(stateFilter() === "archived" ? "agentsHome.noArchived" : "agentsHome.empty")}</p>
            {manage()}
          </div>
        </Show>
        <div class="agents-home__grid">
          <For each={visibleCards()} keyed={(card) => card.id}>
            {(card) => (
              <article class="agents-home__card" data-agent-id={card().id}>
                <div class="agents-home__identity">
                  <div class="agents-home__avatar" aria-hidden="true">
                    <LitContent
                      render={() => {
                        avatarContext.revision();
                        return renderAgentIdentityAvatar(card());
                      }}
                    />
                  </div>
                  <div class="agents-home__name">
                    <h2>{card().name}</h2>
                    <Show when={card().role}>
                      <p>{card().role}</p>
                    </Show>
                  </div>
                </div>
                <Show when={card().archivedAt !== undefined}>
                  <span class="agents-home__model">{t("agents.lifecycle.archived")}</span>
                </Show>
                <Show when={card().model}>
                  <span class="agents-home__model" title={card().model}>
                    {card().model}
                  </span>
                </Show>
                <div class="agents-home__activity">
                  <Show
                    when={card().activeNow}
                    fallback={
                      card().lastActiveAt
                        ? t("agentsHome.lastActive", {
                            time: formatRelativeTimestamp(card().lastActiveAt),
                          })
                        : t("agentsHome.neverActive")
                    }
                  >
                    <span class="agents-home__working">{t("agentsHome.working")}</span>
                  </Show>
                </div>
                <p class="agents-home__preview" title={card().preview ?? ""}>
                  {card().preview || t("agentsHome.noMessage")}
                </p>
                <div class="agents-home__actions">
                  <a
                    class="btn primary agents-home__open"
                    href={card().target.href}
                    onClick={(event) => {
                      if (card().browseHistory && shouldHandleNavigationClick(event)) {
                        props.context.agentSelection.setScope(card().id);
                      }
                      navigate(
                        event,
                        card().browseHistory ? "sessions" : "chat",
                        card().target.options,
                      );
                    }}
                  >
                    {t(
                      card().browseHistory
                        ? "agentsHome.browseHistory"
                        : card().archivedAt !== undefined
                          ? "agentsHome.readHistory"
                          : "agentsHome.openChat",
                    )}
                  </a>
                  <Show
                    when={
                      props.lifecycle &&
                      (card().archivedAt !== undefined
                        ? props.lifecycle.canRestore
                        : props.lifecycle.canArchive)
                    }
                  >
                    <button
                      class="btn"
                      type="button"
                      disabled={
                        props.lifecycle?.pendingId !== null ||
                        card().id === props.lifecycle?.defaultId
                      }
                      title={
                        card().id === props.lifecycle?.defaultId
                          ? t("agents.lifecycle.defaultArchiveReason")
                          : undefined
                      }
                      aria-label={t(
                        card().archivedAt !== undefined
                          ? "agents.lifecycle.restoreNamed"
                          : "agents.lifecycle.archiveNamed",
                        { name: card().name },
                      )}
                      onClick={() =>
                        props.lifecycle?.onChange(card().id, card().archivedAt === undefined)
                      }
                    >
                      {t(
                        card().archivedAt !== undefined
                          ? "agents.lifecycle.restore"
                          : "agents.lifecycle.archive",
                      )}
                    </button>
                  </Show>
                </div>
              </article>
            )}
          </For>
        </div>
      </section>
    </>
  );
}
