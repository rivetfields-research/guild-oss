import type { Model } from "openclaw/plugin-sdk/llm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createGoogleInteractionsTransportStreamFn } from "./transport-stream.js";

const { streamSimple } = vi.hoisted(() => ({ streamSimple: vi.fn() }));
vi.mock("openclaw/plugin-sdk/llm", async (importOriginal) => ({
  ...(await importOriginal()),
  getApiProvider: () => ({ streamSimple }),
}));

function model(provider: string): Model<"google-interactions"> {
  return {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    provider,
    api: "google-interactions",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    reasoning: true,
    input: ["text"],
    contextWindow: 128000,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

async function run(provider: string, apiKey: string) {
  const stream = await createGoogleInteractionsTransportStreamFn()(
    model(provider),
    { messages: [{ role: "user", content: "hello", timestamp: 0 }] },
    { apiKey },
  );
  return stream.result();
}

describe("Google AI subscription request path", () => {
  beforeEach(() => {
    streamSimple.mockReset();
    streamSimple.mockImplementation((streamModel: Model<"google-interactions">) =>
      (async function* () {
        yield {
          type: "error",
          reason: "error",
          error: {
            role: "assistant",
            content: [],
            api: streamModel.api,
            provider: streamModel.provider,
            model: streamModel.id,
            stopReason: "error",
            errorMessage: "Google Interactions API error HTTP 429: plan allowance",
            timestamp: 0,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          },
        };
      })(),
    );
  });

  it("sends a Google OAuth token on the per-user quota without an API-key header", async () => {
    const result = await run("google", JSON.stringify({ token: "ya29.plan-token" }));

    expect(streamSimple).toHaveBeenCalledOnce();
    const options = streamSimple.mock.calls[0]?.[2];
    expect(options).toMatchObject({ apiKey: "ya29.plan-token", perUserQuota: true });
    expect(options?.headers?.Authorization).toBeUndefined();
    expect(options?.headers?.["x-goog-api-key"]).toBeUndefined();
    // A subscription error reaches the user once; it is not retried as a transient open failure.
    expect(result.stopReason).toBe("error");
  });

  it("keeps a Gemini API key on the API-key path", async () => {
    await run("google", "gemini-api-key").catch(() => undefined);

    const options = streamSimple.mock.calls[0]?.[2];
    expect(options?.apiKey).toBe("gemini-api-key");
    expect(options?.perUserQuota).toBeUndefined();
  });
});
