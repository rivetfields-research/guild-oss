import { describe, expect, it } from "vitest";
import { visibleSettingsNavigationGroups } from "../app-navigation.ts";
import type { RouteId } from "../app-route-paths.ts";
import { gatewayHelloForMethods } from "../test-helpers/gateway-methods.ts";
import { servedRouteIds, unservedRouteIds } from "./panel-availability.ts";

const routes: readonly RouteId[] = ["agents-home", "sessions", "usage", "cron"];

describe("unservedRouteIds", () => {
  it("hides nothing when the runtime's method list is unknown", () => {
    expect(unservedRouteIds({ hello: null })).toEqual([]);
  });

  it("hides engine pages a hosted method list leaves out and keeps the served ones", () => {
    // A slice of the hosted allowlist: what Profile, Appearance, Talk, Agents, Models and the
    // read-only config views use.
    const hello = gatewayHelloForMethods([
      "agents.list",
      "config.get",
      "config.schema",
      "cron.list",
      "memory.search",
      "models.authStatus",
      "models.list",
      "skills.status",
      "themes.list",
      "users.self",
    ]);
    expect([...unservedRouteIds({ hello })].toSorted()).toEqual(
      [
        "advanced",
        "approvals",
        "channels",
        "cloud-workers",
        "communications",
        "connection",
        "cron",
        "devices",
        "logs",
        "memory",
        "plugin-settings",
        "search",
        "secrets",
        "security",
        "updates",
      ].toSorted(),
    );
  });

  it("leaves the hosted Settings sidebar with only the pages Guild Cloud serves", () => {
    const hello = gatewayHelloForMethods(["agents.list", "config.get", "models.list"]);
    const routes = (hidden: readonly RouteId[]) =>
      visibleSettingsNavigationGroups(false, null, hidden).flatMap((group) => group.routes);
    expect(routes(unservedRouteIds({ hello }))).toEqual([
      "profile",
      "appearance",
      "notifications",
      "talk",
      "agents",
      "model-providers",
      "about",
    ]);
    expect(routes(unservedRouteIds({ hello: null }))).toEqual(
      expect.arrayContaining([
        "connection",
        "channels",
        "devices",
        "approvals",
        "advanced",
        "logs",
      ]),
    );
  });

  it("shows every page when the list includes their methods", () => {
    const hello = gatewayHelloForMethods([
      "approval.history",
      "channels.status",
      "config.set",
      "cron.add",
      "doctor.memory.status",
      "environments.list",
      "logs.tail",
      "node.list",
      "plugins.list",
      "secrets.store.list",
      "system.info",
      "update.status",
      "webSearch.status",
    ]);
    expect(unservedRouteIds({ hello })).toEqual([]);
  });

  it("keeps Models in local owner Settings when the engine exposes provider management", () => {
    const hello = gatewayHelloForMethods([
      "config.get",
      "config.patch",
      "models.authStatus",
      "models.authSetApiKey",
      "models.authLogout",
    ]);
    const routes = visibleSettingsNavigationGroups(true, null, unservedRouteIds({ hello })).flatMap(
      (group) => group.routes,
    );
    expect(routes).toContain("model-providers");
  });
});

describe("servedRouteIds", () => {
  it("keeps every page when the runtime's method list is unknown", () => {
    expect(servedRouteIds({ hello: null }, routes)).toBe(routes);
  });

  it("hides Automations when the list leaves the scheduler out", () => {
    const hello = gatewayHelloForMethods(["sessions.list", "cron.list"]);
    const served = servedRouteIds({ hello }, routes);
    expect(served).toEqual(["agents-home", "sessions", "usage"]);
    expect(servedRouteIds({ hello }, routes)).toBe(served);
  });

  it("shows Automations when the list includes the scheduler", () => {
    const hello = gatewayHelloForMethods(["sessions.list", "cron.add"]);
    expect(servedRouteIds({ hello }, routes)).toBe(routes);
  });
});
