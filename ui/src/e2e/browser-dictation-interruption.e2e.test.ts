import { expect, it } from "vitest";
import {
  controlUiSessionUrl,
  installMockGateway,
  startControlUiE2eServer,
} from "../test-helpers/control-ui-e2e.ts";
import { createControlUiE2eSuite } from "./control-ui-e2e-suite.test-support.ts";
import { navigateInApp } from "./new-session-page.test-support.ts";

const suite = createControlUiE2eSuite({
  name: "Control UI interrupted dictation",
  startServer: () => startControlUiE2eServer(undefined, { source: true }),
  startServerBeforeBrowser: true,
  browserLaunchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

suite.define(() => {
  it.each(["window blur", "leave conversation"])(
    "keeps finalized speech in its original draft after %s",
    async (interruption) => {
      await suite.withPage(
        { permissions: ["microphone"], serviceWorkers: "block" },
        async ({ page }) => {
          const gateway = await installMockGateway(page, {
            sessionKey: "agent:main:interrupted-draft",
            deferredMethods: ["talk.session.close"],
            methodResponses: {
              "talk.catalog": {
                transcription: { ready: true, providers: [] },
                realtime: { providers: [] },
                speech: { providers: [] },
                modes: [],
                transports: [],
                brains: [],
              },
              "talk.session.create": {
                sessionId: "interrupted-dictation",
                transcriptionSessionId: "interrupted-dictation",
                audio: { inputEncoding: "g711_ulaw", inputSampleRateHz: 8000 },
              },
            },
          });
          await page.addInitScript(() => {
            const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            const captured = window as Window & { dictationTestTracks?: MediaStreamTrack[] };
            navigator.mediaDevices.getUserMedia = async (constraints) => {
              const stream = await open(constraints);
              captured.dictationTestTracks = stream.getTracks();
              return stream;
            };
          });
          await page.goto(
            controlUiSessionUrl(suite.server.baseUrl, "agent:main:interrupted-draft"),
          );
          const textarea = page.getByRole("textbox", { name: "Chat composer", exact: true });
          await textarea.fill("Original draft.");
          const mic = page.getByRole("button", { name: "Dictation", exact: true });
          await expect.poll(() => mic.isEnabled()).toBe(true);
          await mic.click();
          await gateway.waitForRequest("talk.session.create");
          // Native fake-device capture exercises AudioWorklet delivery without
          // touching a physical microphone or calling a transcription service.
          await gateway.waitForRequest("talk.session.appendAudio");
          const stoppedAt = Date.now();
          if (interruption === "window blur") {
            await page.evaluate(() => window.dispatchEvent(new Event("blur")));
          } else {
            await navigateInApp(page, "appearance");
          }
          const close = await gateway.waitForRequest("talk.session.close");
          expect(close.params.discard).not.toBe(true);
          await expect
            .poll(() =>
              page.evaluate(() => {
                const tracks = (window as Window & { dictationTestTracks?: MediaStreamTrack[] })
                  .dictationTestTracks;
                return Boolean(
                  tracks?.length && tracks.every((track) => track.readyState === "ended"),
                );
              }),
            )
            .toBe(true);
          await gateway.resolveDeferred("talk.session.close");
          await gateway.emitGatewayEvent("talk.event", {
            transcriptionSessionId: "interrupted-dictation",
            type: "transcript",
            text: "Keep the captured speech.",
            final: true,
          });
          await gateway.emitGatewayEvent("talk.event", {
            transcriptionSessionId: "interrupted-dictation",
            type: "close",
            reason: "completed",
          });
          if (interruption === "leave conversation") {
            await page.goBack();
          }
          await expect
            .poll(() => textarea.inputValue())
            .toBe("Original draft. Keep the captured speech.");
          expect(await gateway.getRequests("chat.send")).toHaveLength(0);
          const completedAt = Date.now();
          if (interruption === "leave conversation") {
            await mic.click();
            await expect
              .poll(async () => (await gateway.getRequests("talk.session.create")).length)
              .toBe(2);
            await page.keyboard.press("Escape");
            await expect
              .poll(async () => (await gateway.getRequests("talk.session.close")).length)
              .toBe(2);
            expect(await textarea.inputValue()).toBe("Original draft. Keep the captured speech.");
            expect(await gateway.getRequests("chat.send")).toHaveLength(0);
          }
          console.info(
            `Synthetic browser dictation ${interruption}: Stop to visible draft ${completedAt - stoppedAt}ms; provider events are fixtures.`,
          );
        },
      );
    },
  );
});
