#!/usr/bin/env node
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const KEY_TIMEOUT_MS = 20_000;
const TRANSCRIPTION_TIMEOUT_MS = 60_000;

function resolveResourceKey(resource, resourceGroup) {
  return new Promise((resolve, reject) => {
    execFile(
      "az",
      [
        "cognitiveservices",
        "account",
        "keys",
        "list",
        "--name",
        resource,
        "--resource-group",
        resourceGroup,
        "--query",
        "key1",
        "--output",
        "tsv",
        "--only-show-errors",
      ],
      { timeout: KEY_TIMEOUT_MS, maxBuffer: 64 * 1024, encoding: "utf8" },
      (error, stdout) => {
        // Azure CLI errors can contain credential diagnostics. Never relay them
        // into a transcript, Gateway log, or user-visible error.
        const key = stdout?.trim();
        if (error || !key || /\s/.test(key)) {
          reject(
            new Error(
              "Azure Speech key lookup failed before uploading audio. Check az login and access to the selected resource.",
            ),
          );
          return;
        }
        resolve(key);
      },
    );
  });
}

/** CLI boundary: one file, one existing Azure resource, one transcription request. */
export async function transcribeAzureSpeech(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        resource: { type: "string" },
        "resource-group": { type: "string" },
        endpoint: { type: "string" },
        locale: { type: "string" },
      },
    });
  } catch {
    throw new Error(
      "Usage: node scripts/azure-speech-transcribe.mjs AUDIO --resource NAME --resource-group GROUP --endpoint https://NAME.cognitiveservices.azure.com [--locale en-US]",
    );
  }
  const { resource, endpoint, locale, "resource-group": resourceGroup } = parsed.values;
  if (
    parsed.positionals.length !== 1 ||
    !resource ||
    !/^[a-z0-9][a-z0-9-]{1,63}$/i.test(resource) ||
    !resourceGroup?.trim() ||
    !endpoint
  ) {
    throw new Error("Provide one audio file and --resource, --resource-group, and --endpoint.");
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("Azure Speech endpoint must be an HTTPS resource endpoint.");
  }
  if (
    url.origin !== `https://${resource.toLowerCase()}.cognitiveservices.azure.com` ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Azure Speech endpoint must be https://RESOURCE.cognitiveservices.azure.com and match --resource.",
    );
  }
  const audioPath = parsed.positionals[0];
  let audio;
  try {
    const info = await stat(audioPath);
    if (!info.isFile() || info.size === 0 || info.size > MAX_AUDIO_BYTES) {
      throw new Error("invalid-size");
    }
    audio = await readFile(audioPath);
  } catch {
    throw new Error("Audio must be a readable, nonempty file no larger than 20 MiB.");
  }
  const key = await resolveResourceKey(resource, resourceGroup);
  const form = new FormData();
  form.append("audio", new Blob([audio]), basename(audioPath));
  form.append("definition", JSON.stringify(locale ? { locales: [locale] } : {}));
  url.pathname = "/speechtotext/transcriptions:transcribe";
  url.searchParams.set("api-version", "2025-10-15");
  let response;
  let body;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Ocp-Apim-Subscription-Key": key },
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS),
    });
    if (response.ok) {
      body = await response.json();
    }
  } catch {
    throw new Error(
      "Azure Speech did not return a complete response. Audio may have reached Azure; no retry was attempted.",
    );
  }
  if (!response.ok) {
    throw new Error(
      `Azure Speech returned HTTP ${response.status}. Check resource access, region support, and quota; no retry was attempted.`,
    );
  }
  if (
    !body ||
    !Array.isArray(body.combinedPhrases) ||
    body.combinedPhrases.some((phrase) => typeof phrase?.text !== "string")
  ) {
    throw new Error(
      "Azure Speech returned an invalid transcript response; no retry was attempted.",
    );
  }
  return body.combinedPhrases
    .map((phrase) => phrase.text.trim())
    .filter(Boolean)
    .join(" ");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const text = await transcribeAzureSpeech(process.argv.slice(2));
    if (text) {
      process.stdout.write(`${text}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
