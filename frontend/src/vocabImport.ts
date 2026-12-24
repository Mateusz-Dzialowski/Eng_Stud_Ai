/** Pure helpers for importing vocabulary from text and word lists (no DOM, no network). */

/** An English word found in a text. */
export interface VocabCandidate {
  /** Lower case, except for likely names, which keep their capitalization. */
  word: string;
  /** Sentence in which the word appears first. */
  example: string;
  /** Number of occurrences, ignoring case. */
  count: number;
  /** True when the word is always capitalized, also in the middle of a sentence. */
  likelyName: boolean;
}

/** One line of a word list. */
export interface WordListEntry {
  front: string;
  /** Empty when the line has no meaning. */
  back: string;
  example: string;
}

/**
 * Finds the words worth learning in an English text.
 * - A word is a run of letters, possibly joined by inner apostrophes or hyphens
 *   ("don't", "well-known" are single words).
 * - Words are compared ignoring case. Words with fewer than 3 letters and common English
 *   stopwords ("the", "and", "with", ...) are skipped. Contractions such as "don't" are kept.
 * - example is the trimmed first sentence with the word, at most 200 characters and at most
 *   400 UTF-8 bytes (the server limit).
 * - Ordinary words come first, by count (descending), then by first appearance.
 *   Likely names are placed after all of them.
 * - At most maxCandidates candidates are returned; totalUnique counts all of them before the cap.
 */
export function extractVocabulary(
  _text: string,
  _maxCandidates = 300
): { candidates: VocabCandidate[]; totalUnique: number } {
  throw new Error("Not implemented: extractVocabulary");
}

/**
 * Parses one entry per line (LF or CRLF). Blank lines are ignored.
 * - The front is separated from the back by the first tab, else the first ";",
 *   else the first " - " (a hyphen with spaces, so "well-known" stays whole).
 * - In tab-separated lines an optional third field is the example; otherwise it is "".
 * - All fields are trimmed. A line without a separator is a front with an empty back.
 * - A line with an empty front, or with a field over the server limit (front 120, back 240,
 *   example 400 UTF-8 bytes), is not returned; its 1-based number goes to skippedLines.
 */
export function parseWordList(_text: string): {
  entries: WordListEntry[];
  skippedLines: number[];
} {
  throw new Error("Not implemented: parseWordList");
}

/**
 * Splits cards, keeping their order, into batches with at most maxCards elements and at most
 * maxBytes UTF-8 bytes of JSON.stringify(batch). An element that alone exceeds maxBytes gets
 * its own batch. An empty input gives no batches.
 */
export function splitCardBatches<T>(_cards: T[], _maxCards = 100, _maxBytes = 60_000): T[][] {
  throw new Error("Not implemented: splitCardBatches");
}
