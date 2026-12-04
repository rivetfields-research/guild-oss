import { expectDefined } from "@openclaw/normalization-core/expect";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createDeferred } from "../../../../test/helpers/promise.js";
import {
  cleanupPluginLoaderFixturesForTest,
  loadOpenClawPlugins,
  resetPluginLoaderTestStateForTest,
} from "../../../plugins/loader.test-fixtures.js";
import { captureGatewayRootWorkReleaseObserver } from "../../../process/gateway-work-admission.js";
import { createVoiceProviderFixture } from "../../../talk/provider-discovery.test-fixtures.js";
import {
  listBundledRealtimeVoiceProviderIds,
  listRealtimeVoiceProviders,
} from "../../../talk/provider-registry.js";
import { withEnvAsync } from "../../../test-utils/env.js";
import { callGatewayHandler } from "../../server-methods/skills.test-helpers.js";
import { talkHandlers } from "./index.js";

afterEach(resetPluginLoaderTestStateForTest);
afterAll(cleanupPluginLoaderFixturesForTest);

describe("Talk catalog provider discovery", () => {
  it("includes configured realtime candidates missing from the active registry", async () => {
    const { cfg, env } = createVoiceProviderFixture();
    cfg.talk = { realtime: { providers: { "configured-voice": { ready: true } } } };
    await withEnvAsync(env, async () => {
      const registry = loadOpenClawPlugins({ config: cfg, onlyPluginIds: ["active-voice"] });
      const activeProvider = expectDefined(
        registry.realtimeVoiceProviders[0],
        "active provider fixture",
      ).provider;
      const isConfigured = expectDefined(activeProvider.isConfigured, "fixture readiness hook");
      const catalogReleased = createDeferred<"settled" | "reset">();
      activeProvider.isConfigured = (context) => {
        expectDefined(
          captureGatewayRootWorkReleaseObserver(),
          "catalog refresh must own root work admission",
        )(catalogReleased.resolve);
        return isConfigured(context);
      };
      const context = { getRuntimeConfig: () => cfg };
      expect(await callGatewayHandler(talkHandlers, "talk.catalog", {}, { context })).toMatchObject(
        {
          ok: false,
          error: { retryable: true, details: { reason: "talk-catalog-warming" } },
        },
      );
      expect(await catalogReleased.promise).toBe("settled");
      const result = await callGatewayHandler(talkHandlers, "talk.catalog", {}, { context });

      expect(result).toMatchObject({
        ok: true,
        error: undefined,
        response: {
          realtime: {
            ready: true,
            activeProvider: "configured-voice",
            providers: [
              { id: "active-voice", configured: false },
              { id: "configured-voice", configured: true },
            ],
          },
        },
      });
      expect(listRealtimeVoiceProviders(cfg).map((provider) => provider.id)).toEqual([
        "active-voice",
        "configured-voice",
      ]);
      expect(registry.realtimeVoiceProviders.map((entry) => entry.provider.id)).toEqual([
        "active-voice",
      ]);
    });
  });

  it("lists bundled realtime providers before their plugin is active or configured", async () => {
    // Mirrors Google Gemini Live: bundled, not loaded until Google is configured.
    const { cfg, env } = createVoiceProviderFixture();
    await withEnvAsync(env, async () => {
      loadOpenClawPlugins({ config: cfg, onlyPluginIds: ["active-voice"] });
      const context = { getRuntimeConfig: () => cfg };
      const warm = await callGatewayHandler(talkHandlers, "talk.catalog", {}, { context });
      const result = warm.ok
        ? warm
        : await (async () => {
            for (let attempt = 0; attempt < 50; attempt += 1) {
              const next = await callGatewayHandler(talkHandlers, "talk.catalog", {}, { context });
              if (next.ok) {
                return next;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            throw new Error("talk.catalog stayed warming");
          })();

      expect(result).toMatchObject({
        ok: true,
        response: {
          realtime: {
            providers: expect.arrayContaining([
              expect.objectContaining({ id: "active-voice", configured: false }),
              expect.objectContaining({ id: "configured-voice", configured: false }),
            ]),
          },
        },
      });
      expect(listBundledRealtimeVoiceProviderIds(cfg).toSorted()).toEqual([
        "active-voice",
        "configured-voice",
      ]);
    });
  });

  it("does not list bundled realtime providers that plugin policy blocks", async () => {
    const { cfg, env } = createVoiceProviderFixture({
      entries: { "configured-voice": { enabled: false } },
    });
    await withEnvAsync(env, async () => {
      expect(listBundledRealtimeVoiceProviderIds(cfg)).toEqual(["active-voice"]);
    });
  });
});
