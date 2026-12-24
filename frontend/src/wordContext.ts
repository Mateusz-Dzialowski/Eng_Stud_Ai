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
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isWord(token: TextToken): boolean {
  return /[\p{L}\p{N}]/u.test(token.text);
}

function joinTokens(tokens: TextToken[]): string {
  return tokens.map((token) => token.text).join("");
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Selected text with whitespace collapsed and typographic ’ ‐ ‑ replaced by ' and -. */
export function phraseText(tokens: TextToken[], range: TokenRange): string {
  return collapseSpaces(joinTokens(tokens.slice(range.first, range.last + 1)))
    .replace(/’/g, "'")
    .replace(/[‐‑]/g, "-");
}

/**
 * Adds the neighbouring word (-1 previous, 1 next). Returns null at the edge of the chunk,
 * when anything but whitespace separates the words, or above MAX_PHRASE_WORDS or MAX_WORD_BYTES.
 */
export function extendRange(
  tokens: TextToken[],
  range: TokenRange,
  direction: -1 | 1
): TokenRange | null {
  // Words and separators alternate, so the neighbouring word is two tokens away.
  const edge = direction === 1 ? range.last : range.first;
  const gap = tokens[edge + direction];
  const next = tokens[edge + 2 * direction];
  if (!gap || !next || !/^\s+$/.test(gap.text) || !isWord(next)) return null;

  const extended =
    direction === 1
      ? { first: range.first, last: edge + 2 }
      : { first: edge - 2, last: range.last };
  const wordCount = tokens.slice(extended.first, extended.last + 1).filter(isWord).length;
  const tooLong =
    wordCount > MAX_PHRASE_WORDS || utf8Length(phraseText(tokens, extended)) > MAX_WORD_BYTES;
  return tooLong ? null : extended;
}

/**
 * Matches text ending with a common abbreviation as a whole word, so "best" does not count as "St".
 * "(?<!...)" means: not directly preceded by a letter, digit or dot.
 */
const ENDS_WITH_ABBREVIATION = /(?<![\p{L}\p{N}.])(?:Mr|Mrs|Ms|Dr|Prof|St|vs|e\.g|i\.e)$/u;

/**
 * Sentence containing the selection, with whitespace collapsed. A single line break does not
 * end a sentence. When it is longer than maxBytes, returns the largest window of whole words
 * around the selection that fits.
 */
export function sentenceAround(
  tokens: TextToken[],
  range: TokenRange,
  maxBytes: number
): string {
  const text = joinTokens(tokens);
  const start = joinTokens(tokens.slice(0, range.first)).length;
  const end = joinTokens(tokens.slice(0, range.last + 1)).length;

  // A sentence ends after . ! ? … (and closing quotes or brackets) followed by whitespace.
  // The dot of an abbreviation such as "Mr." does not end it.
  let sentenceStart = 0;
  let sentenceEnd = text.length;
  for (const match of text.matchAll(/[.!?…]["'”’)\]]*(?=\s)/g)) {
    if (match[0].startsWith(".") && ENDS_WITH_ABBREVIATION.test(text.slice(0, match.index))) {
      continue;
    }
    const boundary = match.index + match[0].length;
    if (boundary <= start) sentenceStart = boundary;
    else if (boundary >= end) {
      sentenceEnd = boundary;
      break;
    }
  }
  const sentence = text.slice(sentenceStart, sentenceEnd);
  if (utf8Length(collapseSpaces(sentence)) <= maxBytes) return collapseSpaces(sentence);

  // Too long: cut only at whitespace, so that no word or emoji is damaged.
  const pieces = [...sentence.matchAll(/\S+/g)];
  let from = pieces.findIndex((p) => sentenceStart + p.index + p[0].length > start);
  // Last piece that starts inside the selection (findLastIndex needs a newer TS "lib").
  let to = pieces.filter((p) => sentenceStart + p.index < end).length - 1;
  const join = (first: number, last: number) =>
    pieces
      .slice(first, last + 1)
      .map((p) => p[0])
      .join(" ");
  const fits = (first: number, last: number) => utf8Length(join(first, last)) <= maxBytes;

  if (!fits(from, to)) return collapseSpaces(text.slice(start, end));

  // Grow by one word on each side in turn, until neither side fits any more.
  let grew = true;
  while (grew) {
    grew = false;
    if (from > 0 && fits(from - 1, to)) {
      from -= 1;
      grew = true;
    }
    if (to < pieces.length - 1 && fits(from, to + 1)) {
      to += 1;
      grew = true;
    }
  }
  return join(from, to);
}
