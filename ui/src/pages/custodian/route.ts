import type { RouteLocation } from "@openclaw/uirouter";
import { definePage, redirect } from "@openclaw/uirouter";
import { createComponent } from "solid-js";
import { pathForRoute, routePageSpec } from "../../app-route-paths.ts";
import type { SolidRouteProps } from "../../app-route-types.ts";
import type { ApplicationContext } from "../../app/context.ts";
import { guildPresentation } from "../../app/guild-presentation.ts";
import { resolveOnboardingMode } from "../../app/onboarding-mode.ts";
import { resolveSidebarMainSessionKey } from "../../components/app-sidebar-session-navigation-logic.ts";
import { t } from "../../i18n/index.ts";
import {
  composerDraftSearch,
  sessionNavigationTarget,
} from "../../lib/sessions/route-navigation.ts";
import {
  resolveUiConfiguredMainKey,
  resolveUiDefaultAgentId,
} from "../../lib/sessions/session-key.ts";
import { newSessionSearch } from "../new-session/location.ts";

export type CustodianRouteData = {
  onboarding: boolean;
  intent: "new-agent" | null;
  browserCheck?: true;
};

/**
 * One Chief (Guild builds). Links that still point at the system-agent screen (the command
 * palette, bookmarks) start a new Chief session, like the header button. A "new worker" link
 * opens the Chief's main chat with a draft instead, since new sessions take no draft.
 */
export function chiefLocation(
  context: ApplicationContext,
  intent: CustodianRouteData["intent"],
): RouteLocation {
  const defaults = {
    agentsList: context.agents.state.agentsList,
    hello: context.gateway.snapshot.hello,
  };
  const agentId = resolveUiDefaultAgentId(defaults);
  if (intent !== "new-agent") {
    return {
      pathname: pathForRoute("new-session", context.basePath),
      search: newSessionSearch(agentId),
      hash: "",
    };
  }
  const target = sessionNavigationTarget({
    face: "chat",
    sessionKey: resolveSidebarMainSessionKey({ agentId, ...defaults }),
    fallbackAgentId: agentId,
    basePath: context.basePath,
    mainKey: resolveUiConfiguredMainKey(defaults),
  });
  return {
    pathname: target.options.pathname,
    search: composerDraftSearch(t("custodian.newWorkerDraft")),
    hash: "",
  };
}

export const page = definePage({
  ...routePageSpec("custodian"),
  loaderDeps: (_context: ApplicationContext, location: RouteLocation) => location.search,
  loader: (context: ApplicationContext, { location }) => {
    const search = new URLSearchParams(location.search);
    const data: CustodianRouteData = {
      onboarding: resolveOnboardingMode(location.search),
      intent: search.get("intent") === "new-agent" ? "new-agent" : null,
      ...(search.get("browserCheck") === "1" ? { browserCheck: true as const } : {}),
    };
    // First-run setup and the browser check still need the system-agent screen.
    if (guildPresentation.oneChief() && !data.onboarding && !data.browserCheck) {
      return redirect(chiefLocation(context, data.intent));
    }
    return data;
  },
  component: () =>
    import("./custodian-page.tsx").then((module) => ({
      header: true,
      renderSolid: (props: SolidRouteProps<CustodianRouteData>) =>
        createComponent(module.CustodianRoute, {
          get data() {
            return props.data;
          },
        }),
    })),
});
