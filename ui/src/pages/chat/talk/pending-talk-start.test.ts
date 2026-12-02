import { afterEach, describe, expect, it } from "vitest";
import {
  clearPendingTalkStart,
  requestTalkOnSessionStart,
  takePendingTalkStart,
} from "./pending-talk-start.ts";

afterEach(() => clearPendingTalkStart());

describe("Talk pressed on the new-session composer", () => {
  it("starts once, only in the session the Talk start created", () => {
    requestTalkOnSessionStart("agent:main:dashboard:abc", 1_000);
    expect(takePendingTalkStart("agent:main:other", 1_100)).toBe(false);
    expect(takePendingTalkStart("agent:main:dashboard:abc", 1_200)).toBe(true);
    expect(takePendingTalkStart("agent:main:dashboard:abc", 1_300)).toBe(false);
  });

  it("does nothing without a request, and expires after a minute", () => {
    expect(takePendingTalkStart("agent:main:dashboard:abc", 0)).toBe(false);
    requestTalkOnSessionStart("agent:main:dashboard:abc", 0);
    expect(takePendingTalkStart("agent:main:dashboard:abc", 60_001)).toBe(false);
  });
});
