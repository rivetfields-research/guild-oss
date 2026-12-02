// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferred } from "../../../../../test/helpers/promise.ts";
import { RealtimeDictationPcmInputPump } from "./audio.ts";

type CaptureMessage =
  | { type: "samples"; startFrame: number; samples: Float32Array }
  | { type: "drained" };

type WorkletFixture = {
  port: { onmessage: (event: { data: { type: string; stopFrame: number } }) => void };
  process: (inputs: Float32Array[][]) => boolean;
};

function createProcessorFixture(batchSize?: number) {
  const messages: CaptureMessage[] = [];
  let Processor:
    | (new (options?: { processorOptions: { batchSize: number } }) => WorkletFixture)
    | undefined;
  const globals = {
    currentFrame: 0,
    Float32Array,
    AudioWorkletProcessor: class {
      readonly port = {
        onmessage: () => {},
        postMessage: (message: CaptureMessage) => messages.push(message),
      };
    },
    registerProcessor: (_name: string, constructor: new () => WorkletFixture) => {
      Processor = constructor;
    },
  };
  // Execute the shipped standalone worklet, rather than a copy of its batching.
  runInNewContext(
    readFileSync(path.resolve("ui/src/pages/chat/talk/dictation-input.worklet.js"), "utf8"),
    globals,
  );
  if (!Processor) {
    throw new Error("Dictation worklet did not register");
  }
  const processor = new Processor(batchSize ? { processorOptions: { batchSize } } : undefined);
  return { processor, messages, globals };
}

class WorkletNodeFixture {
  static nodes: WorkletNodeFixture[] = [];
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
  onprocessorerror: (() => void) | null = null;
  readonly port: {
    onmessage: ((event: { data: CaptureMessage }) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  } = {
    onmessage: null,
    postMessage: vi.fn(),
    close: vi.fn(),
  };

  constructor() {
    WorkletNodeFixture.nodes.push(this);
  }

  emit(data: CaptureMessage) {
    this.port.onmessage?.({ data });
  }
}

function createPumpFixture(addModule: () => Promise<void> = vi.fn(async () => undefined)) {
  vi.stubGlobal("AudioWorkletNode", WorkletNodeFixture);
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const sink = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    currentTime: 0,
    sampleRate: 8000,
    audioWorklet: { addModule },
    createMediaStreamSource: () => source,
    createGain: () => sink,
    destination: {},
  };
  const onSamples = vi.fn();
  const onFailure = vi.fn();
  const pump = new RealtimeDictationPcmInputPump(onFailure);
  // SAFETY: Capture uses only the explicitly supplied Web Audio methods.
  const audioContext = context as unknown as AudioContext;
  // SAFETY: The fixture's media-source factory does not inspect a real stream.
  const media = {} as MediaStream;
  return {
    pump,
    context,
    onSamples,
    onFailure,
    source,
    sink,
    start: () => pump.start(media, audioContext, onSamples),
  };
}

