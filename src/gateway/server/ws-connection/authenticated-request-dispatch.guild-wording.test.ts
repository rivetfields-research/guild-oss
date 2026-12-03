import { afterEach, describe, expect, it, vi } from "vitest";

const doctorHint =
  "invalid persisted session row requires repair for agent:main:dashboard:abc; stop the Gateway and run openclaw doctor --fix";

describe("authenticated request dispatcher error wording", () => {
  afterEach(() => {
    vi.doUnmock("./authenticated-request-dispatch.server-methods.runtime.js");
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  async function dispatchFailingRequest(id: string) {
    vi.resetModules();
    vi.doMock("./authenticated-request-dispatch.server-methods.runtime.js", () => ({
      handleGatewayRequest: async ({
        respond,
      }: {
        respond: (ok: boolean, payload?: unknown, error?: unknown) => void;
      }) => {
        respond(false, undefined, { code: "INVALID_REQUEST", message: doctorHint });
      },
    }));
    const { createDispatchTestHarness, createOperatorWsClient } =
      await import("./authenticated-request-dispatch.test-support.js");
    const harness = createDispatchTestHarness({ connId: `guild-wording-${id}` });
    const client = createOperatorWsClient({ connId: `guild-wording-${id}` });
    await harness.dispatcher.dispatch({ type: "req", id, method: "status", params: {} }, client);
    return (await harness.awaitResponseFrame(id)) as { error?: { message?: string } };
  }

  it("replaces engine repair commands in errors sent from the Guild app", async () => {
    vi.stubEnv("GUILD_DESKTOP", "1");
    const frame = await dispatchFailingRequest("guild");
    expect(frame.error?.message).toContain("invalid persisted session row requires repair");
    expect(frame.error?.message).not.toContain("openclaw doctor");
    expect(frame.error?.message).toContain("Guild");
  });

  it("keeps the engine's wording elsewhere", async () => {
    vi.stubEnv("GUILD_DESKTOP", "");
    const frame = await dispatchFailingRequest("cli");
    expect(frame.error?.message).toBe(doctorHint);
  });
});
