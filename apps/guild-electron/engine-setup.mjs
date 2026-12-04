/**
 * "On your device" for anyone: the engine Guild carries inside the app, set up on this Mac.
 *
 * Layout, all under ~/Library/Application Support/Guild (private to the user):
 *   engine/<version>/     a copy of Guild.app/Contents/Resources/engine (Node.js + openclaw)
 *   state/                the engine's state folder (0700): config, sign-ins, sessions, logs
 *   state/openclaw.json   the engine's config: loopback only, a random token, Chief of Staff
 *   workspace/            Chief of Staff's files
 *   start.sh              the launcher the app runs when the engine is down
 *
 * The app's existing pointer file (guild-desktop/local-workspace.json) then points at this
 * config and launcher, so everything after setup is the same path an owner's hand-made setup
 * takes. A pointer that already exists is never touched: it is someone's own setup.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { platformFeatures } from "./platform.mjs";
import { findWhisperCli, guildSpeechDir, HOMEBREW_MODEL_DIRS, MODEL_FILE } from "./local-speech.mjs";

const versionShape = /^[A-Za-z0-9._-]{1,80}$/;

/** Where the engine Guild sets up lives. `appData` is ~/Library/Application Support. */
export function managedPaths(appData) {
  const root = path.join(appData, "Guild");
  const state = path.join(root, "state");
  return {
    root,
    engines: path.join(root, "engine"),
    state,
    configPath: path.join(state, "openclaw.json"),
    installed: path.join(state, "guild-engine.json"),
    pidFile: path.join(state, "gateway.pid"),
    logDir: path.join(state, "logs"),
    workspace: path.join(root, "workspace"),
    launcher: path.join(root, "start.sh"),
  };
}

/** The engine this copy of the app carries, or undefined when none has been staged. */
export function readBundledEngine(resourcesPath) {
  const dir = path.join(resourcesPath, "engine");
  try {
    const info = JSON.parse(readFileSync(path.join(dir, "version.json"), "utf8"));
    if (!versionShape.test(info?.version ?? "")) return undefined;
    if (typeof info.entry !== "string" || typeof info.nodePath !== "string") return undefined;
    if (!existsSync(path.join(dir, info.entry)) || !existsSync(path.join(dir, info.nodePath))) return undefined;
    return { dir, version: info.version, entry: info.entry, nodePath: info.nodePath };
  } catch {
    return undefined;
  }
}

/** True when the pointer is the one Guild wrote for its own engine (not someone's own setup). */
export function isManagedPointer(pointer, paths) {
  return Boolean(pointer) && pointer.configPath === paths.configPath && pointer.start === paths.launcher;
}

/** The engine version installed on this Mac, if Guild set one up. */
export function readInstalledEngine(paths) {
  try {
    const info = JSON.parse(readFileSync(paths.installed, "utf8"));
    if (!versionShape.test(info?.version ?? "")) return undefined;
    const dir = path.join(paths.engines, info.version);
    if (path.dirname(dir) !== paths.engines) return undefined;
    return { version: info.version, dir, entry: info.entry, nodePath: info.nodePath };
  } catch {
    return undefined;
  }
}

function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

function writePrivate(file, text, mode = 0o600) {
  const temporary = file + ".new";
  writeFileSync(temporary, text, { mode });
  chmodSync(temporary, mode);
  renameSync(temporary, file);
}

/** Voice plugins a previous Guild build could have blocked in a managed config. */
function bundledVoicePluginIds(installed) {
  if (!installed) return [];
  const extensions = path.join(path.dirname(path.join(installed.dir, installed.entry)), "dist", "extensions");
  if (!existsSync(extensions)) return [];
  const voiceContracts = ["speechProviders", "realtimeVoiceProviders", "realtimeTranscriptionProviders"];
  return readdirSync(extensions).flatMap((directory) => {
    try {
      const file = path.join(extensions, directory, "openclaw.plugin.json");
      const { id, contracts } = JSON.parse(readFileSync(file, "utf8"));
      return id && voiceContracts.some((kind) => contracts?.[kind]?.length) ? [id] : [];
    } catch {
      return [];
    }
  });
}

/** Copies the bundled engine to engine/<version>. A finished copy is reused as is. */
export async function copyEngine(bundle, paths, { copy = dittoCopy } = {}) {
  if (!versionShape.test(bundle.version)) throw new Error("Unexpected engine version");
  privateDir(paths.root);
  privateDir(paths.engines);
  const target = path.join(paths.engines, bundle.version);
  const done = path.join(target, ".complete");
  if (existsSync(done)) return target;
  const temporary = target + ".partial";
  rmSync(temporary, { recursive: true, force: true });
  rmSync(target, { recursive: true, force: true });
  await copy(bundle.dir, temporary);
  writeFileSync(path.join(temporary, ".complete"), bundle.version + "\n", { mode: 0o600 });
  renameSync(temporary, target);
  return target;
}

async function dittoCopy(from, to) {
  const copy = (...flags) => new Promise((resolve, reject) =>
    execFile("/usr/bin/ditto", ["--noqtn", ...flags, from, to], (error) => (error ? reject(error) : resolve())),
  );
  try {
    await copy("--clone");
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    // ditto merges directories. Discard any partial clone before retrying the ordinary copy.
    await rm(to, { recursive: true, force: true });
    await copy();
  }
}

/** Removes engine copies other than `keep` (only folders whose names look like versions). */
export async function removeOldEngines(paths, keep) {
  let entries = [];
  try {
    entries = readdirSync(paths.engines, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keep) continue;
    if (!versionShape.test(entry.name.replace(/\.partial$/, ""))) continue;
    await rm(path.join(paths.engines, entry.name), { recursive: true, force: true });
  }
}