afterEach(() => {
  WorkletNodeFixture.nodes.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("dictation input worklet", () => {
  it("uses shorter Voice batches without losing the final samples or changing dictation's default", () => {
    const voice = createProcessorFixture(1024);
    const dictation = createProcessorFixture();
    for (const fixture of [voice, dictation]) {
      for (let frame = 0; frame < 2176; frame += 128) {
        fixture.globals.currentFrame = frame;
        fixture.processor.process([
          [Float32Array.from({ length: 128 }, (_, index) => frame + index)],
        ]);
      }
    }
    expect(voice.messages.filter((message) => message.type === "samples")).toHaveLength(2);
    expect(dictation.messages).toHaveLength(0);
    for (const fixture of [voice, dictation]) {
      fixture.processor.port.onmessage({ data: { type: "finish", stopFrame: 2176 } });
      const samples = fixture.messages.flatMap((message) =>
        message.type === "samples" ? [...message.samples] : [],
      );
      expect(samples).toEqual(Array.from({ length: 2176 }, (_, index) => index));
      expect(fixture.messages.at(-1)).toEqual({ type: "drained" });
    }
  });

  it("flushes the final unfinished batch before acknowledging Stop", () => {
    const { processor, messages, globals } = createProcessorFixture();
    for (let frame = 0; frame < 4352; frame += 128) {
      globals.currentFrame = frame;
      processor.process([[Float32Array.from({ length: 128 }, (_, index) => frame + index)]]);
    }
    expect(messages).toHaveLength(1);
    expect(messages[0]?.type).toBe("samples");
    processor.port.onmessage({ data: { type: "finish", stopFrame: 4352 } });

    expect(messages.map((message) => message.type)).toEqual(["samples", "samples", "drained"]);
    const samples = messages.flatMap((message) =>
      message.type === "samples" ? [...message.samples] : [],
    );
    expect(samples).toEqual(Array.from({ length: 4352 }, (_, index) => index));
    expect(processor.process([[new Float32Array([999])]])).toBe(false);
    expect(messages).toHaveLength(3);
  });

  it("clips a queued final batch at the Stop frame without assuming a render-block size", () => {
    const { processor, messages, globals } = createProcessorFixture();
    globals.currentFrame = 100;
    processor.process([[new Float32Array([1, 2, 3, 4, 5])]]);
    processor.port.onmessage({ data: { type: "finish", stopFrame: 103 } });
    expect(messages).toEqual([
      { type: "samples", startFrame: 100, samples: new Float32Array([1, 2, 3]) },
      { type: "drained" },
    ]);
  });
});

describe("drainable dictation capture", () => {
  it("drains queued PCM through the timestamp cutoff before disconnecting", async () => {
    const { pump, context, onSamples, source, sink, start } = createPumpFixture();
    await start();
    const node = WorkletNodeFixture.nodes[0]!;
    expect(context.audioWorklet.addModule).toHaveBeenCalledWith(
      expect.stringContaining("dictation-input.worklet.js"),
    );
    expect(sink.gain.value).toBe(0);
    context.currentTime = 3 / 8000;
    const drained = pump.finish();
    expect(node.port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "finish", stopFrame: 3 });
    node.emit({ type: "samples", startFrame: 0, samples: new Float32Array([0, 1, -1, 0.5]) });
    node.emit({ type: "samples", startFrame: 4, samples: new Float32Array([0.8]) });
    expect(onSamples).toHaveBeenCalledExactlyOnceWith(new Float32Array([0, 1, -1]));
    expect(source.disconnect).not.toHaveBeenCalled();
    node.emit({ type: "drained" });
    await drained;
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(node.disconnect).toHaveBeenCalledOnce();
    expect(node.port.close).toHaveBeenCalledOnce();
  });

  it("cancels a pending module load and ignores its later completion", async () => {
    const loading = createDeferred();
    const { pump, start } = createPumpFixture(vi.fn(() => loading.promise));
    const starting = start();
    const failed = expect(starting).rejects.toMatchObject({ name: "AbortError" });
    pump.stop();
    await failed;
    loading.resolve();
    await Promise.resolve();
    expect(WorkletNodeFixture.nodes).toHaveLength(0);
  });

  it("bounds a worklet module that never loads", async () => {
    vi.useFakeTimers();
    const loading = createDeferred();
    const { start } = createPumpFixture(vi.fn(() => loading.promise));
    const failed = expect(start()).rejects.toThrow("load timed out");
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
    expect(WorkletNodeFixture.nodes).toHaveLength(0);
  });

  it.each(["cancel", "processor error", "timeout"])(
    "bounds a pending drain on %s",
    async (failure) => {
      vi.useFakeTimers();
      const { pump, start, onSamples, onFailure } = createPumpFixture();
      await start();
      const node = WorkletNodeFixture.nodes[0]!;
      const receive = node.port.onmessage;
      const drained = pump.finish();
      const failed = expect(drained).rejects.toBeInstanceOf(Error);
      if (failure === "cancel") {
        pump.stop();
      } else if (failure === "processor error") {
        node.onprocessorerror?.();
      } else {
        await vi.advanceTimersByTimeAsync(1_000);
      }
      await failed;
      receive?.({ data: { type: "samples", startFrame: 0, samples: new Float32Array([1]) } });
      expect(onSamples).not.toHaveBeenCalled();
      expect(onFailure).toHaveBeenCalledTimes(failure === "processor error" ? 1 : 0);
      expect(node.disconnect).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
