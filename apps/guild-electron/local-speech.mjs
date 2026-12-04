/**
 * Speech-to-text on this Mac, set up from Settings > Voice.
 *
 * Two parts make it work: the whisper.cpp command-line tool (`whisper-cli`) and a ggml speech
 * model. Guild finds `whisper-cli` where Homebrew puts it or on PATH; bundling it with the app
 * is a later change. The model Guild can download itself, only after the person asks for it,
 * into its own folder (~/Library/Application Support/Guild/speech), checked against a pinned
 * SHA-256 before it is moved into place. A file that fails the check, or a cancelled or broken
 * download, is deleted.
 */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, rename, rm, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * whisper.cpp's small English model from the official Hugging Face repository. The SHA-256 is
 * the file's Git LFS oid as Hugging Face reports it (api/models/ggerganov/whisper.cpp/tree/main,
 * and the X-Linked-ETag header of the download URL), at repository commit 5359861c.
 */
export const SPEECH_MODEL = Object.freeze({
  name: "ggml-small.en.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin",
  sha256: "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d",
  size: 487_614_201,
});

export const WHISPER_INSTALL_COMMAND = "brew install whisper-cpp";

/** Where Homebrew puts whisper-cli, checked before PATH. */
export const WHISPER_CLI_PATHS = ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli"];
/** Where Homebrew's whisper-cpp keeps models. */
export const HOMEBREW_MODEL_DIRS = ["/opt/homebrew/share/whisper-cpp", "/usr/local/share/whisper-cpp"];
export const MODEL_FILE = /^ggml-[\w.-]+\.bin$/;

/**
 * Guild's own speech folder. GUILD_DESKTOP_DATA_ROOT stands in for ~/Library/Application
 * Support in test runs, the same way the app's data folders do.
 */
export function guildSpeechDir({ env = process.env, home = os.homedir() } = {}) {
  const root = env.GUILD_DESKTOP_DATA_ROOT;
  const appData = root && path.isAbsolute(root) ? root : path.join(home, "Library", "Application Support");
  return path.join(appData, "Guild", "speech");
}

/** The whisper-cli to use: Homebrew's places first, then each absolute PATH entry. */
export function findWhisperCli({ exists = existsSync, env = process.env } = {}) {
  const fromPath = String(env.PATH ?? "")
    .split(path.delimiter)
    .filter((dir) => path.isAbsolute(dir))
    .map((dir) => path.join(dir, "whisper-cli"));
  return [...WHISPER_CLI_PATHS, ...fromPath].find((file) => {
    try {
      return exists(file);
    } catch {
      return false;
    }
  });
}

/** Guild's downloaded model, when it is there at its full size (the hash was checked on download). */
export function guildModelPath({ dir = guildSpeechDir(), stat = statSync, model = SPEECH_MODEL } = {}) {
  const file = path.join(dir, model.name);
  try {
    return stat(file).size === model.size ? file : undefined;
  } catch {
    return undefined;
  }
}

/** Every model file in the folders Guild reads, Homebrew's first. */
export function findModels({ dirs = [...HOMEBREW_MODEL_DIRS, guildSpeechDir()], list = readdirSync } = {}) {
  const found = [];
  for (const dir of dirs) {
    try {
      for (const name of list(dir)) if (MODEL_FILE.test(name)) found.push(path.join(dir, name));
    } catch {
      // A folder that is not there has no models.
    }
  }
  return found;
}

/** What Settings > Voice shows about speech-to-text on this Mac. */
export function speechStatus({ exists = existsSync, list = readdirSync, stat = statSync, env = process.env, home } = {}) {
  const dir = guildSpeechDir({ env, home });
  const whisper = findWhisperCli({ exists, env });
  const homebrew = findModels({ dirs: HOMEBREW_MODEL_DIRS, list });
  const own = guildModelPath({ dir, stat });
  const model = homebrew[0] ?? own;
  return {
    ready: Boolean(whisper && model),
    whisper: Boolean(whisper),
    model: Boolean(model),
    modelName: model ? path.basename(model) : undefined,
    installCommand: WHISPER_INSTALL_COMMAND,
    downloadSize: SPEECH_MODEL.size,
  };
}

/** The chunks of a response body (a web ReadableStream or a Node async iterable). */
async function* chunks(body) {
  if (typeof body?.getReader === "function") {
    const reader = body.getReader();
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          return;
        }
        yield value;
      }
    } finally {
      // Stopping early (a cancel or a bad size) closes the connection too.
      if (!finished) await reader.cancel().catch(() => {});
    }
  } else {
    yield* body;
  }
}

