import { describe, expect, it, vi } from "vitest";
import { loadAccountEmail, readAccountEmail } from "./account-email.ts";

const reply = (body: unknown, init: ResponseInit = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

describe("signed-in Guild account email", () => {
  it("accepts a plain address only", () => {
    expect(readAccountEmail("owner@example.com")).toBe("owner@example.com");
    for (const bad of ["", "owner", "a b@example.com", "x".repeat(255) + "@e.c", 42, null]) {
      expect(readAccountEmail(bad)).toBeUndefined();
    }
  });

  it("skips account lookup inside the Mac app", async () => {
    const request = vi.fn();
    expect(await loadAccountEmail({ guildApp: {} }, request)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it("reads the same-site account service in a hosted workspace", async () => {
    const request = vi.fn(async () => reply({ email: "web@example.com" }));
    expect(await loadAccountEmail({}, request)).toBe("web@example.com");
    expect(request).toHaveBeenCalledWith("/v1/session/email", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      cache: "no-store",
    });
  });

  it("stays empty without a Guild account service or session", async () => {
    for (const response of [
      reply({ error: "unauthenticated" }, { status: 401 }),
      reply("<!doctype html>", { headers: { "content-type": "text/html" } }),
      reply({ email: null }),
    ]) {
      expect(await loadAccountEmail({}, async () => response)).toBeUndefined();
    }
    expect(
      await loadAccountEmail({}, async () => {
        throw new Error("offline");
      }),
    ).toBeUndefined();
  });
});
