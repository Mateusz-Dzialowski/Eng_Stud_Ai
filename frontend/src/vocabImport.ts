/** Pure helpers for importing vocabulary from text and word lists (no DOM, no network). */

import { tokenizeChunk } from "./readingChunks";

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

const MIN_WORD_LETTERS = 3;
const MAX_EXAMPLE_CHARS = 200;
const MAX_FRONT_BYTES = 120;
const MAX_BACK_BYTES = 240;
const MAX_EXAMPLE_BYTES = 400;

/** Common words that are not worth a flashcard. Shorter words are skipped by length. */
const STOPWORDS = new Set(
  `about above after again against all also and any are because been before being below
  between both but can could did does doing down during each even few for from further had
  has have having her here hers herself him himself his how into its itself just may might
  more most must myself nor not now off once only other our ours ourselves out over own same
  shall she should some such than that the their theirs them themselves then there these
  they this those through too under until upon very was were what when where which while who
  whom why will with would yet you your yours yourself yourselves`.split(/\s+/)
);

/** After sentence punctuation (and closing quotes or brackets), or at a blank line. */
const SENTENCE_BREAK = /(?<=[.!?…]["'”’)\]]*)\s+|\n\s*\n/;

/** Letters only (no digits), possibly joined by apostrophes or hyphens. */
const LETTERS_ONLY = /^[\p{L}\p{M}'’‐‑-]+$/u;

const POLISH_LETTER = /[ąćęłńóśźż]/i;

const encoder = new TextEncoder();

function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

/** The longest beginning of the sentence within both limits, never splitting a character. */
function capExample(sentence: string): string {
  let result = "";
  let bytes = 0;
  for (const char of sentence) {
    bytes += utf8Length(char);
    if (result.length + char.length > MAX_EXAMPLE_CHARS || bytes > MAX_EXAMPLE_BYTES) break;
    result += char;
  }
  return result.trimEnd();
}

interface WordStats {
  lower: string;
  example: string;
  count: number;
  alwaysCapitalized: boolean;
  /** Spelling of the first capitalized occurrence that does not start a sentence. */
  midSentenceSpelling: string | null;
}

/**
 * True when the text has at least one Polish letter (ą ć ę ł ń ó ś ź ż, also upper case),
 * also when the letter is written as a base letter and a combining mark (NFD, as some PDFs do).
 * Only for such a text the import asks the server which words are English.
 */
export function hasPolishLetters(text: string): boolean {
  // NFC joins a base letter and its combining mark into one character.
  return POLISH_LETTER.test(text.normalize("NFC"));
}

/**
 * Finds the words worth learning in an English text.
 * - A word is a run of letters, possibly joined by inner apostrophes or hyphens
 *   ("don't", "well-known" are single words).
 * - Words are compared ignoring case. Words with fewer than 3 letters and common English
 *   stopwords ("the", "and", "with", ...) are skipped. Contractions such as "don't" are kept.
 * - A word with a Polish letter (see hasPolishLetters) is not a candidate
 *   and does not count in totalUnique.
 * - example is the trimmed first sentence with the word, at most 200 characters and at most
 *   400 UTF-8 bytes (the server limit).
 * - Ordinary words come first, by count (descending), then by first appearance.
 *   Likely names are placed after all of them.
 * - At most maxCandidates candidates are returned; totalUnique counts all of them before the cap.
 */
export function extractVocabulary(
  text: string,
  maxCandidates = 300
): { candidates: VocabCandidate[]; totalUnique: number } {
  // A Map remembers insertion order, which is the order of first appearance.
  const words = new Map<string, WordStats>();

  for (const rawSentence of text.split(SENTENCE_BREAK)) {
    const sentence = rawSentence.replace(/\s+/g, " ").trim();
    let example: string | null = null;
    let startsSentence = true;

    for (const token of tokenizeChunk(sentence)) {
      if (token.word === null) continue;
      const isFirst = startsSentence;
      startsSentence = false;

      const spelling = token.word.replace(/’/g, "'");
      const lower = spelling.toLowerCase();
      const letters = spelling.match(/\p{L}/gu)?.length ?? 0;
      if (
        !LETTERS_ONLY.test(spelling) ||
        letters < MIN_WORD_LETTERS ||
        STOPWORDS.has(lower) ||
        hasPolishLetters(spelling)
      ) {
        continue;
      }

      let stats = words.get(lower);
      if (!stats) {
        example ??= capExample(sentence);
        stats = { lower, example, count: 0, alwaysCapitalized: true, midSentenceSpelling: null };
        words.set(lower, stats);
      }
      stats.count += 1;
      if (!/^\p{Lu}/u.test(spelling)) {
        stats.alwaysCapitalized = false;
      } else if (!isFirst) {
        stats.midSentenceSpelling ??= spelling;
      }
    }
  }

  const candidates = Array.from(words.values(), (stats): VocabCandidate => {
    const name = stats.alwaysCapitalized ? stats.midSentenceSpelling : null;
    return {
      word: name ?? stats.lower,
      example: stats.example,
      count: stats.count,
      likelyName: name !== null,
    };
  });
  // The sort is stable, so equal entries stay in order of first appearance.
  candidates.sort((a, b) => Number(a.likelyName) - Number(b.likelyName) || b.count - a.count);

  return { candidates: candidates.slice(0, maxCandidates), totalUnique: words.size };
}

/** Splits one non-blank line into its untrimmed front, back and example. */
function splitLine(line: string): string[] {
  if (line.includes("\t")) {
    return line.split("\t").slice(0, 3);
  }
  for (const separator of [";", " - "]) {
    const at = line.indexOf(separator);
    if (at >= 0) {
      return [line.slice(0, at), line.slice(at + separator.length)];
    }
  }
  return [line];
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
export function parseWordList(text: string): {
  entries: WordListEntry[];
  skippedLines: number[];
} {
  const entries: WordListEntry[] = [];
  const skippedLines: number[] = [];

  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim().length === 0) return;

    const [front = "", back = "", example = ""] = splitLine(line).map((field) => field.trim());
    if (
      front.length === 0 ||
      utf8Length(front) > MAX_FRONT_BYTES ||
      utf8Length(back) > MAX_BACK_BYTES ||
      utf8Length(example) > MAX_EXAMPLE_BYTES
    ) {
      skippedLines.push(index + 1);
      return;
    }
    entries.push({ front, back, example });
  });

  return { entries, skippedLines };
}

/**
 * Splits cards, keeping their order, into batches with at most maxCards elements and at most
 * maxBytes UTF-8 bytes of JSON.stringify(batch). An element that alone exceeds maxBytes gets
 * its own batch. An empty input gives no batches.
 */
export function splitCardBatches<T>(cards: T[], maxCards = 100, maxBytes = 60_000): T[][] {
  const batches: T[][] = [];
  let batch: T[] = [];
  // Size of JSON.stringify(batch): the two brackets, the elements and the commas between them.
  let bytes = 2;

  for (const card of cards) {
    const size = utf8Length(JSON.stringify([card])) - 2;
    if (batch.length > 0 && (batch.length >= maxCards || bytes + 1 + size > maxBytes)) {
      batches.push(batch);
      batch = [];
      bytes = 2;
    }
    bytes += size + (batch.length > 0 ? 1 : 0);
    batch.push(card);
  }
  if (batch.length > 0) {
    batches.push(batch);
  }
  return batches;
}