/** Chief of Staff's face before it wore its captain's cap (Guild for Mac 0.6.15 and earlier). */
const PLAIN_CHIEF_AVATAR =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciCiAgICBjbGFzcz0iaWRlbnRpdHktYXZhdGFyX19hZ2VudC1mYWNlIgogICAgdmlld0JveD0iMCAwIDMyIDMyIgogICAgd2lkdGg9Ijk2IgogICAgaGVpZ2h0PSI5NiIKICAgIGFyaWEtaGlkZGVuPSJ0cnVlIgogID4KICAgIDxjaXJjbGUgY3g9IjE2IiBjeT0iMTYiIHI9IjE2IiBmaWxsPSJoc2woNDggNTglIDYyJSkiIC8+CiAgICAgIDxnIGZpbGw9ImhzbCg0OCA1NSUgMTglKSI+PHBhdGggZD0iTTkgMTRxMi0zIDQgMG02IDBxMi0zIDQgMCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSJoc2woNDggNTUlIDE4JSkiIHN0cm9rZS13aWR0aD0iMS42IiBzdHJva2UtbGluZWNhcD0icm91bmQiIC8+PHBhdGggZD0iTTEyIDIycTUgMiA4LTEiIGZpbGw9Im5vbmUiIHN0cm9rZT0iaHNsKDQ4IDU1JSAxOCUpIiBzdHJva2Utd2lkdGg9IjEuNiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiAvPjwvZz4KICA8L3N2Zz4=";

/** The welcome screen's tall captain picture, which round avatars clip at the chin. */
const TALL_CHIEF_AVATAR =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgLTggMzIgNDAiPjxjaXJjbGUgY3g9IjE2IiBjeT0iMTYiIHI9IjE2IiBmaWxsPSJoc2woNDggNTglIDYyJSkiLz48ZyBmaWxsPSJoc2woNDggNTUlIDE4JSkiPjxwYXRoIGQ9Ik05IDE0cTItMyA0IDBtNiAwcTItMyA0IDAiIGZpbGw9Im5vbmUiIHN0cm9rZT0iaHNsKDQ4IDU1JSAxOCUpIiBzdHJva2Utd2lkdGg9IjEuNiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PHBhdGggZD0iTTEyIDIycTUgMiA4LTEiIGZpbGw9Im5vbmUiIHN0cm9rZT0iaHNsKDQ4IDU1JSAxOCUpIiBzdHJva2Utd2lkdGg9IjEuNiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9nPjxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDAgLTgpIj48cGF0aCBkPSJNNSA3QzUgNCAxMCAyIDE2IDJzMTEgMiAxMSA1bC0zIDNIOFoiIGZpbGw9ImhzbCg0NSAzMCUgOTYlKSIgc3Ryb2tlPSJoc2woNDggNTUlIDE4JSkiIHN0cm9rZS13aWR0aD0iLjYiLz48cGF0aCBkPSJNOCA4LjVoMTZ2Mi43SDhaIE04IDExaDE2Yy0yIDIuNS0xNCAyLjUtMTYgMFoiIGZpbGw9ImhzbCgyMTAgMzQlIDIxJSkiLz48ZyBmaWxsPSJub25lIiBzdHJva2U9ImhzbCg0NCA2NSUgNTUlKSIgc3Ryb2tlLXdpZHRoPSIuOSIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIj48Y2lyY2xlIGN4PSIxNiIgY3k9IjQuNSIgcj0iLjciLz48cGF0aCBkPSJNMTYgNS4ydjIuNW0tMi0xLjRjMCAyIDQgMiA0IDBtLTMtMWgyIi8+PC9nPjwvZz48L3N2Zz4=";

/** Chief of Staff's face with its captain's cap, as on the welcome screen and Guild Cloud, in a square
 * frame so round avatars show the whole cap and chin. */
export const CHIEF_AVATAR =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9Ii00IC04IDQwIDQwIj48Y2lyY2xlIGN4PSIxNiIgY3k9IjE2IiByPSIxNiIgZmlsbD0iaHNsKDQ4IDU4JSA2MiUpIi8+PGcgZmlsbD0iaHNsKDQ4IDU1JSAxOCUpIj48cGF0aCBkPSJNOSAxNHEyLTMgNCAwbTYgMHEyLTMgNCAwIiBmaWxsPSJub25lIiBzdHJva2U9ImhzbCg0OCA1NSUgMTglKSIgc3Ryb2tlLXdpZHRoPSIxLjYiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjxwYXRoIGQ9Ik0xMiAyMnE1IDIgOC0xIiBmaWxsPSJub25lIiBzdHJva2U9ImhzbCg0OCA1NSUgMTglKSIgc3Ryb2tlLXdpZHRoPSIxLjYiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvZz48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgwIC04KSI+PHBhdGggZD0iTTUgN0M1IDQgMTAgMiAxNiAyczExIDIgMTEgNWwtMyAzSDhaIiBmaWxsPSJoc2woNDUgMzAlIDk2JSkiIHN0cm9rZT0iaHNsKDQ4IDU1JSAxOCUpIiBzdHJva2Utd2lkdGg9Ii42Ii8+PHBhdGggZD0iTTggOC41aDE2djIuN0g4WiBNOCAxMWgxNmMtMiAyLjUtMTQgMi41LTE2IDBaIiBmaWxsPSJoc2woMjEwIDM0JSAyMSUpIi8+PGcgZmlsbD0ibm9uZSIgc3Ryb2tlPSJoc2woNDQgNjUlIDU1JSkiIHN0cm9rZS13aWR0aD0iLjkiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCI+PGNpcmNsZSBjeD0iMTYiIGN5PSI0LjUiIHI9Ii43Ii8+PHBhdGggZD0iTTE2IDUuMnYyLjVtLTItMS40YzAgMiA0IDIgNCAwbS0zLTFoMiIvPjwvZz48L2c+PC9zdmc+";

/** The engine's first config: this Mac only, a random token, and one Chief of Staff. */
export function initialConfig({ port, token, workspace, macVoice = true }) {
  return {
    gateway: {
      mode: "local",
      bind: "loopback",
      port,
      tailscale: { mode: "off" },
      auth: { mode: "token", token },
    },
    agents: {
      defaults: {
        workspace,
        skipBootstrap: true,
        // Nothing runs on its own until the person asks for it.
        heartbeat: { every: "0m" },
        systemAgent: { agentId: "main" },
      },
      ownership: "explicit",
      entries: {
        main: {
          name: "Chief of Staff",
          workspace,
          identity: { name: "Chief of Staff", avatar: CHIEF_AVATAR },
          heartbeat: { every: "0m" },
        },
      },
    },
    hooks: { enabled: false, internal: { enabled: false } },
    models: { providers: { openai: { agentRuntime: OPENAI_RUNTIME } } },
    ...voiceDefaults(macVoice),
    // A short model picker: the connected providers' recommended models only.
    ui: { prefs: { simpleModelPicker: true } },
    // Computer control of this Mac (the `computer` tool) through the CUA driver Guild runs.
    // The engine uses it only for its own desktop, and only when the app hands it the driver.
    plugins: { entries: { [COMPUTER_PLUGIN]: { enabled: true } } },
  };
}

