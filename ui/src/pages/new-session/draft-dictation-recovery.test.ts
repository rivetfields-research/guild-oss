// @vitest-environment jsdom
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAttachment, HumanMention } from "../../lib/chat/chat-types.ts";
import {
  readDurableComposerDraft,
  retireDurableComposerDraft,
  writeDurableComposerDraft,
} from "../../lib/chat/composer-draft-store.runtime.ts";
import { requestResult } from "../../lib/chat/control-ui-database.runtime.ts";
import { storageTargetForGateway } from "../../lib/chat/outbox-store.ts";
import type { DraftGatewayState } from "./draft-gateway-state.ts";
import { NewSessionDraftPersistence } from "./draft-persistence.ts";
import type { DraftPlaceState } from "./draft-place-state.ts";
import { DraftSubmissionFlow } from "./draft-submission-flow.ts";

const gatewayUrl = "ws://dictation-recovery.test";
const scope = {
  gatewayOwner: storageTargetForGateway(gatewayUrl).gatewayOwner,
  recoveryScope: "principal-a",
  scopeKey: "agent:original",
};
const selection = { value: "ship it", start: 5, end: 5 };

function fixture(message = selection.value) {
  let state = {
    message,
    mentions: [] as readonly HumanMention[],
    attachments: [] as ChatAttachment[],
    incognito: false,
    acceptsDictation: true,
  };
  const errors = vi.fn();
  const applied = vi.fn();
  const persistence = new NewSessionDraftPersistence(
    () => state,
    (next, attachments, _reset, mentions) => {
      state = { ...state, message: next, attachments, mentions: mentions ?? [] };
      applied();
    },
    errors,
  );
  persistence.setOwner(gatewayUrl, scope.recoveryScope);
  persistence.selectRoute(scope.scopeKey);
  return { persistence, errors, applied, read: () => state };
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});
afterEach(async () => {
  await requestResult(indexedDB.deleteDatabase("openclaw-control-ui"));
  vi.unstubAllGlobals();
});

