import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  resolvePluginCapabilityProvider,
  resolvePluginCapabilityProviders,
} from "../plugins/capability-provider-runtime.js";
import {
  listAvailableManifestContractPlugins,
  loadManifestContractSnapshot,
} from "../plugins/manifest-contract-eligibility.js";
import {
  buildCapabilityProviderIndex,
  normalizeCapabilityProviderId as normalizeRealtimeVoiceProviderId,
} from "../plugins/provider-registry-shared.js";
import type { RealtimeVoiceProviderPlugin } from "../plugins/types.js";
import type { RealtimeVoiceProviderId } from "./provider-types.js";

/**
 * Lists canonical realtime voice providers, discovering additional candidates through manifest policy.
 */
export function listRealtimeVoiceProviders(
  cfg?: OpenClawConfig,
  additionalProviderIds?: readonly string[],
): RealtimeVoiceProviderPlugin[] {
  const providers = resolvePluginCapabilityProviders({
    key: "realtimeVoiceProviders",
    cfg,
    additionalProviderIds,
  });
  return [...buildCapabilityProviderIndex(providers, "canonical").values()];
}

/**
 * Canonical ids of bundled realtime voice providers that plugin policy allows.
 * Owners such as Google only activate once their model provider is configured,
 * so the Talk catalog requests them by id to list them before any key exists.
 */
export function listBundledRealtimeVoiceProviderIds(cfg?: OpenClawConfig): string[] {
  if (cfg?.plugins?.enabled === false) {
    return [];
  }
  try {
    const plugins = listAvailableManifestContractPlugins({
      snapshot: loadManifestContractSnapshot({ config: cfg }),
      contract: "realtimeVoiceProviders",
      config: cfg,
    });
    return plugins.flatMap((plugin) => {
      const id = plugin.origin === "bundled" ? plugin.contracts?.realtimeVoiceProviders?.[0] : "";
      return id ? [id] : [];
    });
  } catch {
    // Discovery is best effort; the active registry still supplies providers.
    return [];
  }
}

export function getRealtimeVoiceProvider(
  providerId: string | undefined,
  cfg?: OpenClawConfig,
): RealtimeVoiceProviderPlugin | undefined {
  const normalized = normalizeRealtimeVoiceProviderId(providerId);
  if (!normalized) {
    return undefined;
  }
  return resolvePluginCapabilityProvider({
    key: "realtimeVoiceProviders",
    providerId: normalized,
    cfg,
  });
}

export function canonicalizeRealtimeVoiceProviderId(
  providerId: string | undefined,
  cfg?: OpenClawConfig,
): RealtimeVoiceProviderId | undefined {
  const normalized = normalizeRealtimeVoiceProviderId(providerId);
  if (!normalized) {
    return undefined;
  }
  // Unknown ids stay normalized so validation can report the same operator-facing value.
  return getRealtimeVoiceProvider(normalized, cfg)?.id ?? normalized;
}
