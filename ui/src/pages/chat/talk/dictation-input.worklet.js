/* global AudioWorkletProcessor, currentFrame, registerProcessor */

class DictationInputProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.samples = new Float32Array(options?.processorOptions?.batchSize ?? 4096);
    this.length = 0;
    this.startFrame = 0;
    this.finished = false;
    // The processor exclusively owns this port's one command callback.
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    this.port.onmessage = ({ data }) => {
      if (data.type !== "finish" || this.finished) {
        return;
      }
      this.flush(data.stopFrame);
      this.finished = true;
      // Port messages are ordered: the owner receives every preceding batch
      // before this acknowledgment, including the unfinished final batch.
      // MessagePort addresses its peer directly; it has no targetOrigin.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      this.port.postMessage({ type: "drained" });
    };
  }

  flush(stopFrame = Infinity) {
    const length = Math.min(this.length, Math.max(0, stopFrame - this.startFrame));
    if (length > 0) {
      const samples = this.samples.slice(0, length);
      this.port.postMessage({ type: "samples", startFrame: this.startFrame, samples }, [
        samples.buffer,
      ]);
    }
    this.length = 0;
  }

  process(inputs) {
    if (this.finished) {
      return false;
    }
    const channel = inputs[0]?.[0];
    if (!channel) {
      return true;
    }
    for (let offset = 0; offset < channel.length;) {
      if (this.length === 0) {
        this.startFrame = currentFrame + offset;
      }
      const length = Math.min(channel.length - offset, this.samples.length - this.length);
      this.samples.set(channel.subarray(offset, offset + length), this.length);
      this.length += length;
      offset += length;
      if (this.length === this.samples.length) {
        this.flush();
      }
    }
    return true;
  }
}

registerProcessor("openclaw-dictation-input", DictationInputProcessor);