export const COMPUTER_PLUGIN = "cua-computer";
/** The browser profile Guild drives, and the name it had before. */
export const BROWSER_PROFILE = "guild";
const LEGACY_BROWSER_PROFILE = "openclaw";

/**
 * Use batch transcription for Dictation and Talk so both API keys and ChatGPT sign-ins
 * can work. The engine picks an available provider and speaks with macOS `say`.
 */
const MAC_VOICE = {
  command: "/usr/bin/say",
  args: ["-o", "{{OutputPath}}", "--file-format=WAVE", "--data-format=LEI16@22050", "{{Text}}"],
  outputFormat: "wav",
};
const OPENAI_TRANSCRIPTION = { provider: "openai", model: "gpt-4o-transcribe", capabilities: ["audio"] };

/**
 * Listening on this Mac: whisper.cpp (Homebrew's, or any on PATH) plus a ggml model, either in
 * Homebrew's share folder or the one Guild downloads from Settings > Voice (local-speech.mjs).
 * When both are there, Guild transcribes Dictation and Talk on the Mac instead of sending
 * audio to a cloud provider. The engine turns non-WAV audio into WAV for whisper-cli itself.
 */
const WHISPER_MODEL_ORDER = ["large-v3-turbo", "medium.en", "small.en", "medium", "small", "base.en", "base"];

export function localTranscription({ exists = existsSync, list = readdirSync, env = process.env, home, platform = process.platform } = {}) {
  // Tests (and anyone who wants cloud transcription back) turn local detection off.
  if (env.GUILD_LOCAL_TRANSCRIPTION === "off") return undefined;
  // The Homebrew paths below are macOS's.
  if (!platformFeatures(platform).localWhisper) return undefined;
  const command = findWhisperCli({ exists, env });
  if (!command) return undefined;
  // Homebrew's folders first (someone may have a bigger model there), then Guild's own.
  for (const dir of [...HOMEBREW_MODEL_DIRS, guildSpeechDir({ env, home })]) {
    let names;
    try {
      // Guild's folder can hold an unfinished `.part` download; the pattern leaves it out.
      names = list(dir).filter((name) => MODEL_FILE.test(name));
    } catch {
      continue;
    }
    const rank = (name) => {
      const index = WHISPER_MODEL_ORDER.findIndex((model) => name === `ggml-${model}.bin`);
      return index === -1 ? (name.includes("tiny") ? 99 : 50) : index;
    };
    const model = names.toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0];
    if (model) {
      return {
        type: "cli",
        command,
        args: ["-m", path.join(dir, model), "-otxt", "-of", "{{OutputBase}}", "-nt", "{{AttachmentPath}}"],
        capabilities: ["audio"],
      };
    }
  }
  return undefined;
}

/**
 * The voice blocks for a new config. Without the Mac's `say` (macVoice false), Read aloud and
 * Talk are left to the engine's own defaults and only transcription is set up.
 */
export function voiceDefaults(macVoice = true) {
  if (macVoice) return VOICE_DEFAULTS;
  const { tts: _tts, talk: _talk, ...rest } = VOICE_DEFAULTS;
  return rest;
}

const isLocalTranscription = (entry) => entry?.type === "cli" && /whisper-cli$/.test(entry.command ?? "");
export const VOICE_DEFAULTS = {
  tts: { provider: "tts-local-cli", providers: { "tts-local-cli": MAC_VOICE } },
  talk: {
    provider: "tts-local-cli",
    providers: { "tts-local-cli": MAC_VOICE },
    realtime: { mode: "stt-tts" },
  },
  tools: {
    media: {
      models: [OPENAI_TRANSCRIPTION, ...["groq", "mistral", "deepgram", "elevenlabs", "google", "openrouter", "deepinfra", "xai"]
        .map((provider) => ({ provider, capabilities: ["audio"] }))],
    },
  },
};

/**
 * ChatGPT and OpenAI models run on the engine's own runtime, the one Claude uses. Left alone,
 * the engine hands official OpenAI routes to its Codex harness, a separate plugin with a
 * ~350 MB native binary that Guild does not carry, and reports those models as unavailable.
 * The engine's runtime serves both ChatGPT-plan sign-ins and API keys on the same routes.
 */
const OPENAI_RUNTIME = { id: "openclaw" };

/**
 * Adds what newer Guild sets up to an older config: the OpenAI runtime choice (Guild 0.5.6 and
 * earlier), computer control (0.5.9 and earlier) and voice (0.6.0 and earlier). Someone's own choice stays: an entry that
 * is already there, or plugins switched off as a whole, is left alone. Undefined when nothing
 * changes.
 */
