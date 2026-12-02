// @vitest-environment node
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readDurableComposerDraft,
  retireDurableComposerDraft,
  writeDurableComposerDraft,
} from "../../lib/chat/composer-draft-store.runtime.ts";
import { requestResult } from "../../lib/chat/control-ui-database.runtime.ts";
import { nextDraftRevision } from "../../lib/chat/outbox-store-draft-state.ts";
import { createTestGatewayClient } from "../../test-helpers/gateway-client.ts";
import { createStorageMock } from "../../test-helpers/storage.ts";
import { makeChatHost } from "./chat-host.test-support.ts";
import { clearSubmittedComposerState } from "./chat-send-composer.ts";
import { createState } from "./composer-persistence.test-support.ts";
import {
  ChatComposerPersistence,
  loadChatComposerState,
  persistChatComposerState,
} from "./composer-persistence.ts";

const selection = { value: "ship it", start: 5, end: 5 };
const scope = {
  gatewayOwner: "ws://gateway.test/control",
  recoveryScope: "credential",
  scopeKey: "chat:v3:agent:lily:main\u0000agent:lily",
};

async function fixture(message = selection.value) {
  const selected = message ? selection : { value: "", start: 0, end: 0 };
  const original = createState({ chatMessage: message });
  expect(persistChatComposerState(original)).toBe(true);
  const revision = loadChatComposerState(original, original.sessionKey).revisions.committed;
  await writeDurableComposerDraft(
    scope,
    { revision, text: message, attachments: [] },
    { expectedRevision: 0, writeId: "original" },
  );
  let active: typeof original | undefined = original;
  let connected = true;
  const persistence = new ChatComposerPersistence(() => active);
  persistence.start();
  const retain = vi.fn(() => false);
  const commit = persistence.captureDictationDraft(selected, () => connected, retain);
  if (!commit) {
    throw new Error("Expected an ordinary captured draft sink");
  }
  return {
    original,
    persistence,
    commit,
    retain,
    revision,
    disconnect: () => {
      connected = false;
    },
    depart: (next?: typeof original) => {
      persistence.stop();
      active = next;
      if (next) {
        persistence.start();
      }
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("sessionStorage", createStorageMock());
});
afterEach(async () => {
  await requestResult(indexedDB.deleteDatabase("openclaw-control-ui"));
  vi.unstubAllGlobals();
});

describe("original Chat draft after dictation teardown", () => {
  it("does not attach old speech to a new draft typed after Send consumed the original input", async () => {
    const h = await fixture("");
    h.depart();
    const client = createTestGatewayClient(async () => ({}));
    vi.spyOn(client, "recoveryScope", "get").mockReturnValue("credential");
    vi.spyOn(client, "recoveryScopeReady", "get").mockReturnValue(true);
    const host = makeChatHost({
      client,
      connected: true,
      sessionKey: h.original.sessionKey,
      settings: { lastActiveSessionKey: h.original.sessionKey, gatewayUrl: scope.gatewayOwner },
      chatMessage: "A later prompt to send",
      chatAttachments: [],
    });
    clearSubmittedComposerState(
      host,
      host.chatMessage,
      [],
      host.chatMentions,
      host.chatReplyTarget,
    );
    expect(host.chatMessage).toBe("");
    expect(
      persistChatComposerState(h.original, h.original.sessionKey, {
        draft: "A completely new intention",
      }),
    ).toBe(true);
    await h.commit("old recording words");
    expect(loadChatComposerState(h.original, h.original.sessionKey).snapshot?.draft).toBe(
      "A completely new intention",
    );
  });

  it("writes the final words once to the original conversation without changing the new draft", async () => {
    const h = await fixture();
    const other = createState({ sessionKey: "agent:lily:other", chatMessage: "Other draft" });
    h.depart(other);
    try {
      await h.commit("please");
      await h.commit("duplicate");
      expect(loadChatComposerState(h.original, h.original.sessionKey).snapshot?.draft).toBe(
        "ship please it",
      );
      expect(await readDurableComposerDraft(scope)).toMatchObject({
        status: "found",
        draft: { text: "ship please it" },
      });
      expect(other.chatMessage).toBe("Other draft");
    } finally {
      h.persistence.stop();
    }
  });

  it("appends to a newer original draft and preserves its reply metadata", async () => {
    const h = await fixture();
    h.depart();
    const replyTarget = { messageId: "reply", text: "quoted text" };
    const revision = nextDraftRevision(h.revision);
    expect(
      persistChatComposerState(h.original, h.original.sessionKey, {
        draft: "Newer edit",
        replyTarget,
        draftRevision: revision,
      }),
    ).toBe(true);
    await writeDurableComposerDraft(
      scope,
      { revision, text: "Newer edit", replyTarget, attachments: [] },
      { expectedRevision: h.revision, expectedWriteId: "original", writeId: "newer" },
    );
    await h.commit("spoken words");
    expect(loadChatComposerState(h.original, h.original.sessionKey).snapshot).toMatchObject({
      draft: "Newer edit spoken words",
      replyTarget,
    });
    expect(await readDurableComposerDraft(scope)).toMatchObject({
      status: "found",
      draft: { text: "Newer edit spoken words", replyTarget },
    });
  });

  it("does not resurrect an original draft explicitly cleared after capture", async () => {
    const h = await fixture();
    h.depart();
    expect(
      persistChatComposerState(h.original, h.original.sessionKey, {
        draft: "",
        draftRevision: nextDraftRevision(h.revision),
      }),
    ).toBe(true);
    await h.commit("discarded speech");
    expect(loadChatComposerState(h.original, h.original.sessionKey).snapshot).toBeNull();
    expect(h.retain).not.toHaveBeenCalled();
  });

  it("discards after its authenticated connection is lost", async () => {
    const h = await fixture();
    h.depart();
    h.disconnect();
    await h.commit("discarded speech");
    expect(loadChatComposerState(h.original, h.original.sessionKey).snapshot?.draft).toBe(
      "ship it",
    );
    expect(h.retain).not.toHaveBeenCalled();
  });

  it("rejects a failed original-draft write so the detached controller can report it", async () => {
    const h = await fixture();
    h.depart();
    vi.spyOn(sessionStorage, "setItem").mockImplementation(() => {
      throw new Error("Synthetic browser storage failure");
    });
    await expect(h.commit("spoken words")).rejects.toThrow("Could not store the previous draft");
    expect(loadChatComposerState(h.original, h.original.sessionKey).snapshot?.draft).toBe(
      "ship it",
    );
  });

  it("does not provide a departed private draft sink or persist its input", async () => {
    const state = createState({ chatMessage: selection.value, selectedChatSessionIncognito: true });
    let active: typeof state | undefined = state;
    const persistence = new ChatComposerPersistence(() => active);
    persistence.start();
    const retain = vi.fn(() => false);
    const commit = persistence.captureDictationDraft(selection, () => true, retain);
    persistence.stop();
    active = undefined;
    expect(commit).toBeUndefined();
    expect(retain).not.toHaveBeenCalled();
    expect(await readDurableComposerDraft(scope)).toMatchObject({ status: "not-found" });
  });

  it("does not revive an initially empty draft after a newer edit and clear", async () => {
    const h = await fixture("");
    h.depart();
    const editedRevision = nextDraftRevision(h.revision);
    expect(
      persistChatComposerState(h.original, h.original.sessionKey, {
        draft: "newer typed text",
        draftRevision: editedRevision,
      }),
    ).toBe(true);
    expect(
      persistChatComposerState(h.original, h.original.sessionKey, {
        draft: "",
        draftRevision: nextDraftRevision(editedRevision),
      }),
    ).toBe(true);
    await h.commit("discarded old speech");
    expect(loadChatComposerState(h.original, h.original.sessionKey).snapshot).toBeNull();
    expect(h.retain).not.toHaveBeenCalled();
  });

  it("writes a new recording over a pre-existing durable clear fence using its actual identity", async () => {
    const retired = await retireDurableComposerDraft(scope, 1);
    if (retired.status !== "persisted") {
      throw new Error("Expected a clear fence");
    }
    const state = createState();
    expect(
      persistChatComposerState(state, state.sessionKey, {
        draftRevision: nextDraftRevision(retired.revision ?? 1),
      }),
    ).toBe(true);
    let active: typeof state | undefined = state;
    const persistence = new ChatComposerPersistence(() => active);
    persistence.start();
    const commit = persistence.captureDictationDraft(
      { value: "", start: 0, end: 0 },
      () => true,
      () => false,
    )!;
    persistence.stop();
    active = undefined;
    await commit("new spoken draft");
    expect(await readDurableComposerDraft(scope)).toMatchObject({
      status: "found",
      draft: { text: "new spoken draft" },
    });
  });

  it("allows a new recording started after a previous input was sent and cleared", async () => {
    const h = await fixture("");
    h.depart();
    const client = createTestGatewayClient(async () => ({}));
    vi.spyOn(client, "recoveryScope", "get").mockReturnValue("credential");
    vi.spyOn(client, "recoveryScopeReady", "get").mockReturnValue(true);
    const host = makeChatHost({
      client,
      connected: true,
      sessionKey: h.original.sessionKey,
      settings: { lastActiveSessionKey: h.original.sessionKey, gatewayUrl: scope.gatewayOwner },
      chatMessage: "Consumed earlier input",
      chatAttachments: [],
    });
    clearSubmittedComposerState(
      host,
      host.chatMessage,
      [],
      host.chatMentions,
      host.chatReplyTarget,
    );
    const retired = await retireDurableComposerDraft(scope, nextDraftRevision(h.revision));
    if (retired.status !== "persisted") {
      throw new Error("Expected the prior durable input to clear");
    }
    expect(
      persistChatComposerState(h.original, h.original.sessionKey, {
        draft: "",
        draftRevision: nextDraftRevision(retired.revision),
      }),
    ).toBe(true);
    let visible: typeof h.original | undefined = h.original;
    const next = new ChatComposerPersistence(() => visible);
    next.start();
    const commit = next.captureDictationDraft(
      { value: "", start: 0, end: 0 },
      () => true,
      () => false,
    );
    expect(commit).toBeTypeOf("function");
    next.stop();
    visible = undefined;
    await commit?.("New recording words");
    expect(await readDurableComposerDraft(scope)).toMatchObject({
      status: "found",
      draft: { text: "New recording words" },
    });
  });
});
