/**
 * A DPoP-bound OAuth sign-in (Google AI subscription) keeps its device key with the saved
 * credential, never copies it to other agents, and never exposes it to model requests.
 */
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { resolveAgentCredentialMapFromStore } from "../agent-auth-credentials.js";
import { AUTH_STORE_VERSION } from "./constants.js";
import { createOAuthRefreshFence } from "./oauth-refresh-marker.js";
import {
  buildPersistedAuthProfileSecretsStore,
  coercePersistedAuthProfileStore,
} from "./persisted.js";
import { resolveAuthProfilePortability } from "./portability.js";
import type { AuthProfileStore, OAuthCredential } from "./types.js";

function boundCredential(): OAuthCredential {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    type: "oauth",
    provider: "google",
    access: "synthetic-access",
    refresh: "synthetic-refresh",
    expires: 2_100_000_000_000,
    accountId: "1076915035",
    clientId: "guild-test-client.apps.googleusercontent.com",
    refreshExpiresAt: 2_200_000_000_000,
    dpop: {
      jwk: privateKey.export({ format: "jwk" }) as NonNullable<OAuthCredential["dpop"]>["jwk"],
      nonce: "server-nonce",
    },
  };
}

describe("DPoP-bound OAuth credentials", () => {
  it("keeps the device key, nonce, refresh deadline and client through save and load", () => {
    const credential = boundCredential();
    const store: AuthProfileStore = {
      version: AUTH_STORE_VERSION,
      profiles: { "google:1076915035": credential },
    };

    // Through JSON text, as the store is written to disk.
    const written = JSON.stringify(buildPersistedAuthProfileSecretsStore(store));
    const loaded = coercePersistedAuthProfileStore(JSON.parse(written));

    expect(loaded?.profiles["google:1076915035"]).toEqual(credential);
  });

  it("drops a malformed device key instead of loading it", () => {
    const credential = boundCredential();
    const loaded = coercePersistedAuthProfileStore({
      version: AUTH_STORE_VERSION,
      profiles: {
        "google:1076915035": { ...credential, dpop: { jwk: { kty: "RSA" } } },
      },
    });

    expect(loaded?.profiles["google:1076915035"]).not.toHaveProperty("dpop");
  });

  it("never copies a device-bound sign-in to another agent", () => {
    expect(resolveAuthProfilePortability({ ...boundCredential(), copyToAgents: true })).toEqual({
      portable: false,
      reason: "non-portable-oauth-refresh-token",
    });
  });

  it("removes the device key from a refresh fence", () => {
    const fence = createOAuthRefreshFence({
      profileId: "google:1076915035",
      credential: boundCredential(),
    });

    expect(fence).not.toHaveProperty("dpop");
  });

  it("keeps the device key and issuing client with the runtime OAuth credential", () => {
    const credential = boundCredential();
    const map = resolveAgentCredentialMapFromStore({
      version: AUTH_STORE_VERSION,
      profiles: { "google:1076915035": credential },
    });

    expect(map.google).toEqual({
      type: "oauth",
      access: credential.access,
      refresh: credential.refresh,
      expires: credential.expires,
      dpop: credential.dpop,
      refreshExpiresAt: credential.refreshExpiresAt,
      clientId: credential.clientId,
    });
  });
});