export function withRuntimeDefaults(config, { local = localTranscription(), macVoice = true } = {}) {
  if (!config || typeof config !== "object") return undefined;
  let next = config;
  if (config.models?.providers?.openai?.agentRuntime === undefined) {
    const models = next.models ?? {};
    const providers = models.providers ?? {};
    next = {
      ...next,
      models: { ...models, providers: { ...providers, openai: { ...providers.openai, agentRuntime: OPENAI_RUNTIME } } },
    };
  }
  // The short model picker (Guild 0.6.0 and earlier had the full one), unless already chosen.
  if (next.ui?.prefs?.simpleModelPicker === undefined) {
    next = { ...next, ui: { ...next.ui, prefs: { ...next.ui?.prefs, simpleModelPicker: true } } };
  }
  // The Chief wears its captain's cap again (it lost it when it became the "main" agent).
  const chief = next.agents?.entries?.main;
  if (chief?.identity?.avatar === PLAIN_CHIEF_AVATAR || chief?.identity?.avatar === TALL_CHIEF_AVATAR) {
    next = {
      ...next,
      agents: {
        ...next.agents,
        entries: { ...next.agents.entries, main: { ...chief, identity: { ...chief.identity, avatar: CHIEF_AVATAR } } },
      },
    };
  }
  // Voice (Guild 0.6.0 and earlier had none). Each block only where there is none at all.
  for (const key of macVoice ? ["tts", "talk"] : []) {
    if (next[key] === undefined) next = { ...next, [key]: VOICE_DEFAULTS[key] };
  }
  if (next.talk?.provider === "tts-local-cli" && next.talk.realtime === undefined) {
    next = { ...next, talk: { ...next.talk, realtime: VOICE_DEFAULTS.talk.realtime } };
  }
  const media = next.tools?.media;
  const oldMediaDefault = media?.models?.length === 1 && JSON.stringify(media.models[0]) === JSON.stringify(OPENAI_TRANSCRIPTION);
  const cloudDefault = JSON.stringify(media?.models) === JSON.stringify(VOICE_DEFAULTS.tools.media.models);
  const localOnly = media?.models?.length === 1 && isLocalTranscription(media.models[0]);
  if (local) {
    // Guild's own default (cloud list or an older local entry) becomes this Mac's whisper.cpp.
    // A list someone wrote themselves is left alone.
    if (media === undefined || oldMediaDefault || cloudDefault || (localOnly && JSON.stringify(media.models[0]) !== JSON.stringify(local))) {
      next = { ...next, tools: { ...next.tools, media: { ...media, models: [local] } } };
    }
  } else if (media === undefined || oldMediaDefault || localOnly) {
    next = { ...next, tools: { ...next.tools, media: { ...media, models: VOICE_DEFAULTS.tools.media.models } } };
  }
  // The browser profile Guild drives was called "openclaw" (Guild 0.7.3 and earlier); it is "guild"
  // now. A saved profile or default under the old name moves to the new one. The engine keeps
  // its sign-ins in the old profile's folder and still answers to the old name.
  const browser = next.browser;
  const oldProfile = browser?.profiles?.[LEGACY_BROWSER_PROFILE];
  if (oldProfile !== undefined && browser.profiles[BROWSER_PROFILE] === undefined) {
    const { [LEGACY_BROWSER_PROFILE]: _old, ...profiles } = browser.profiles;
    next = { ...next, browser: { ...browser, profiles: { ...profiles, [BROWSER_PROFILE]: oldProfile } } };
  }
  if (next.browser?.defaultProfile === LEGACY_BROWSER_PROFILE && next.browser.profiles?.[LEGACY_BROWSER_PROFILE] === undefined) {
    next = { ...next, browser: { ...next.browser, defaultProfile: BROWSER_PROFILE } };
  }
  const plugins = next.plugins ?? {};
  if (plugins.enabled !== false && plugins.entries?.[COMPUTER_PLUGIN] === undefined) {
    next = {
      ...next,
      plugins: { ...plugins, entries: { ...plugins.entries, [COMPUTER_PLUGIN]: { enabled: true } } },
    };
  }
  return next === config ? undefined : next;
}

// ---- Retire the settings written by earlier releases of Guild for Mac ----

const GUILD_MODELS = "guild-metered-provider";
const GUILD_CUSTOMER = "guild-customer";
const RETIRED_VOICE = new Set(["guild-voice", "azure-speech"]);
const obsoleteModel = (value) => typeof value === "string" && value.includes("/") &&
  (value.startsWith(GUILD_MODELS + "/") || RETIRED_VOICE.has(value.split("/", 1)[0]));
const usesRetiredVoice = (block) => RETIRED_VOICE.has(block?.provider) ||
  RETIRED_VOICE.has(block?.realtime?.provider) ||
  Object.keys(block?.providers ?? {}).some((id) => RETIRED_VOICE.has(id)) ||
  Object.keys(block?.realtime?.providers ?? {}).some((id) => RETIRED_VOICE.has(id));
const hadGuildVoice = (config) => config.talk?.provider === "guild-voice" ||
  config.tts?.provider === "guild-voice" || Object.hasOwn(config.plugins?.entries ?? {}, GUILD_CUSTOMER);

function stripObsoleteModels(value) {
  if (Array.isArray(value)) return value.map(stripObsoleteModels).filter((item) => item !== undefined);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
      const next = stripObsoleteModels(item);
      return obsoleteModel(key) || next === undefined ? [] : [[key, next]];
    }));
  }
  return obsoleteModel(value) ? undefined : value;
}

/** Remove the old desktop routes and undo the voice restrictions installed with them. */
function withoutRetiredRoutes(config, installed) {
  const guildVoice = hadGuildVoice(config);
  const guildModels = Object.hasOwn(config.models?.providers ?? {}, GUILD_MODELS);
  let next = config;
  if (guildModels) {
    const { [GUILD_MODELS]: _metered, ...providers } = config.models.providers;
    next = { ...next, models: { ...config.models, providers } };
  }
  if (config.agents && (guildModels || guildVoice || usesRetiredVoice(config.talk))) {
    next = { ...next, agents: stripObsoleteModels(config.agents) };
  }
  if (usesRetiredVoice(config.talk)) {
    const { agentId } = config.talk;
    next = { ...next, talk: { ...VOICE_DEFAULTS.talk, ...(agentId ? { agentId } : {}) } };
  }
  if (usesRetiredVoice(config.tts)) {
    const { auto, enabled, mode, maxTextLength, timeoutMs } = config.tts;
    const settings = Object.fromEntries(Object.entries({ auto, enabled, mode, maxTextLength, timeoutMs })
      .filter(([, value]) => value !== undefined));
    next = { ...next, tts: { ...settings, ...VOICE_DEFAULTS.tts } };
  }
  const media = config.tools?.media;
  const hadRetiredMedia = media?.models?.some((entry) => RETIRED_VOICE.has(entry?.provider)) ||
    obsoleteModel(media?.audio?.preferredModel);
  if (hadRetiredMedia || (guildVoice && Object.hasOwn(media?.audio ?? {}, "models"))) {
    const { preferredModel, models: _legacy, ...audio } = media?.audio ?? {};
    if (preferredModel && !obsoleteModel(preferredModel)) audio.preferredModel = preferredModel;
    const models = (media?.models ?? []).filter((entry) => !RETIRED_VOICE.has(entry?.provider));
    const existingProviders = new Set(models.map((entry) => entry?.provider));
    const defaults = VOICE_DEFAULTS.tools.media.models.filter((entry) => !existingProviders.has(entry.provider));
    next = { ...next, tools: { ...config.tools, media: { ...media, models: [...models, ...defaults], audio } } };
  }
  if (guildVoice) {
    const { allow, deny, entries, ...plugins } = config.plugins ?? {};
    const retired = new Set([GUILD_CUSTOMER, "azure-speech", "openai", "tts-local-cli", "microsoft", ...bundledVoicePluginIds(installed)]);
    const resumeDeny = deny?.filter((id) => !retired.has(id));
    const { [GUILD_CUSTOMER]: _customer, ["azure-speech"]: _azure, ...resumeEntries } = entries ?? {};
    // The old paid app replaced a provider allowlist with the plugins that served its plan.
    // Its presence can no longer prevent personal providers from loading.
    if (allow && !allow.includes(GUILD_CUSTOMER)) plugins.allow = allow;
    if (resumeDeny?.length) plugins.deny = resumeDeny;
    if (Object.keys(resumeEntries).length) plugins.entries = resumeEntries;
    next = { ...next, plugins };
  }
  return next === config ? undefined : next;
}