describe("departed New Session dictation", () => {
  it("keeps a new recording when an older departed submission ACK arrives", async () => {
    const createFlow = () => {
      const flow = new DraftSubmissionFlow(
        {} as DraftGatewayState,
        {} as DraftPlaceState,
        () => ({ context: undefined, data: undefined, isConnected: false }),
        { requestUpdate: vi.fn(), closeTransientUi: vi.fn() },
      );
      flow.draftPersistence.setOwner(gatewayUrl, scope.recoveryScope);
      flow.draftPersistence.selectRoute(scope.scopeKey);
      flow.draftPersistence.connect();
      return flow;
    };
    const departed = createFlow();
    departed.setMessage("old submitted text");
    const submitted = departed.draftPersistence.captureSubmission();
    await Promise.all(submitted.mutation.writes);
    departed.draftPersistence.disconnect();
    const returned = createFlow();
    returned.setMessage("new draft");
    returned.draftPersistence.persistNow();
    const commit = returned.draftPersistence.captureDictationDraft(
      { value: "new draft", start: 9, end: 9 },
      () => true,
    )!;
    try {
      await departed.draftPersistence.clearSubmittedDraft(submitted, () =>
        departed.restoreMessage(""),
      );
      await commit("new recording");
      expect(returned.message).toBe("new draft new recording");
    } finally {
      returned.draftPersistence.disconnect();
    }
  });
  it.each([
    { initial: "", action: "clear" },
    { initial: selection.value, action: "clear" },
    { initial: "", action: "submit" },
    { initial: selection.value, action: "submit" },
  ])(
    "retires old speech after $action then new typing (initial: '$initial')",
    async ({ initial, action }) => {
      const departed = fixture(initial);
      const commit = departed.persistence.captureDictationDraft(
        { value: initial, start: initial.length, end: initial.length },
        () => true,
      )!;
      departed.persistence.selectRoute("agent:other");
      const flow = new DraftSubmissionFlow(
        {} as DraftGatewayState,
        {} as DraftPlaceState,
        () => ({ context: undefined, data: undefined, isConnected: false }),
        { requestUpdate: vi.fn(), closeTransientUi: vi.fn() },
      );
      flow.draftPersistence.setOwner(gatewayUrl, scope.recoveryScope);
      flow.draftPersistence.selectRoute(scope.scopeKey);
      flow.draftPersistence.connect();
      try {
        flow.setMessage("newer edit");
        if (action === "clear") {
          flow.setMessage("");
        } else {
          const submitted = flow.draftPersistence.captureSubmission();
          await flow.draftPersistence.clearSubmittedDraft(submitted, () => flow.restoreMessage(""));
        }
        flow.setMessage("replacement draft");
        await commit("must not return");
        expect(flow.message).toBe("replacement draft");
      } finally {
        flow.draftPersistence.disconnect();
        departed.persistence.disconnect();
      }
    },
  );
  it("keeps the final words and original caret in the departed draft exactly once", async () => {
    const { persistence, read, errors } = fixture();
    await writeDurableComposerDraft(
      scope,
      { revision: 1, text: selection.value, attachments: [] },
      { expectedRevision: 0, writeId: "original" },
    );
    const commit = persistence.captureDictationDraft(selection, () => true)!;
    persistence.selectRoute("agent:other");
    persistence.disconnect();
    await commit("please");
    await commit("duplicate");

    expect(await readDurableComposerDraft(scope)).toMatchObject({
      status: "found",
      draft: { text: "ship please it" },
    });
    expect(await readDurableComposerDraft({ ...scope, scopeKey: "agent:other" })).toMatchObject({
      status: "not-found",
    });
    expect(read().message).toBe(selection.value);
    expect(errors).not.toHaveBeenCalled();
  });

  it("appends to a newer original draft without replacing its text or metadata", async () => {
    const { persistence } = fixture();
    await writeDurableComposerDraft(
      scope,
      { revision: 1, text: selection.value, attachments: [] },
      { expectedRevision: 0, writeId: "original" },
    );
    const commit = persistence.captureDictationDraft(selection, () => true)!;
    persistence.selectRoute("agent:other");
    const modelSelection = {
      agentId: "main",
      model: "fixture/model",
      thinkingLevel: "low",
    } as const;
    await writeDurableComposerDraft(
      scope,
      { revision: 2, text: "newer edit", attachments: [], modelSelection },
      { expectedRevision: 1, expectedWriteId: "original", writeId: "newer" },
    );
    await commit("spoken words");
    expect(await readDurableComposerDraft(scope)).toMatchObject({
      status: "found",
      draft: { text: "newer edit spoken words", modelSelection },
    });
    persistence.disconnect();
  });

  it("updates an original draft reopened before finalization without writing the departed view", async () => {
    const departed = fixture();
    const commit = departed.persistence.captureDictationDraft(selection, () => true)!;
    departed.persistence.selectRoute("agent:other");
    const returned = fixture("newer visible edit");
    returned.persistence.connect();
    try {
      await commit("spoken words");
      expect(returned.read().message).toBe("newer visible edit spoken words");
      expect(departed.read().message).toBe(selection.value);
      expect(await readDurableComposerDraft(scope)).toMatchObject({
        status: "found",
        draft: { text: "newer visible edit spoken words" },
      });
    } finally {
      returned.persistence.disconnect();
      departed.persistence.disconnect();
    }
  });

  it.each(["retired", "account", "connection"])(
    "does not revive a draft after %s replacement",
    async (change) => {
      const { persistence } = fixture();
      await writeDurableComposerDraft(
        scope,
        { revision: 1, text: selection.value, attachments: [] },
        { expectedRevision: 0, writeId: "original" },
      );
      let connected = true;
      const commit = persistence.captureDictationDraft(selection, () => connected)!;
      if (change === "retired") {
        await retireDurableComposerDraft(scope);
      } else if (change === "account") {
        persistence.setOwner(gatewayUrl, "principal-b");
      } else {
        connected = false;
      }
      await commit("must not return");
      expect(await readDurableComposerDraft(scope)).toMatchObject(
        change === "retired"
          ? { status: "not-found" }
          : { status: "found", draft: { text: selection.value } },
      );
      persistence.disconnect();
    },
  );

  it.each([
    { initial: "", action: "clear" },
    { initial: selection.value, action: "clear" },
    { initial: "", action: "submit" },
    { initial: selection.value, action: "submit" },
  ])(
    "does not restore speech after a returned draft $action (initial: '$initial')",
    async ({ initial, action }) => {
      const departed = fixture(initial);
      const commit = departed.persistence.captureDictationDraft(
        { value: initial, start: initial.length, end: initial.length },
        () => true,
      )!;
      departed.persistence.selectRoute("agent:other");
      const returned = fixture(initial);
      returned.persistence.connect();
      try {
        returned.read().message = "newer edit";
        returned.persistence.noteUserMutation();
        if (action === "clear") {
          returned.read().message = "";
          returned.persistence.noteUserMutation({ inputCleared: true });
          returned.persistence.persistNow();
        } else {
          const submitted = returned.persistence.captureSubmission();
          await returned.persistence.clearSubmittedDraft(submitted, () => {
            returned.read().message = "";
          });
        }
        await commit("must not return");
        expect(returned.read().message).toBe("");
        expect(await readDurableComposerDraft(scope)).toMatchObject({ status: "not-found" });
      } finally {
        returned.persistence.disconnect();
        departed.persistence.disconnect();
      }
    },
  );

  it.each([false, true])("respects an empty model draft's clear intent (%s)", async (cleared) => {
    const { persistence, applied } = fixture("");
    const modelSelection = {
      agentId: "main",
      model: "fixture/model",
      thinkingLevel: "low",
    } as const;
    await writeDurableComposerDraft(
      scope,
      { revision: 1, text: "", attachments: [], modelSelection },
      { expectedRevision: 0, writeId: "empty-original" },
    );
    persistence.activateRoute(scope.scopeKey);
    await vi.waitFor(() => expect(applied).toHaveBeenCalled());
    const commit = persistence.captureDictationDraft({ value: "", start: 0, end: 0 }, () => true)!;
    persistence.selectRoute("agent:other");
    if (cleared) {
      await writeDurableComposerDraft(
        scope,
        { revision: 2, text: "", attachments: [], modelSelection },
        { expectedRevision: 1, expectedWriteId: "empty-original", writeId: "newer-clear" },
      );
    }
    await commit("spoken words");
    expect(await readDurableComposerDraft(scope)).toMatchObject({
      status: "found",
      draft: { text: cleared ? "" : "spoken words", modelSelection },
    });
    persistence.disconnect();
  });

  it("keeps a recording that began after clearing the original draft", async () => {
    const owner = fixture();
    owner.persistence.connect();
    owner.read().message = "";
    owner.persistence.noteUserMutation({ inputCleared: true });
    owner.persistence.persistNow();
    const commit = owner.persistence.captureDictationDraft(
      { value: "", start: 0, end: 0 },
      () => true,
    )!;
    owner.persistence.selectRoute("agent:other");
    owner.persistence.noteDraftReplaced();
    owner.persistence.selectRoute(scope.scopeKey);
    owner.persistence.noteDraftReplaced();
    try {
      await commit("new recording");
      expect(owner.read().message).toBe("new recording");
      expect(await readDurableComposerDraft(scope)).toMatchObject({
        status: "found",
        draft: { text: "new recording" },
      });
    } finally {
      owner.persistence.disconnect();
    }
  });

  it("reports a detached storage failure instead of claiming insertion succeeded", async () => {
    const { persistence, errors } = fixture();
    await writeDurableComposerDraft(
      scope,
      { revision: 1, text: selection.value, attachments: [] },
      { expectedRevision: 0, writeId: "original" },
    );
    const commit = persistence.captureDictationDraft(selection, () => true)!;
    persistence.selectRoute("agent:other");
    const failedPut = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new Error("synthetic storage unavailable");
    });
    try {
      await expect(commit("unsaved words")).rejects.toThrow("Dictation failed.");
      expect(errors).toHaveBeenCalledOnce();
      expect(await readDurableComposerDraft(scope)).toMatchObject({
        status: "found",
        draft: { text: selection.value },
      });
    } finally {
      failedPut.mockRestore();
      persistence.disconnect();
    }
  });
});