function speechError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Downloads the speech model into `dir`. The bytes go to `<name>.part` while being hashed;
 * only a file of the right size and SHA-256 is renamed into place. Any failure, including
 * `signal` aborting, deletes the partial file. Resolves to the model's path.
 *
 * Errors carry `code`: "space" (not enough free disk), "disk", "http", "size", "checksum", "aborted".
 */
export async function downloadSpeechModel({
  dir = guildSpeechDir(),
  model = SPEECH_MODEL,
  fetchImpl = globalThis.fetch,
  signal,
  onProgress = () => {},
  freeBytes = defaultFreeBytes,
} = {}) {
  const final = path.join(dir, model.name);
  const part = `${final}.part`;
  let out;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await rm(part, { force: true });
    // Room for the model plus some headroom, so a full disk fails before the download, not during it.
    const free = await freeBytes(dir).catch(() => undefined);
    if (typeof free === "number" && free < model.size + 256 * 1024 * 1024) {
      throw speechError("space", "Not enough free disk space for the speech model.");
    }
    signal?.throwIfAborted();
    const response = await fetchImpl(model.url, { signal, redirect: "follow" });
    if (!response?.ok || !response.body) {
      throw speechError("http", `The download failed (HTTP ${response?.status ?? "error"}).`);
    }
    const hash = createHash("sha256");
    out = createWriteStream(part, { mode: 0o600 });
    // A write error rejects these; `closed` is marked handled so an early error is not unhandled.
    const closed = once(out, "close");
    closed.catch(() => {});
    let received = 0;
    onProgress({ received, total: model.size });
    for await (const chunk of chunks(response.body)) {
      signal?.throwIfAborted();
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      received += bytes.length;
      if (received > model.size) throw speechError("size", "The download was larger than expected.");
      hash.update(bytes);
      if (!out.write(bytes)) await once(out, "drain");
      onProgress({ received, total: model.size });
    }
    out.end();
    await closed;
    signal?.throwIfAborted();
    if (received !== model.size) throw speechError("size", "The download stopped before it finished.");
    if (hash.digest("hex") !== model.sha256) {
      throw speechError("checksum", "The downloaded file didn't match the expected checksum.");
    }
    await rename(part, final);
    return final;
  } catch (error) {
    // Wait for the file to close (a pending open could otherwise recreate it after the delete).
    if (out && !out.closed) {
      const closing = once(out, "close").catch(() => {});
      out.destroy();
      await closing;
    }
    await rm(part, { force: true }).catch(() => {});
    if (signal?.aborted) throw speechError("aborted", "The download was cancelled.");
    if (["space", "http", "size", "checksum"].includes(error?.code)) throw error;
    // Node's file errors (EACCES, ENOSPC, ...) are about this Mac, not the connection.
    if (typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code)) {
      throw speechError("disk", "Guild couldn't save the speech model on this Mac.");
    }
    throw speechError("http", "The download failed. Check your connection and try again.");
  }
}

async function defaultFreeBytes(dir) {
  const stats = await statfs(dir);
  return Number(stats.bavail) * Number(stats.bsize);
}

/**
 * One download at a time, with a state the workspace window can show. `onChange` gets
 * `{ state, received?, total?, error? }` where state is idle, downloading, done, error or cancelled.
 */
export function createSpeechDownloads({ download = downloadSpeechModel, onChange = () => {}, onDone = () => {}, now = Date.now } = {}) {
  let current = { state: "idle" };
  let controller;
  let lastSent = 0;
  const set = (next) => {
    current = next;
    onChange(current);
  };
  return {
    state: () => current,
    start() {
      if (controller) return false;
      controller = new AbortController();
      const { signal } = controller;
      set({ state: "downloading", received: 0, total: SPEECH_MODEL.size });
      void download({
        signal,
        onProgress: ({ received, total }) => {
          // About four updates a second is enough for a progress bar.
          if (received !== total && now() - lastSent < 250) return;
          lastSent = now();
          set({ state: "downloading", received, total });
        },
      }).then(
        (file) => {
          controller = undefined;
          set({ state: "done" });
          onDone(file);
        },
        (error) => {
          controller = undefined;
          if (error?.code === "aborted") set({ state: "cancelled" });
          else set({ state: "error", error: error?.message ?? "The download failed." });
        },
      );
      return true;
    },
    cancel() {
      controller?.abort();
    },
  };
}
