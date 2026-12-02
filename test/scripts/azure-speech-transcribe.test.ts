import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeAzureSpeech } from "../../scripts/azure-speech-transcribe.mjs";

const key = "synthetic-test-key";
const endpoint = "https://fixture-speech.cognitiveservices.azure.com";
let directory: string;
let audioPath: string;
const fetchFixture = vi.fn<typeof fetch>();

function args(extra: string[] = []) {
  return [
    audioPath,
    "--resource",
    "fixture-speech",
    "--resource-group",
    "fixture-group",
    "--endpoint",
    endpoint,
    ...extra,
  ];
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "azure-speech-cli-"));
  audioPath = path.join(directory, "synthetic.wav");
  await writeFile(audioPath, "synthetic-audio-bytes");
  await writeFile(path.join(directory, "az"), `#!/bin/sh\nprintf '%s\\n' '${key}'\n`, {
    mode: 0o700,
  });
  vi.stubEnv("PATH", `${directory}${path.delimiter}${process.env.PATH}`);
  vi.stubGlobal("fetch", fetchFixture);
  fetchFixture.mockReset();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe("Azure Speech file CLI", () => {
  it("uploads the actual file once and returns only Azure's combined transcript", async () => {
    fetchFixture.mockImplementation(async (input, init) => {
      if (!(input instanceof URL) || !(init?.body instanceof FormData)) {
        throw new Error("Expected an Azure URL and multipart upload");
      }
      expect(input.href).toBe(
        `${endpoint}/speechtotext/transcriptions:transcribe?api-version=2025-10-15`,
      );
      expect(init?.method).toBe("POST");
      expect(init?.headers).toEqual({ "Ocp-Apim-Subscription-Key": key });
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const form = init.body;
      expect(form.get("definition")).toBe('{"locales":["en-US"]}');
      const uploaded = form.get("audio");
      if (!(uploaded instanceof File)) {
        throw new Error("Expected the audio file in the multipart upload");
      }
      expect(uploaded.name).toBe("synthetic.wav");
      expect(await uploaded.text()).toBe("synthetic-audio-bytes");
      return Response.json({
        combinedPhrases: [{ text: " Keep this in the draft. " }, { text: "Do not send yet." }],
        phrases: [{ text: "duplicate segment; must not be emitted" }],
      });
    });
    await expect(transcribeAzureSpeech(args(["--locale", "en-US"]))).resolves.toBe(
      "Keep this in the draft. Do not send yet.",
    );
    expect(fetchFixture).toHaveBeenCalledTimes(1);
  });

  it("allows Azure language identification and returns an empty transcript for silence", async () => {
    fetchFixture.mockImplementation(async (_input, init) => {
      if (!(init?.body instanceof FormData)) {
        throw new Error("Expected a multipart upload");
      }
      expect(init.body.get("definition")).toBe("{}");
      return Response.json({ combinedPhrases: [] });
    });
    await expect(transcribeAzureSpeech(args())).resolves.toBe("");
    expect(fetchFixture).toHaveBeenCalledTimes(1);
  });

  it.each([{ phrases: [] }, { combinedPhrases: [{ channel: 0 }] }])(
    "rejects missing transcript fields instead of treating a malformed response as silence: %j",
    async (body) => {
      fetchFixture.mockResolvedValue(Response.json(body));
      await expect(transcribeAzureSpeech(args())).rejects.toThrow("invalid transcript response");
      expect(fetchFixture).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps provider error bodies private and does not repeat a rejected upload", async () => {
    fetchFixture.mockResolvedValue(new Response(`private diagnostic ${key}`, { status: 403 }));
    await expect(transcribeAzureSpeech(args())).rejects.toThrow(
      "Azure Speech returned HTTP 403. Check resource access, region support, and quota; no retry was attempted.",
    );
    expect(fetchFixture).toHaveBeenCalledTimes(1);
  });

  it("reports an uncertain upload without retrying or leaking transport diagnostics", async () => {
    fetchFixture.mockRejectedValue(new Error(`transport diagnostic ${key}`));
    await expect(transcribeAzureSpeech(args())).rejects.toThrow(
      "Azure Speech did not return a complete response. Audio may have reached Azure; no retry was attempted.",
    );
    expect(fetchFixture).toHaveBeenCalledTimes(1);
  });

  it("does not upload when Azure key lookup fails", async () => {
    await writeFile(
      path.join(directory, "az"),
      `#!/bin/sh\nprintf '%s\\n' '${key}' >&2\nexit 1\n`,
      { mode: 0o700 },
    );
    await expect(transcribeAzureSpeech(args())).rejects.toThrow(
      "Azure Speech key lookup failed before uploading audio. Check az login and access to the selected resource.",
    );
    expect(fetchFixture).not.toHaveBeenCalled();
  });

  it.each([
    "http://fixture-speech.cognitiveservices.azure.com",
    "https://other-resource.cognitiveservices.azure.com",
    "https://fixture-speech.cognitiveservices.azure.com.attacker.invalid",
    "https://fixture-speech.cognitiveservices.azure.com/?redirect=elsewhere",
  ])("rejects an endpoint that could disclose the resource key: %s", async (url) => {
    const argv = args();
    argv[argv.indexOf("--endpoint") + 1] = url;
    await expect(transcribeAzureSpeech(argv)).rejects.toThrow("Azure Speech endpoint must be");
    expect(fetchFixture).not.toHaveBeenCalled();
  });

  it("rejects oversized audio before requesting any transcription", async () => {
    await writeFile(audioPath, Buffer.alloc(20 * 1024 * 1024 + 1));
    await expect(transcribeAzureSpeech(args())).rejects.toThrow("no larger than 20 MiB");
    expect(fetchFixture).not.toHaveBeenCalled();
  });
});
