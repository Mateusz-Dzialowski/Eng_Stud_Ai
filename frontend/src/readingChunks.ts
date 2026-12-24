/**
 * Pure text helpers for displaying reading passages in manageable chunks
 * and extracting clean vocabulary words for flashcard creation.
 * Never interprets or returns HTML.
 */

export interface TextToken {
  text: string;
  /** Cleaned dictionary-friendly word if this token is clickable, otherwise null. */
  word: string | null;
}

const MIN_CHUNK_CHARS = 20;

/** Letters, digits and combining marks, optionally joined by inner apostrophes or hyphens. */
const WORD_PATTERN = /[\p{L}\p{N}\p{M}]+(?:['’‐‑-][\p{L}\p{N}\p{M}]+)*/gu;

/**
 * Returns the index at which to cut text that is longer than maxChars:
 * after the last complete sentence that fits, else at the last whitespace that fits,
 * else in the middle of a single word that is longer than maxChars.
 */
function findCutIndex(text: string, maxChars: number): number {
  // One extra character, so that a word ending exactly at maxChars still counts as complete.
  const head = text.slice(0, maxChars + 1);

  let sentenceEnd = 0;
  for (const match of head.matchAll(/[.!?…]["'”’)\]]*(?=\s)/g)) {
    sentenceEnd = match.index + match[0].length;
  }
  if (sentenceEnd > 0) return sentenceEnd;

  const lastSpace = head.search(/\s+\S*$/);
  if (lastSpace > 0) return lastSpace;

  // Do not separate the two halves of a surrogate pair (e.g. an emoji).
  return /[\uD800-\uDBFF]/.test(text.charAt(maxChars - 1)) ? maxChars - 1 : maxChars;
}

/**
 * Splits a reading passage into readable chunks of at most maxChars characters
 * (default 900). Prefers splitting on blank-line paragraphs, then sentence endings,
 * then whitespace. Returns [] for empty or whitespace-only text.
 * Throws RangeError if maxChars < 20.
 */
export function splitPassageForDisplay(text: string, maxChars = 900): string[] {
  if (maxChars < MIN_CHUNK_CHARS) {
    throw new RangeError(`maxChars must be at least ${MIN_CHUNK_CHARS}`);
  }

  const chunks: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    let rest = paragraph.trim();
    while (rest.length > maxChars) {
      const cut = findCutIndex(rest, maxChars);
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
    }
    if (rest.length > 0) {
      chunks.push(rest);
    }
  }
  return chunks;
}

/**
 * Extracts a clean vocabulary word from a raw token by stripping leading/trailing
 * punctuation (while preserving internal hyphens and apostrophes like "don't" or "well-known").
 * Returns null if the resulting token has fewer than 2 letters or contains no ASCII/Unicode letters.
 */
export function normalizeVocabularyWord(rawToken: string): string | null {
  const word = rawToken.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, "");
  const letterCount = word.match(/\p{L}/gu)?.length ?? 0;
  return letterCount >= 2 ? word : null;
}

/**
 * Tokenizes a text chunk into alternating word and whitespace/punctuation tokens
 * whose concatenated `.text` values reproduce the original input exactly.
 * Tokens with a valid vocabulary word carry `word: normalizedWord`; others carry `word: null`.
 */
export function tokenizeChunk(chunk: string): TextToken[] {
  const tokens: TextToken[] = [];
  let position = 0;
  for (const match of chunk.matchAll(WORD_PATTERN)) {
    if (match.index > position) {
      tokens.push({ text: chunk.slice(position, match.index), word: null });
    }
    tokens.push({ text: match[0], word: normalizeVocabularyWord(match[0]) });
    position = match.index + match[0].length;
  }
  if (position < chunk.length) {
    tokens.push({ text: chunk.slice(position), word: null });
  }
  return tokens;
}
