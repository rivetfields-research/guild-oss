import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { localTranscription } from "./engine-setup.mjs";
import {
  createSpeechDownloads,
  downloadSpeechModel,
  findWhisperCli,
  guildSpeechDir,
  SPEECH_MODEL,
  speechStatus,
  WHISPER_INSTALL_COMMAND,
} from "./local-speech.mjs";

// Tests never touch the network: every download goes through a stand-in fetch serving these bytes.
const BYTES = Buffer.from("not really a whisper model, but the right shape for a test\n".repeat(50));
const TEST_MODEL = Object.freeze({
  name: "ggml-small.en.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin",
  sha256: createHash("sha256").update(BYTES).digest("hex"),
  size: BYTES.length,
});

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "guild-speech-"));
}

/** A fetch that serves `bytes` as a web stream in small chunks, and records what it was asked. */
function fakeFetch(bytes = BYTES, { status = 200, chunk = 97, beforeChunk } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    let at = 0;
    let index = 0;
    const body = new ReadableStream({
      async pull(controller) {
        await beforeChunk?.(index++);
        if (at >= bytes.length) return controller.close();
        controller.enqueue(new Uint8Array(bytes.subarray(at, at + chunk)));
        at += chunk;
      },
    });
    return { ok: status >= 200 && status < 300, status, body };
  };
  return { fetchImpl, calls };
}

const plenty = async () => 1e12;
const tick = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