const DEVICE_MODEL_NAMES = { "openai/gpt-6-astra": "GPT-6 Astra", "anthropic/claude-opus-5-5": "Claude Opus 5.5" };

// Providers whose models get the engine's harness-only "Ultra" effort on this Mac.
const ULTRA_PROVIDERS = new Set(["openai", "anthropic"]);

/** The OpenAI and Anthropic models this config uses: default, fallbacks, model map, agents. */
function usedModels(config) {
  const refs = new Set();
  const add = (ref) => {
    if (typeof ref !== "string") return;
    const slash = ref.indexOf("/");
    if (slash > 0 && ULTRA_PROVIDERS.has(ref.slice(0, slash)) && slash < ref.length - 1) refs.add(ref);
  };
  const addModel = (model) => {
    if (typeof model === "string") return add(model);
    add(model?.primary);
    for (const fallback of Array.isArray(model?.fallbacks) ? model.fallbacks : []) add(fallback);
  };
  addModel(config.agents?.defaults?.model);
  for (const ref of Object.keys(config.agents?.defaults?.models ?? {})) add(ref);
  for (const entry of Object.values(config.agents?.entries ?? {})) addModel(entry?.model);
  return [...refs];
}

/**
 * Hides "Ultra" from the effort picker for the OpenAI and Anthropic models this config uses
 * with a model row that sets thinkingLevelMap.ultra to null. The engine fills in
 * everything else about the model from its catalog. A row that already sets Ultra (to
 * anything) is left alone. Undefined when nothing changes.
 */
export function withUltraHidden(config) {
  if (!config || typeof config !== "object") return undefined;
  let next = config;
  for (const ref of usedModels(config)) {
    const slash = ref.indexOf("/");
    const [provider, id] = [ref.slice(0, slash), ref.slice(slash + 1)];
    const providers = next.models?.providers ?? {};
    const entry = providers[provider] ?? {};
    const rows = Array.isArray(entry.models) ? entry.models : [];
    const index = rows.findIndex((row) => row?.id === id);
    if (index >= 0 && rows[index].thinkingLevelMap?.ultra !== undefined) continue;
    const row =
      index >= 0
        ? { ...rows[index], thinkingLevelMap: { ...rows[index].thinkingLevelMap, ultra: null } }
        : { id, name: DEVICE_MODEL_NAMES[ref] ?? id, thinkingLevelMap: { ultra: null } };
    const nextRows = index >= 0 ? rows.map((item, at) => (at === index ? row : item)) : [...rows, row];
    next = {
      ...next,
      models: { ...next.models, providers: { ...providers, [provider]: { ...entry, models: nextRows } } },
    };
  }
  return next === config ? undefined : next;
}

/** Everything a managed engine's config gets on install, update and start. */
export function deviceConfigDefaults(config, { installed, macVoice = true } = {}) {
  if (!config || typeof config !== "object") return undefined;
  const base = withoutRetiredRoutes(config, installed) ?? config;
  const defaults = withRuntimeDefaults(base, { macVoice }) ?? base;
  const updated = withUltraHidden(defaults) ?? defaults;
  return updated === config ? undefined : updated;
}

const shellQuote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";

// Prefer more frequent V8 collection on smaller Macs. A hard heap cap can terminate an
// in-flight job; this policy still lets the engine grow to serve its working set.
const useMemorySaver = () => os.totalmem() <= 16 * 1024 ** 3;

/** The launcher the app (and only the app) runs to start the engine in the background. */
export function launcherScript({ engineDir, nodePath, entry, paths, port, computerEndpoint }, memorySaver = useMemorySaver()) {
  const node = path.join(engineDir, nodePath);
  const main = path.join(engineDir, entry);
  // Where the CUA driver Guild runs listens. Only Guild sets this; an inherited value is dropped.
  const computer = computerEndpoint
    ? [`export OPENCLAW_CUA_DRIVER_ENDPOINT=${shellQuote(computerEndpoint)}`]
    : ["unset OPENCLAW_CUA_DRIVER_ENDPOINT"];
  return [
    "#!/bin/sh",
    "# Starts the Guild engine on this Mac. Written by Guild for Mac; rewritten when Guild updates.",
    "set -eu",
    "umask 077",
    `export OPENCLAW_STATE_DIR=${shellQuote(paths.state)}`,
    `export OPENCLAW_CONFIG_PATH=${shellQuote(paths.configPath)}`,
    `export OPENCLAW_WORKSPACE_DIR=${shellQuote(paths.workspace)}`,
    "export GUILD_DESKTOP=1",
    "export OPENCLAW_NO_AUTO_UPDATE=1",
    "export OPENCLAW_DISABLE_BONJOUR=1",
    "export NODE_ENV=production",
    "unset NODE_OPTIONS",
    ...computer,
    `mkdir -p ${shellQuote(paths.logDir)}`,
    `echo $$ > ${shellQuote(paths.pidFile)}`,
    `exec ${shellQuote(node)}${memorySaver ? " --memory-saver-mode" : ""} ${shellQuote(main)} gateway run --port ${Number(port)} --bind loopback \\`,
    `  >>${shellQuote(path.join(paths.logDir, "gateway.out.log"))} 2>>${shellQuote(path.join(paths.logDir, "gateway.err.log"))}`,
    "",
  ].join("\n");
}

