/** Pure helpers for choosing a word or phrase in a reading chunk and finding its sentence. */
import type { TextToken } from "./readingChunks";

/** Server limits for POST /api/vocab/translate and POST /api/cards, in UTF-8 bytes. */
export const MAX_WORD_BYTES = 80;
export const MAX_CONTEXT_BYTES = 160;
export const MAX_EXAMPLE_BYTES = 400;

export const MAX_PHRASE_WORDS = 5;

/**
 * Inclusive indexes into the result of tokenizeChunk(); both point at words.
 * Here a word is any token with a letter or digit, so also "a" and "I", whose `word` is null.
 */
export interface TokenRange {
  first: number;
  last: number;
}

/** Number of UTF-8 bytes, which is what the server limits. */
export function utf8Length(_text: string): number {
  throw new Error("Not implemented: utf8Length");
}

/** Selected text with whitespace collapsed and typographic ’ ‐ ‑ replaced by ' and -. */
export function phraseText(_tokens: TextToken[], _range: TokenRange): string {
  throw new Error("Not implemented: phraseText");
}

/**
 * Adds the neighbouring word (-1 previous, 1 next). Returns null at the edge of the chunk,
 * when anything but whitespace separates the words, or above MAX_PHRASE_WORDS or MAX_WORD_BYTES.
 */
export function extendRange(
  _tokens: TextToken[],
  _range: TokenRange,
  _direction: -1 | 1
): TokenRange | null {
  throw new Error("Not implemented: extendRange");
}

/**
 * Sentence containing the selection, with whitespace collapsed. A single line break does not
 * end a sentence. When it is longer than maxBytes, returns the largest window of whole words
 * around the selection that fits.
 */
export function sentenceAround(
  _tokens: TextToken[],
  _range: TokenRange,
  _maxBytes: number
): string {
  throw new Error("Not implemented: sentenceAround");
}