test("the pinned model is whisper.cpp's small.en from the official Hugging Face URL", () => {
  assert.equal(SPEECH_MODEL.url, "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin");
  assert.match(SPEECH_MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.equal(SPEECH_MODEL.sha256, "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d");
  assert.equal(SPEECH_MODEL.size, 487_614_201);
});

test("a verified download lands in Guild's folder, with progress", async () => {
  const dir = path.join(tempDir(), "speech");
  const { fetchImpl, calls } = fakeFetch();
  const progress = [];
  const file = await downloadSpeechModel({
    dir,
    model: TEST_MODEL,
    fetchImpl,
    freeBytes: plenty,
    onProgress: (step) => progress.push(step),
  });
  assert.equal(file, path.join(dir, "ggml-small.en.bin"));
  assert.deepEqual(readFileSync(file), BYTES);
  assert.deepEqual(readdirSync(dir), ["ggml-small.en.bin"]);
  assert.equal(calls[0].url, TEST_MODEL.url);
  assert.deepEqual(progress[0], { received: 0, total: BYTES.length });
  assert.deepEqual(progress.at(-1), { received: BYTES.length, total: BYTES.length });
  assert.ok(progress.length > 3);
});

test("a file with the wrong checksum is deleted, never used", async () => {
  const dir = tempDir();
  const tampered = Buffer.from(BYTES);
  tampered[10] ^= 1;
  await assert.rejects(
    downloadSpeechModel({ dir, model: TEST_MODEL, fetchImpl: fakeFetch(tampered).fetchImpl, freeBytes: plenty }),
    { code: "checksum" },
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("short, oversized and failed downloads leave nothing behind", async () => {
  const dir = tempDir();
  for (const [bytes, options, code] of [
    [BYTES.subarray(0, 500), {}, "size"],
    [Buffer.concat([BYTES, Buffer.from("extra")]), {}, "size"],
    [BYTES, { status: 404 }, "http"],
    [BYTES, { beforeChunk: (index) => { if (index === 3) throw new Error("connection reset"); } }, "http"],
  ]) {
    await assert.rejects(
      downloadSpeechModel({ dir, model: TEST_MODEL, fetchImpl: fakeFetch(bytes, options).fetchImpl, freeBytes: plenty }),
      { code },
    );
    assert.deepEqual(readdirSync(dir), []);
  }
});

test("a partial file left by an earlier run is cleared before a new download", async () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "ggml-small.en.bin.part"), "left over from a crash");
  await downloadSpeechModel({ dir, model: TEST_MODEL, fetchImpl: fakeFetch().fetchImpl, freeBytes: plenty });
  assert.deepEqual(readdirSync(dir), ["ggml-small.en.bin"]);
});

test("cancelling stops the download and deletes the partial file", async () => {
  const dir = tempDir();
  const controller = new AbortController();
  const { fetchImpl } = fakeFetch(BYTES, {
    beforeChunk: (index) => {
      if (index === 5) controller.abort();
    },
  });
  await assert.rejects(
    downloadSpeechModel({ dir, model: TEST_MODEL, fetchImpl, signal: controller.signal, freeBytes: plenty }),
    { code: "aborted" },
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("a full disk is caught before anything downloads", async () => {
  const dir = tempDir();
  const { fetchImpl, calls } = fakeFetch();
  await assert.rejects(
    downloadSpeechModel({ dir, model: TEST_MODEL, fetchImpl, freeBytes: async () => 1000 }),
    { code: "space" },
  );
  assert.equal(calls.length, 0);
});

test("a folder Guild can't write to is reported as this Mac's problem, not the connection's", async () => {
  const blocker = path.join(tempDir(), "a-file");
  writeFileSync(blocker, "");
  const { fetchImpl, calls } = fakeFetch();
  await assert.rejects(
    downloadSpeechModel({ dir: path.join(blocker, "speech"), model: TEST_MODEL, fetchImpl, freeBytes: plenty }),
    { code: "disk" },
  );
  assert.equal(calls.length, 0);
});

test("whisper-cli is found where Homebrew puts it or on PATH", () => {
  const has = (files) => (file) => files.includes(file);
  assert.equal(findWhisperCli({ exists: has(["/opt/homebrew/bin/whisper-cli"]), env: {} }), "/opt/homebrew/bin/whisper-cli");
  assert.equal(
    findWhisperCli({ exists: has(["/Users/me/bin/whisper-cli"]), env: { PATH: "relative/bin:/usr/bin:/Users/me/bin" } }),
    "/Users/me/bin/whisper-cli",
  );
  // A relative PATH entry is never used.
  assert.equal(findWhisperCli({ exists: has(["relative/bin/whisper-cli"]), env: { PATH: "relative/bin" } }), undefined);
  assert.equal(findWhisperCli({ exists: () => false, env: { PATH: "/usr/bin" } }), undefined);
});

test("Guild's speech folder sits under Application Support/Guild, or the test data root", () => {
  assert.equal(guildSpeechDir({ env: {}, home: "/Users/me" }), "/Users/me/Library/Application Support/Guild/speech");
  assert.equal(guildSpeechDir({ env: { GUILD_DESKTOP_DATA_ROOT: "/tmp/root" }, home: "/Users/me" }), "/tmp/root/Guild/speech");
});

test("the Voice page status says what is missing", () => {
  const dir = "/Users/me/Library/Application Support/Guild/speech";
  const env = { PATH: "/usr/bin" };
  const status = (files, sizes = {}) =>
    speechStatus({
      env,
      home: "/Users/me",
      exists: (file) => files.includes(file),
      list: (folder) => files.filter((file) => path.dirname(file) === folder).map((file) => path.basename(file)),
      stat: (file) => {
        if (!(file in sizes)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
        return { size: sizes[file] };
      },
    });
  const nothing = status([]);
  assert.deepEqual(nothing, {
    ready: false,
    whisper: false,
    model: false,
    modelName: undefined,
    installCommand: WHISPER_INSTALL_COMMAND,
    downloadSize: SPEECH_MODEL.size,
  });
  assert.equal(WHISPER_INSTALL_COMMAND, "brew install whisper-cpp");
  const own = path.join(dir, "ggml-small.en.bin");
  assert.equal(status(["/opt/homebrew/bin/whisper-cli"], { [own]: 1000 }).model, false, "a short file is not a model");
  const ready = status(["/opt/homebrew/bin/whisper-cli"], { [own]: SPEECH_MODEL.size });
  assert.equal(ready.ready, true);
  assert.equal(ready.modelName, "ggml-small.en.bin");
  const homebrew = status(["/opt/homebrew/share/whisper-cpp/ggml-base.en.bin"]);
  assert.equal(homebrew.model, true);
  assert.equal(homebrew.whisper, false);
  assert.equal(homebrew.ready, false);
});

test("the engine's whisper.cpp setup reads Guild's own model folder", () => {
  const root = tempDir();
  const env = { GUILD_DESKTOP_DATA_ROOT: root };
  const dir = guildSpeechDir({ env });
  const files = new Set(["/opt/homebrew/bin/whisper-cli"]);
  const list = (folder) => (folder === dir ? ["ggml-small.en.bin", "ggml-small.en.bin.part"] : []);
  assert.deepEqual(localTranscription({ env, platform: "darwin", exists: (file) => files.has(file), list }), {
    type: "cli",
    command: "/opt/homebrew/bin/whisper-cli",
    args: ["-m", path.join(dir, "ggml-small.en.bin"), "-otxt", "-of", "{{OutputBase}}", "-nt", "{{AttachmentPath}}"],
    capabilities: ["audio"],
  });
  // A partial download alone is not a model.
  assert.equal(localTranscription({ env, exists: (file) => files.has(file), list: () => ["ggml-small.en.bin.part"] }), undefined);
  rmSync(root, { recursive: true, force: true });
});

test("one download at a time, with cancel and error states for the page", async () => {
  const seen = [];
  let finish;
  let calls = 0;
  const downloads = createSpeechDownloads({
    download: ({ signal, onProgress }) => {
      calls++;
      onProgress({ received: 10, total: 100 });
      return new Promise((resolve, reject) => {
        finish = resolve;
        signal.addEventListener("abort", () => reject(Object.assign(new Error("x"), { code: "aborted" })));
      });
    },
    onChange: (state) => seen.push(state.state),
    onDone: (file) => seen.push(`done:${file}`),
    now: () => 0,
  });
  assert.equal(downloads.start(), true);
  assert.equal(downloads.start(), false, "a second click does not start another download");
  assert.equal(calls, 1);
  downloads.cancel();
  await tick();
  assert.equal(downloads.state().state, "cancelled");

  assert.equal(downloads.start(), true);
  finish("/models/ggml-small.en.bin");
  await tick();
  assert.equal(downloads.state().state, "done");
  assert.ok(seen.includes("done:/models/ggml-small.en.bin"));

  const failing = createSpeechDownloads({
    download: async () => {
      throw Object.assign(new Error("The downloaded file didn't match the expected checksum."), { code: "checksum" });
    },
  });
  failing.start();
  await tick();
  assert.deepEqual(failing.state(), { state: "error", error: "The downloaded file didn't match the expected checksum." });
});
