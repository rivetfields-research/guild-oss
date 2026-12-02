import tls from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { applyTlsKeyGroups, CLASSIC_TLS_KEY_GROUPS } from "./tls-key-groups.js";

const original = tls.DEFAULT_ECDH_CURVE;
afterEach(() => {
  tls.DEFAULT_ECDH_CURVE = original;
});

describe("TLS key groups", () => {
  it("offers classic groups by default", () => {
    expect(applyTlsKeyGroups({})).toBe(CLASSIC_TLS_KEY_GROUPS);
    expect(tls.DEFAULT_ECDH_CURVE).toBe(CLASSIC_TLS_KEY_GROUPS);
  });
  it("accepts an explicit list, and auto keeps Node's default", () => {
    expect(applyTlsKeyGroups({ OPENCLAW_TLS_ECDH_CURVE: "P-256" })).toBe("P-256");
    tls.DEFAULT_ECDH_CURVE = "auto";
    expect(applyTlsKeyGroups({ OPENCLAW_TLS_ECDH_CURVE: "auto" })).toBe("auto");
  });
});
