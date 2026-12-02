import { expect, it } from "vitest";
import { lastSentenceEnd, SpokenReplyStream, splitSentences } from "./spoken-stream.ts";

it("waits for a sentence to be complete before it can be spoken", () => {
  expect(lastSentenceEnd("It costs 3.")).toBe(0);
  expect(lastSentenceEnd("It costs 3.5 dollars")).toBe(0);
  expect(lastSentenceEnd("Hello there. How")).toBe("Hello there. ".length);
  expect(lastSentenceEnd("Ask Dr. Smith")).toBe(0);
  expect(lastSentenceEnd("1. First item\n2. Second")).toBe("1. First item\n".length);
  expect(splitSentences("One. Two! Three")).toEqual(["One.", "Two!", "Three"]);
});

it("hands over each new sentence once and only the unsaid rest of the final reply", () => {
  const stream = new SpokenReplyStream();
  expect(stream.update("Sure")).toEqual([]);
  expect(stream.update("Sure, it opens at nine. It")).toEqual(["Sure, it opens at nine."]);
  expect(stream.update("Sure, it opens at nine. It closes at five. Bring")).toEqual([
    "It closes at five.",
  ]);
  expect(stream.finish("Sure, it opens at nine. It closes at five. Bring cash.")).toEqual([
    "Bring cash.",
  ]);
  expect(stream.text).toBe("Sure, it opens at nine. It closes at five. Bring cash.");
});

it("speaks a final answer in full after narration that is not part of it", () => {
  const stream = new SpokenReplyStream();
  expect(stream.update("Let me check that. ")).toEqual(["Let me check that."]);
  // A tool ran and the stream restarted with the answer.
  expect(stream.update("The store opens at nine. ")).toEqual([]);
  expect(stream.finish("The store opens at nine.")).toEqual(["The store opens at nine."]);
});

it("does not repeat sentences the final reply starts with after a rewritten stream", () => {
  const stream = new SpokenReplyStream();
  stream.update("Let me check. The store opens at nine. ");
  expect(stream.finish("The store opens at nine. Closed Sundays.")).toEqual(["Closed Sundays."]);
});

it("never speaks a silent reply token", () => {
  const stream = new SpokenReplyStream();
  expect(stream.update("NO_REPLY\n")).toEqual([]);
  expect(stream.finish("NO_REPLY")).toEqual([]);
});