/** The environment for running the engine's own commands against this Mac's engine. */
export function engineEnv(paths, base = process.env) {
  const env = {
    GUILD_DESKTOP: "1",
    HOME: base.HOME,
    USER: base.USER,
    LOGNAME: base.LOGNAME,
    LANG: base.LANG ?? "en_US.UTF-8",
    TMPDIR: base.TMPDIR,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    OPENCLAW_STATE_DIR: paths.state,
    OPENCLAW_CONFIG_PATH: paths.configPath,
    OPENCLAW_WORKSPACE_DIR: paths.workspace,
    OPENCLAW_NO_AUTO_UPDATE: "1",
    OPENCLAW_DISABLE_BONJOUR: "1",
    NODE_ENV: "production",
    NO_COLOR: "1",
    // Wide enough that a sign-in address the engine prints is never wrapped.
    COLUMNS: "1000",
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env;
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/**
 * A loopback port for the engine. The engine also uses a few ports right above its own
 * (browser control and the like), so the whole small range must be free.
 */
export async function findFreePort({ start = 19400, step = 20, tries = 40, isFree = portFree } = {}) {
  for (let index = 0; index < tries; index++) {
    const port = start + index * step;
    let free = true;
    for (const offset of [0, 1, 2, 3, 10]) {
      if (!(await isFree(port + offset))) {
        free = false;
        break;
      }
    }
    if (free) return port;
  }
  throw new Error("No free port for the Guild engine");
}

function readConfigPort(configPath) {
  try {
    const port = JSON.parse(readFileSync(configPath, "utf8"))?.gateway?.port;
    return Number.isInteger(port) ? port : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sets up Guild's own engine on this Mac, or brings an existing one up to the engine this app
 * carries. Config, sign-ins and conversations in state/ are kept. Returns what changed.
 *
 * Never call this when a pointer exists that Guild did not write; `prepareDeviceEngine`
 * below makes that check.
 */
export async function installEngine(bundle, paths, { pointerFile, copy, findPort = findFreePort, token, computerEndpoint, macVoice = true } = {}) {
  privateDir(paths.root);
  privateDir(paths.state);
  privateDir(paths.logDir);
  privateDir(paths.workspace);
  const engineDir = await copyEngine(bundle, paths, { copy });

  let port = readConfigPort(paths.configPath);
  if (!existsSync(paths.configPath)) {
    port = await findPort();
    const config = initialConfig({
      port,
      token: token ?? randomBytes(32).toString("base64url"),
      workspace: paths.workspace,
      macVoice,
    });
    writePrivate(paths.configPath, JSON.stringify(config, null, 2) + "\n");
  } else {
    // Engines set up by Guild 0.5.6 and earlier have no OpenAI runtime choice.
    let updated;
    try {
      updated = deviceConfigDefaults(JSON.parse(readFileSync(paths.configPath, "utf8")), { installed: readInstalledEngine(paths), macVoice });
    } catch {
      updated = undefined; // Unreadable config: left for the port check below to report.
    }
    if (updated) writePrivate(paths.configPath, JSON.stringify(updated, null, 2) + "\n");
  }
  if (!port) throw new Error("The Guild engine config has no port");
  writePrivate(
    paths.launcher,
    launcherScript({ engineDir, nodePath: bundle.nodePath, entry: bundle.entry, paths, port, computerEndpoint }),
    0o700,
  );
  writePrivate(paths.installed, JSON.stringify({ version: bundle.version, entry: bundle.entry, nodePath: bundle.nodePath }, null, 2) + "\n");
  if (pointerFile) writePointerOnce(pointerFile, paths);
  try {
    refreshAgentIdentities(paths);
  } catch {
    // A workspace Guild cannot write to keeps whatever it has.
  }
  await removeOldEngines(paths, bundle.version);
  return { engineDir, port };
}

/**
 * Brings Guild's already installed engine up to what this copy of the app expects, without
 * copying the engine again: config defaults, and a launcher that carries this app's computer
 * control endpoint (the driver path changes when Guild.app moves). Returns true when the
 * running engine needs to restart for the changed runtime configuration.
 */
export function refreshEngineSetup(paths, { computerEndpoint, macVoice = true } = {}) {
  const installed = readInstalledEngine(paths);
  if (!installed) return false;
  let needsRestart = existsSync(legacyEngineKeyFile(paths));
  try {
    const updated = deviceConfigDefaults(JSON.parse(readFileSync(paths.configPath, "utf8")), { installed, macVoice });
    if (updated) {
      writePrivate(paths.configPath, JSON.stringify(updated, null, 2) + "\n");
      needsRestart = true;
    }
  } catch {
    // An unreadable config is reported by the port check that follows.
  }
  // Workers created since the last start join the Chief's list here.
  try {
    refreshAgentIdentities(paths);
  } catch {
    // A workspace Guild cannot write to keeps whatever it has.
  }
  const port = readConfigPort(paths.configPath);
  if (!port) return needsRestart;
  const launch = {
    engineDir: installed.dir,
    nodePath: installed.nodePath,
    entry: installed.entry,
    paths,
    port,
    computerEndpoint,
  };
  const memorySaver = useMemorySaver();
  const script = launcherScript(launch, memorySaver);
  let current;
  try {
    current = readFileSync(paths.launcher, "utf8");
  } catch {
    current = undefined;
  }
  if (current === script) return needsRestart;
  writePrivate(paths.launcher, script, 0o700);
  // Applying a new memory policy can wait for the next normal start. A new endpoint or
  // other launch configuration still needs the existing restart behavior.
  return needsRestart || current !== launcherScript(launch, !memorySaver);
}

/** Writes the pointer file only if there is none. Returns false when one already exists. */
export function writePointerOnce(pointerFile, paths) {
  mkdirSync(path.dirname(pointerFile), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(pointerFile, JSON.stringify({ configPath: paths.configPath, start: paths.launcher }, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}

/** The pointer to Guild's own engine once it is installed, whatever the pointer file says. */
export function managedPointer(paths) {
  return readInstalledEngine(paths) ? { configPath: paths.configPath, start: paths.launcher } : undefined;
}

/** Where someone's own pointer is kept while Guild's engine is the workspace on this Mac. */
export const ownPointerBackup = (pointerFile) => path.join(path.dirname(pointerFile), "local-workspace.own.json");

function readPointerRaw(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Makes Guild's own engine the workspace on this Mac, after the person connected a model to
 * it. Someone's own pointer is not deleted: it is moved aside (local-workspace.own.json, or a
 * dated name if that is taken), so the owner can restore it later. Returns
 * "kept" (already Guild's), "switched" (an own pointer moved aside) or "written".
 */
export function useManagedPointer(pointerFile, paths) {
  const raw = readPointerRaw(pointerFile);
  if (raw?.configPath === paths.configPath && raw?.start === paths.launcher) return "kept";
  const present = existsSync(pointerFile);
  if (present) {
    const backup = ownPointerBackup(pointerFile);
    renameSync(pointerFile, existsSync(backup) ? backup.replace(/\.json$/, "-" + Date.now() + ".json") : backup);
  }
  writePointerOnce(pointerFile, paths);
  return present ? "switched" : "written";
}

// ---- Who the Chief and the workers are on this Mac ----
//
// Without it the model answers as its provider's assistant ("I'm ChatGPT"). Guild keeps a
// short block in each agent's SOUL.md, the file the engine injects as the agent's persona,
// between markers; anything else the owner wrote there is left exactly as it is.

export const IDENTITY_START = "<!-- guild:identity -->";
export const IDENTITY_END = "<!-- /guild:identity -->";
const NO_OTHER_PERSONA =
  "Use Guild as the product name in customer-facing replies. When asked who you are, answer with your Guild agent name. Never introduce yourself as ChatGPT, Claude or another product's assistant.";

const agentName = (id, entry) =>
  (typeof entry?.identity?.name === "string" && entry.identity.name.trim()) ||
  (typeof entry?.name === "string" && entry.name.trim()) ||
  id;

const listNames = (names) =>
  names.length <= 1 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1);

/** The Guild identity text for one agent of this config (the Chief, or a worker). */
export function identityText(config, id) {
  const entries = config.agents?.entries ?? {};
  const chiefId = config.agents?.defaults?.systemAgent?.agentId ?? "main";
  if (id === chiefId) {
    const workers = Object.entries(entries)
      .filter(([other]) => other !== chiefId)
      .map(([other, entry]) => agentName(other, entry));
    const lead = workers.length ? "You lead the owner's workers (" + listNames(workers) + "), can" : "You can";
    return [
      "You are the Chief of Staff in Guild, the owner's private workspace on their Mac. " +
        lead +
        " create new workers, can use the browser, and can use the computer when the owner has allowed it.",
      "You use a model the owner connected. Name the selected model if asked which model you use.",
      NO_OTHER_PERSONA,
    ].join(" ");
  }
  const entry = entries[id];
  const about = [entry?.description, entry?.identity?.description].find((text) => typeof text === "string" && text.trim());
  return [
    "You are " + agentName(id, entry) + ", a worker in Guild, the owner's private workspace on their Mac.",
    "The Chief of Staff coordinates you." + (about ? " " + about.trim().replace(/\.?$/, ".") : ""),
    NO_OTHER_PERSONA,
  ].join(" ");
}

/** The file with Guild's block in place: replaced between the markers, or added at the top. */
export function withIdentityBlock(current, text) {
  const block = IDENTITY_START + "\n" + text + "\n" + IDENTITY_END;
  const existing = typeof current === "string" ? current : "";
  const start = existing.indexOf(IDENTITY_START);
  const end = start >= 0 ? existing.indexOf(IDENTITY_END, start) : -1;
  if (start >= 0 && end >= 0) return existing.slice(0, start) + block + existing.slice(end + IDENTITY_END.length);
  return existing ? block + "\n\n" + existing : block + "\n";
}

/** Where the engine keeps one agent's workspace (as resolveAgentWorkspaceDir does). */
export function agentWorkspaceDir(config, id, paths, home = process.env.HOME) {
  const expand = (dir) => (dir.startsWith("~/") && home ? path.join(home, dir.slice(2)) : dir);
  const configured = config.agents?.entries?.[id]?.workspace;
  if (typeof configured === "string" && configured.trim()) return expand(configured.trim());
  const fallback = config.agents?.defaults?.workspace;
  if (typeof fallback === "string" && fallback.trim()) return path.join(expand(fallback.trim()), id);
  return path.join(paths.state, "workspace-" + id);
}

/**
 * Writes Guild's identity block into every agent's SOUL.md (creating the file or folder when
 * missing), for the agents in this engine's config. Only files whose block changes are
 * written. Returns how many were written.
 */
export function refreshAgentIdentities(paths, { home } = {}) {
  let config;
  try {
    config = JSON.parse(readFileSync(paths.configPath, "utf8"));
  } catch {
    return 0;
  }
  let written = 0;
  for (const id of Object.keys(config.agents?.entries ?? {})) {
    const dir = agentWorkspaceDir(config, id, paths, home);
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, "SOUL.md");
    let current;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      current = undefined;
    }
    const next = withIdentityBlock(current, identityText(config, id));
    if (next === current) continue;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writePrivate(file, next);
    written += 1;
  }
  return written;
}

export function readEngineConfig(paths) {
  return JSON.parse(readFileSync(paths.configPath, "utf8"));
}

/** Applies `change` to the engine's config (it returns undefined for no change). */
export function updateEngineConfig(paths, change) {
  const next = change(readEngineConfig(paths));
  if (!next) return false;
  writePrivate(paths.configPath, JSON.stringify(next, null, 2) + "\n");
  return true;
}

/**
 * What the app should do for "On your device" at this moment:
 *  - "own":     a pointer exists that Guild did not write (someone's own setup): use it, touch nothing
 *  - "ready":   Guild's engine is set up and current
 *  - "upgrade": Guild's engine is set up, but this app carries a newer one
 *  - "install": nothing is set up yet, and this app carries an engine
 *  - "none":    nothing is set up and this app carries no engine (a development run)
 */
export function deviceEngineState({ pointer, paths, bundle }) {
  if (pointer && !isManagedPointer(pointer, paths)) return "own";
  if (!bundle) return pointer ? "ready" : "none";
  if (!pointer) return "install";
  const installed = readInstalledEngine(paths);
  if (!installed || installed.version !== bundle.version || !existsSync(path.join(installed.dir, ".complete"))) return "upgrade";
  return "ready";
}

function realpathOr(file) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

function readPid(file) {
  try {
    const info = lstatSync(file);
    if (!info.isFile()) return undefined;
    const pid = Number(readFileSync(file, "utf8").trim());
    return Number.isInteger(pid) && pid > 1 ? pid : undefined;
  } catch {
    return undefined;
  }
}

// Older releases left this marker when they started the engine with a remote device key.
const legacyEngineKeyFile = (paths) => path.join(paths.state, "gateway.model-key");

function isGuildEngine(pid, paths) {
  let program = "";
  try {
    program = execFileSync("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"], { encoding: "utf8" });
  } catch {
    return false;
  }
  const engines = realpathOr(paths.engines);
  return program.split("\n").some((line) => line.startsWith("n" + engines + path.sep) || line.startsWith("n" + paths.engines + path.sep));
}

function parentOf(pid) {
  try {
    const parent = Number(execFileSync("/bin/ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).trim());
    return Number.isInteger(parent) && parent > 1 ? parent : undefined;
  } catch {
    return undefined;
  }
}

/** The processes listening on the engine's port, from its config. */
function listenersOnEnginePort(paths) {
  let port;
  try {
    port = JSON.parse(readFileSync(paths.configPath, "utf8"))?.gateway?.port;
  } catch {
    return [];
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return [];
  try {
    return execFileSync("/usr/sbin/lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" })
      .split("\n")
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 1);
  } catch {
    return [];
  }
}

/**
 * The engine's top process: the one the launcher started, which restarts its own workers with the
 * environment it was started with. Found from the pid file, or, when that
 * names a process that is gone (a launch that lost to an engine already running), from the
 * process listening on the engine's port.
 */
export function engineProcesses(paths, { isEngine = (pid) => isGuildEngine(pid, paths), parent = parentOf, listeners = () => listenersOnEnginePort(paths) } = {}) {
  const top = new Set();
  const fromPid = readPid(paths.pidFile);
  const starts = fromPid && isEngine(fromPid) ? [fromPid] : listeners().filter((pid) => isEngine(pid));
  for (let pid of starts) {
    for (let above = parent(pid); above && isEngine(above); above = parent(above)) pid = above;
    top.add(pid);
  }
  return [...top];
}

export async function stopEngine(paths, { waitMs = 15_000, ...find } = {}) {
  const pids = engineProcesses(paths, find);
  if (!pids.length) {
    rmSync(legacyEngineKeyFile(paths), { force: true });
    return false;
  }
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let signalled = false;
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
      signalled = true;
    } catch {}
  }
  if (!signalled) return false;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && pids.some(alive)) {
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  for (const pid of pids.filter(alive)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  rmSync(legacyEngineKeyFile(paths), { force: true });
  return true;
}

/**
 * Runs `argv` in a pseudo-terminal (script(1)), for a program that refuses to run without one:
 * the engine's browser sign-ins and Claude Code's setup-token. The terminal is wide, so nothing
 * it prints is wrapped. script(1) refuses a socket as its input, and Node's pipes (and FIFOs)
 * are sockets on macOS, so cat(1) copies the input into a real pipe (which also carries
 * anything typed in). When the program ends, the shell stops its own cat(1), so the command
 * ends with the program's exit code even while the caller's input is still open.
 */
export function terminalCommand(argv) {
  const inner = 'stty cols 1000 rows 50 2>/dev/null; exec "$0" "$@"';
  // Keep the input forwarder's own PID. Enumerating children with pkill can fail under
  // macOS process restrictions and leave a completed sign-in waiting forever on stdin.
  const outer = [
    "exec 3< <(/bin/cat)",
    "forwarder=$!",
    '/usr/bin/script -q /dev/null /bin/sh -c "$0" "$@" <&3',
    "code=$?",
    'if [ "${forwarder:-0}" -gt 1 ]; then kill "$forwarder" 2>/dev/null; wait "$forwarder" 2>/dev/null; fi',
    'exit "$code"',
  ].join("\n");
  return { file: "/bin/bash", args: ["-c", outer, inner, ...argv] };
}

// Terminal colour and cursor codes, so addresses and tokens can be read from the output.
const terminalCodes = /\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\u001B[@-Z\\-_]/g;

export function plainOutput(text) {
  return String(text ?? "").replaceAll(terminalCodes, "");
}

/**
 * Runs one of the engine's own commands (sign-ins, model choice) against this Mac's engine.
 * `terminal` runs it in a pseudo-terminal (see terminalCommand); its output is then given
 * without terminal codes, and stopping it stops the whole process group.
 * Resolves `{ code, output, stdout }`: `output` is everything printed, in order; `stdout` alone
 * is what a `--json` command's answer must be read from, since the engine also prints warnings
 * (deprecations and the like) on stderr, before and after its answer.
 */
export function runEngineCommand(paths, argv, { input, onLine, signal, terminal = false, timeoutMs = 120_000, stdoutLimit = 64 * 1024, spawnImpl = spawn } = {}) {
  const installed = readInstalledEngine(paths);
  if (!installed) return Promise.reject(new Error("Guild is not set up on this Mac"));
  const node = path.join(installed.dir, installed.nodePath);
  const main = path.join(installed.dir, installed.entry);
  return new Promise((resolve, reject) => {
    const command = terminal ? terminalCommand([node, main, ...argv]) : { file: node, args: [main, ...argv] };
    const child = spawnImpl(command.file, command.args, {
      cwd: paths.state,
      env: engineEnv(paths),
      stdio: ["pipe", "pipe", "pipe"],
      ...(terminal ? { detached: true } : {}),
    });
    let output = "";
    let stdout = "";
    let pending = "";
    const stop = () => {
      try {
        if (terminal) process.kill(-child.pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {}
    };
    const timer = setTimeout(stop, timeoutMs);
    const abort = stop;
    signal?.addEventListener("abort", abort, { once: true });
    const take = (chunk, fromStdout = false) => {
      const text = terminal ? plainOutput(chunk.toString("utf8")) : chunk.toString("utf8");
      output = (output + text).slice(-64 * 1024);
      if (fromStdout) stdout = (stdout + text).slice(-stdoutLimit);
      if (!onLine) return;
      pending += text;
      const lines = pending.split(/\r\n|\n|\r/);
      pending = lines.pop() ?? "";
      for (const line of lines) onLine?.(line);
    };
    child.stdout.setEncoding?.("utf8");
    child.stderr.setEncoding?.("utf8");
    child.stdout.on("data", (chunk) => take(chunk, true));
    child.stderr.on("data", (chunk) => take(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      // Lets cat(1) end in the terminal case.
      child.stdin?.destroy?.();
      if (pending) onLine?.(pending);
      resolve({ code, output, stdout });
    });
    // A secret goes in on stdin and nowhere else. stdin stays open (and empty) for a browser
    // sign-in, so the engine waits for the browser instead of asking for a pasted answer.
    if (typeof input === "string") child.stdin.end(input);
    else child.stdin.on("error", () => {});
  });
}
