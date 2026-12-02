import tls from "node:tls";

/**
 * Key-exchange groups offered on every outgoing TLS connection this process makes.
 *
 * Node's OpenSSL offers a hybrid post-quantum key share by default. Azure's OpenAI front
 * door drops a large share of those handshakes before any HTTP is exchanged (measured on
 * Nov 19 2026: 19 of 30 handshakes succeeded by default, 30 of 30 with classic groups),
 * which surfaces as "Lost the connection to the AI service". Classic groups avoid that.
 *
 * Set OPENCLAW_TLS_ECDH_CURVE to an OpenSSL group list to choose others, or to "auto" to
 * keep Node's default.
 */
export const CLASSIC_TLS_KEY_GROUPS = "X25519:P-256:P-384";

export function applyTlsKeyGroups(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.OPENCLAW_TLS_ECDH_CURVE?.trim();
  if (configured === "auto") {
    return tls.DEFAULT_ECDH_CURVE;
  }
  tls.DEFAULT_ECDH_CURVE = configured || CLASSIC_TLS_KEY_GROUPS;
  return tls.DEFAULT_ECDH_CURVE;
}

applyTlsKeyGroups();
