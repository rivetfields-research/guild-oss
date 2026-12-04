/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupSolid, mountSolid } from "../../test-helpers/mount-solid.ts";
import { waitForSolid } from "../../test-helpers/solid-settle.ts";
import { LocalSpeechSection } from "./local-speech-section.tsx";
import { readLocalSpeechState } from "./local-speech.ts";

afterEach(() => {
  cleanupSolid();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const NOT_SET_UP = {
  ready: false,
  whisper: false,
  model: false,
  installCommand: "brew install whisper-cpp",
  downloadSize: 487_614_201,
  download: { state: "idle" },
};

/** The Mac app's speech bridge, as workspace-preload.cjs passes it. */
function fakeBridge(initial: Record<string, unknown>) {
  let listener: ((state: unknown) => void) | undefined;
  let current: unknown = initial;
  const bridge = {
    state: vi.fn(async () => current),
    download: vi.fn(),
    cancel: vi.fn(),
    onChange: vi.fn((callback: (state: unknown) => void) => {
      listener = callback;
      return () => (listener = undefined);
    }),
  };
  return {
    bridge,
    push(state: Record<string, unknown>) {
      current = state;
      listener?.(state);
    },
    setNext(state: Record<string, unknown>) {
      current = state;
    },
  };
}

async function mount(bridge: ReturnType<typeof fakeBridge>["bridge"]) {
  const container = document.createElement("div");
  document.body.append(container);
  mountSolid(() => <LocalSpeechSection bridge={bridge} />, { container });
  await waitForSolid(() => expect(container.textContent).toContain("Speech-to-text on this Mac"));
  return container;
}

const buttons = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].map((button) => button.textContent?.trim());
const button = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)!;

describe("Settings → Voice: speech-to-text on this Mac", () => {
  it("shows nothing outside the Mac app", () => {
    const container = document.createElement("div");
    document.body.append(container);
    mountSolid(() => <LocalSpeechSection />, { container });
    expect(container.textContent).toBe("");
  });

  it("says it's ready when whisper.cpp and a model are there, with nothing to download", async () => {
    const { bridge } = fakeBridge({
      ...NOT_SET_UP,
      ready: true,
      whisper: true,
      model: true,
      modelName: "ggml-small.en.bin",
    });
    const container = await mount(bridge);
    await waitForSolid(() => expect(container.textContent).toContain("Ready"));
    expect(container.textContent).toContain("ggml-small.en.bin");
    expect(container.querySelector("button")).toBeNull();
    expect(bridge.download).not.toHaveBeenCalled();
  });

  it("gives the Homebrew command with a copy button, and checks again", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const fake = fakeBridge(NOT_SET_UP);
    const container = await mount(fake.bridge);
    await waitForSolid(() => expect(container.textContent).toContain("Not set up"));
    expect(container.textContent).toContain("It needs whisper.cpp and a speech model.");
    expect(container.querySelector("code")?.textContent).toBe("brew install whisper-cpp");
    button(container, "Copy").click();
    expect(writeText).toHaveBeenCalledWith("brew install whisper-cpp");
    await waitForSolid(() => expect(buttons(container)).toContain("Copied"));

    fake.setNext({ ...NOT_SET_UP, whisper: true });
    button(container, "Check again").click();
    await waitForSolid(() => expect(container.textContent).toContain("It needs a speech model."));
    expect(container.querySelector("code")).toBeNull();
    expect(fake.bridge.state).toHaveBeenCalledTimes(2);
  });

  it("downloads only on click, shows progress, and can cancel", async () => {
    const fake = fakeBridge({ ...NOT_SET_UP, whisper: true });
    const container = await mount(fake.bridge);
    await waitForSolid(() => expect(buttons(container)).toContain("Download 488 MB"));
    expect(container.textContent).toContain("Guild checks the file before using it.");
    expect(fake.bridge.download).not.toHaveBeenCalled();

    button(container, "Download 488 MB").click();
    expect(fake.bridge.download).toHaveBeenCalledOnce();
    fake.push({
      ...NOT_SET_UP,
      whisper: true,
      download: { state: "downloading", received: 122_000_000, total: 487_614_201 },
    });
    await waitForSolid(() =>
      expect(container.textContent).toContain("Downloading… 122 MB of 488 MB (25%)"),
    );
    expect(container.querySelector("progress")?.getAttribute("value")).toBe("25");
    expect(buttons(container)).not.toContain("Download 488 MB");

    button(container, "Cancel").click();
    expect(fake.bridge.cancel).toHaveBeenCalledOnce();
    fake.push({ ...NOT_SET_UP, whisper: true, download: { state: "cancelled" } });
    await waitForSolid(() => expect(container.textContent).toContain("Download cancelled."));
    expect(buttons(container)).toContain("Download 488 MB");
  });

  it("shows a failed check and offers to try again", async () => {
    const fake = fakeBridge({
      ...NOT_SET_UP,
      whisper: true,
      download: {
        state: "error",
        error: "The downloaded file didn't match the expected checksum.",
      },
    });
    const container = await mount(fake.bridge);
    await waitForSolid(() =>
      expect(container.textContent).toContain(
        "The downloaded file didn't match the expected checksum.",
      ),
    );
    button(container, "Try again (488 MB)").click();
    expect(fake.bridge.download).toHaveBeenCalledOnce();
  });

  it("turns ready when the download finishes", async () => {
    const fake = fakeBridge({ ...NOT_SET_UP, whisper: true });
    const container = await mount(fake.bridge);
    await waitForSolid(() => expect(container.textContent).toContain("Not set up"));
    fake.push({
      ...NOT_SET_UP,
      ready: true,
      whisper: true,
      model: true,
      modelName: "ggml-small.en.bin",
      download: { state: "done" },
    });
    await waitForSolid(() => expect(container.textContent).toContain("Ready"));
    expect(container.textContent).toContain("Guild uses it for Dictation and Talk.");
  });
});

describe("readLocalSpeechState", () => {
  it("rejects malformed answers and cleans odd fields", () => {
    expect(readLocalSpeechState(null)).toBeUndefined();
    expect(readLocalSpeechState({ whisper: "yes", model: true })).toBeUndefined();
    expect(
      readLocalSpeechState({
        ready: true,
        whisper: false,
        model: true,
        modelName: "../../etc/passwd",
        download: { state: "downloading", received: -1, total: "x" },
      }),
    ).toEqual({
      ready: false,
      whisper: false,
      model: true,
      installCommand: "brew install whisper-cpp",
      downloadSize: 0,
      download: { state: "downloading", received: 0, total: 0 },
    });
  });
});
