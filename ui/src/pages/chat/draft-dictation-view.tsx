import { createMemo } from "solid-js";
import {
  renderComposerDictationStatusSolid,
  renderComposerVoiceButtonSolid as ComposerVoiceButton,
  renderMicrophonePickerSolid as MicrophonePicker,
} from "./components/chat-composer-controls.tsx";
import type { DraftDictationControl } from "./draft-dictation-control.ts";

export function DraftDictationView(props: {
  control: DraftDictationControl;
  ownerKey: string;
  inputDeviceId?: string;
  renderRevision?: object;
}) {
  const presentation = createMemo(() => {
    void props.renderRevision;
    return props.control.prepare(props.ownerKey, props.inputDeviceId);
  });
  const microphonePicker = <MicrophonePicker {...presentation().voice.microphonePicker} />;
  return (
    <>
      <ComposerVoiceButton {...presentation().voice} microphonePicker={microphonePicker} />
    </>
  );
}

export function DraftDictationStatus(props: {
  control: DraftDictationControl;
  renderRevision?: object;
}) {
  const status = createMemo(() => {
    void props.renderRevision;
    return renderComposerDictationStatusSolid(props.control.controller);
  });
  return <>{status()}</>;
}
