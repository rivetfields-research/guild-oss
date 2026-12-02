import { vi } from "vitest";

type MockProcessor = {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
};

export const processors: MockProcessor[] = [];

class MockAudioWorkletNode {
  private readonly processor: MockProcessor;
  private frame = 0;
  readonly connect = vi.fn();
  readonly disconnect = vi.fn(() => {
    this.processor.onaudioprocess = null;
  });
  readonly port: {
    onmessage: ((event: MessageEvent) => void) | null;
    postMessage: (message: { type?: string; stopFrame?: number }) => void;
    start: () => void;
    close: () => void;
  } = {
    onmessage: null,
    postMessage: vi.fn((message: { type?: string; stopFrame?: number }) => {
      if (message.type === "finish") {
        queueMicrotask(() => {
          this.port.onmessage?.(new MessageEvent("message", { data: { type: "drained" } }));
        });
      }
    }),
    start: vi.fn(),
    close: vi.fn(),
  };

  constructor(context: MockAudioContext) {
    this.processor = {
      connect: this.connect,
      disconnect: this.disconnect,
      // Existing audio fixtures feed samples through this callback. Deliver them
      // over the worklet port so the production capture boundary stays exercised.
      onaudioprocess: (event) => {
        const samples = event.inputBuffer.getChannelData().slice();
        const startFrame = this.frame;
        this.frame += samples.length;
        context.currentTime = this.frame / context.sampleRate;
        this.port.onmessage?.(
          new MessageEvent("message", { data: { type: "samples", startFrame, samples } }),
        );
      },
    };
    processors.push(this.processor);
  }
}

export class MockAudioContext {
  readonly destination = {};
  readonly sampleRate = 8000;
  readonly close = vi.fn(async () => undefined);
  readonly audioWorklet = { addModule: vi.fn(async () => undefined) };
  currentTime = 0;

  constructor() {
    vi.stubGlobal("AudioWorkletNode", MockAudioWorkletNode);
  }

  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }

  createScriptProcessor() {
    const processor: MockProcessor = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      onaudioprocess: null,
    };
    processors.push(processor);
    return processor;
  }

  createGain() {
    return { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } };
  }

  createAnalyser() {
    return {
      fftSize: 0,
      smoothingTimeConstant: 0,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0),
    };
  }
}
