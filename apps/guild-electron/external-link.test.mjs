import assert from "node:assert/strict";
import { test } from "node:test";
import { externalLink } from "./external-link.mjs";

test("web links from a workspace open in the person's browser", () => {
  // A source link in a Chief or worker reply, as the chat renders it with target="_blank".
  assert.equal(externalLink("https://example.com/report?id=7#summary"), "https://example.com/report?id=7#summary");
  // Stripe's checkout (top-up) and customer portal ("Manage plan").
  assert.equal(externalLink("https://checkout.stripe.com/c/pay/cs_test_a1"), "https://checkout.stripe.com/c/pay/cs_test_a1");
  assert.equal(externalLink("https://billing.stripe.com/p/session/test_b2"), "https://billing.stripe.com/p/session/test_b2");
  // A worker's preview on this Mac.
  assert.equal(externalLink("http://localhost:5173/"), "http://localhost:5173/");
});

test("nothing but a plain web page ever leaves Guild", () => {
  for (const raw of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "guild-app://open",
    "guild://auth/return#attemptId=x",
    "x-apple.systempreferences:com.apple.preference.security",
    "data:text/html,<p>hi</p>",
    "https://user:secret@example.com/",
    "https://user@example.com/",
    "not a link",
    "",
    undefined,
  ]) {
    assert.equal(externalLink(raw), undefined, String(raw));
  }
});
