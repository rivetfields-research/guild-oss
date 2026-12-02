import { describe, expect, it } from "vitest";
import { gatewayHelloForMethods } from "../../test-helpers/gateway-methods.ts";
import { unavailableAgentPanels } from "./panels.ts";

describe("unavailableAgentPanels", () => {
  it("keeps every panel when the runtime's method list is unknown", () => {
    expect(unavailableAgentPanels({ hello: null })).toEqual([]);
  });

  it("hides channels, schedules and memory when the list leaves their methods out", () => {
    const hello = gatewayHelloForMethods(["agents.list", "cron.list", "memory.search"]);
    expect(unavailableAgentPanels({ hello })).toEqual(["channels", "cron", "memory"]);
  });

  it("shows each panel whose method is listed", () => {
    const hello = gatewayHelloForMethods(["channels.status", "cron.add", "doctor.memory.status"]);
    expect(unavailableAgentPanels({ hello })).toEqual([]);
  });
});
