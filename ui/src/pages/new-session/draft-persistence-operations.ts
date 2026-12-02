import { t } from "../../i18n/index.ts";
import type { DurableComposerDraftAttachment, HumanMention } from "../../lib/chat/chat-types.ts";
import type {
  DurableComposerDraftScope,
  DurableDraftModelSelection,
} from "../../lib/chat/composer-draft-store.runtime.ts";
import { updateHumanMentions } from "../../lib/chat/human-mentions.ts";
import {
  captureDraftInputLifetime,
  nextDraftRevision,
  retireDraftInput,
} from "../../lib/chat/outbox-store-draft-state.ts";
import {
  insertComposerDictation,
  type ComposerDictationSelection,
} from "../chat/composer-dictation-text.ts";
import {
  durableComposerScopeIdentity,
  writeDurableComposerSnapshot,
} from "../chat/durable-composer-persistence.ts";

const durableComposerStore = import("../../lib/chat/composer-draft-store.runtime.ts");

export function captureNewSessionDraftInput(scope: DurableComposerDraftScope): () => boolean {
  return captureDraftInputLifetime(globalThis, durableComposerScopeIdentity(scope), scope.scopeKey);
}

export function retireNewSessionDraftInput(
  scope: DurableComposerDraftScope | null,
  beforeRevision?: number,
): void {
  if (scope) {
    retireDraftInput(
      globalThis,
      durableComposerScopeIdentity(scope),
      scope.scopeKey,
      beforeRevision,
    );
  }
}

type CapturedDictationDraft = {
  scope: DurableComposerDraftScope;
  selection: ComposerDictationSelection;
  attachments: DurableComposerDraftAttachment[] | null;
  modelSelection?: DurableDraftModelSelection;
  mentions?: readonly HumanMention[];
  revision: number;
  knownWriteIds: ReadonlySet<string | undefined>;
  writeId: string;
};

export function insertCapturedDictation(
  selection: ComposerDictationSelection,
  value: string,
  transcript: string,
): string {
  return insertComposerDictation(
    value,
    transcript,
    value === selection.value ? selection.start : value.length,
    value === selection.value ? selection.end : value.length,
  ).value;
}

/** CAS the original durable draft; a newer edit contributes its own text and metadata. */
export async function persistDepartedNewSessionDictation(
  captured: CapturedDictationDraft,
  transcript: string,
  canCommit: () => boolean,
  onStorageError: () => void,
): Promise<{ revision: number; writeId?: string } | undefined> {
  const failStorage = () => {
    onStorageError();
    throw new Error(t("chat.composer.dictationFailed"));
  };
  const { readDurableComposerDraft, writeDurableComposerDraft } = await durableComposerStore;
  for (let attempt = 0; attempt < 3 && canCommit(); attempt += 1) {
    const stored = await readDurableComposerDraft(captured.scope);
    if (!canCommit()) {
      return undefined;
    }
    if (stored.status === "storage-failed") {
      return failStorage();
    }
    // A later clear/submission is an intentional retirement, including an
    // empty draft whose retained model metadata keeps its row active.
    if (
      stored.status === "not-found" &&
      stored.writeId &&
      !captured.knownWriteIds.has(stored.writeId)
    ) {
      return undefined;
    }
    const previous = stored.status === "found" ? stored.draft : undefined;
    if (!previous && captured.attachments === null) {
      return failStorage();
    }
    const storedRevision =
      stored.status === "found" ? stored.draft.revision : (stored.revision ?? 0);
    const storedWriteId = stored.status === "found" ? stored.draft.writeId : stored.writeId;
    if (
      previous &&
      !previous.text &&
      previous.revision > captured.revision &&
      !captured.knownWriteIds.has(previous.writeId)
    ) {
      return undefined;
    }
    const value = previous?.text ?? captured.selection.value;
    const text = insertCapturedDictation(captured.selection, value, transcript);
    const revision = nextDraftRevision(storedRevision);
    const result = await writeDurableComposerDraft(
      captured.scope,
      {
        ...(previous ?? {
          attachments: captured.attachments ?? [],
          ...(captured.modelSelection ? { modelSelection: captured.modelSelection } : {}),
        }),
        revision,
        text,
        mentions: updateHumanMentions(
          value,
          text,
          previous ? (previous.mentions ?? []) : (captured.mentions ?? []),
        ),
      },
      {
        expectedRevision: storedRevision,
        expectedWriteId: storedWriteId,
        writeId: captured.writeId,
      },
    );
    if (result.status === "conflict") {
      continue;
    }
    if (result.status !== "persisted") {
      return failStorage();
    }
    return { revision: result.revision ?? revision, writeId: result.writeId };
  }
  if (canCommit()) {
    failStorage();
  }
  return undefined;
}

/** Clear only writes admitted by the submitted draft, never a later edit. */
export async function retireSubmittedNewSessionDraft(
  scope: DurableComposerDraftScope,
  writeIds: ReadonlySet<string | undefined>,
  onStorageError: () => void,
): Promise<{ revision: number; writeId?: string } | undefined> {
  const { readDurableComposerDraft } = await durableComposerStore;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readDurableComposerDraft(scope);
    if (current.status === "storage-failed") {
      onStorageError();
      return undefined;
    }
    if (current.status !== "found" || !writeIds.has(current.draft.writeId)) {
      return undefined;
    }
    const revision = nextDraftRevision(current.draft.revision);
    const writeId = `clear:${revision}`;
    const { result } = await writeDurableComposerSnapshot({
      scope,
      expectedRevision: current.draft.revision,
      expectedWriteId: current.draft.writeId,
      revision,
      text: "",
      storedAttachments: [],
      writeId,
    });
    if (result.status === "persisted") {
      return { revision: result.revision ?? revision, writeId: result.writeId ?? writeId };
    }
    if (result.status === "storage-failed") {
      onStorageError();
      return undefined;
    }
  }
  return undefined;
}

export async function retireNewSessionScope(
  scope: DurableComposerDraftScope,
  minimumRevision: number,
  onStorageError: () => void,
): Promise<{ revision: number; writeId?: string } | undefined> {
  const { retireDurableComposerDraft } = await durableComposerStore;
  const result = await retireDurableComposerDraft(scope, minimumRevision);
  if (result.status === "storage-failed") {
    onStorageError();
  } else if (result.status === "persisted") {
    return { revision: result.revision ?? minimumRevision, writeId: result.writeId };
  }
  return undefined;
}
