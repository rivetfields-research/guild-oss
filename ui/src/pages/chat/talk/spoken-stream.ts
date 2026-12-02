import { isSilentReplyStream } from "../../../lib/chat/message-visibility.ts";

/**
 * Turns a reply that is still streaming into pieces that can be spoken as soon as each
 * sentence is complete, then reconciles what was already spoken with the final reply.
 */
export class SpokenReplyStream {
  /** Everything handed to speech so far, whitespace collapsed. */
  private spoken = "";
  /** The streamed text the spoken pieces were cut from. */
  private source = "";
  /** False once the stream stopped being an extension of what was already spoken. */
  private following = true;

  /** The latest full streamed text; returns the new complete sentences, if any. */
  update(text: string): string[] {
    if (!this.following) {
      return [];
    }
    if (!text.startsWith(this.source)) {
      // The stream was rewritten (for example a new assistant message after a tool call).
      // Whatever follows is reconciled against the final reply instead.
      this.following = false;
      return [];
    }
    const pending = text.slice(this.source.length);
    const end = lastSentenceEnd(pending);
    if (end <= 0) {
      return [];
    }
    const piece = pending.slice(0, end);
    if (!this.spoken && isSilentReplyStream(piece.trim())) {
      return [];
    }
    this.source += piece;
    return this.take(piece);
  }

  /** The final reply; returns what is still to be spoken of it. */
  finish(finalText: string): string[] {
    const final = collapse(finalText);
    if (!final || isSilentReplyStream(final)) {
      return [];
    }
    if (!this.spoken) {
      return this.take(final);
    }
    if (final.startsWith(this.spoken)) {
      return this.take(final.slice(this.spoken.length));
    }
    // Speak only the part of the final reply that was not already said aloud: the longest
    // start of the final reply that the spoken text ends with is skipped.
    for (let length = Math.min(final.length, this.spoken.length); length > 0; length -= 1) {
      if (this.spoken.endsWith(final.slice(0, length))) {
        return this.take(final.slice(length));
      }
    }
    return this.take(final);
  }

  /** What has been handed to speech, for echo filtering. */
  get text(): string {
    return this.spoken;
  }

  private take(piece: string): string[] {
    const text = collapse(piece);
    if (!text) {
      return [];
    }
    this.spoken = this.spoken ? `${this.spoken} ${text}` : text;
    return splitSentences(text);
  }
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The end of the last complete sentence in `text`: terminal punctuation followed by
 * whitespace, or a line break. A trailing sentence without following whitespace may still
 * grow ("3." of "3.5"), so it is not complete yet.
 */
export function lastSentenceEnd(text: string): number {
  return sentenceEnds(text).at(-1) ?? 0;
}

function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  for (const match of text.matchAll(/[.!?…。！？](?:["'”’)\]]*)\s+|\n+/gu)) {
    // A single letter or number before the dot is usually an abbreviation or a list number.
    const before = text.slice(0, match.index ?? 0);
    if (
      match[0].startsWith(".") &&
      /(?:^|\s)(?:\p{L}|\d+|Mr|Mrs|Ms|Dr|St|vs|etc|e\.g|i\.e)$/u.test(before)
    ) {
      continue;
    }
    ends.push((match.index ?? 0) + match[0].length);
  }
  return ends;
}

/** Complete text cut into sentences, so speech can be requested a few sentences at a time. */
export function splitSentences(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  for (const end of [...sentenceEnds(text), text.length]) {
    const piece = text.slice(start, end).trim();
    if (piece) {
      pieces.push(piece);
    }
    start = end;
  }
  return pieces;
}
