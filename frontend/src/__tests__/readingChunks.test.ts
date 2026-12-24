import { describe, it, expect } from "vitest";
import { normalizeVocabularyWord, splitPassageForDisplay, tokenizeChunk } from "../readingChunks";

const words = (text: string) => text.split(/\s+/).filter(Boolean);

describe("splitPassageForDisplay", () => {
  it.each(["", "   \n\n\t "])("returns [] for blank text %j", (text) => {
    expect(splitPassageForDisplay(text)).toEqual([]);
  });

  it("throws RangeError when maxChars is below 20", () => {
    expect(() => splitPassageForDisplay("Some text.", 19)).toThrow(RangeError);
  });

  it("accepts maxChars of exactly 20", () => {
    expect(splitPassageForDisplay("Short text.", 20)).toEqual(["Short text."]);
  });

  it("splits on paragraph boundaries first", () => {
    const first = "The cat sleeps all day.";
    const second = "The dog runs in the park.";

    expect(splitPassageForDisplay(`${first}\n\n${second}`, 30)).toEqual([first, second]);
  });

  it("respects maxChars without dropping or cutting words", () => {
    const text =
      "Learning English takes time. Reading every day helps a lot, " +
      "and writing new words down helps even more without any doubt at all.";

    const chunks = splitPassageForDisplay(text, 40);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(40);
    }
    expect(words(chunks.join(" "))).toEqual(words(text));
  });
});

describe("normalizeVocabularyWord", () => {
  it.each([
    ["hello,", "hello"],
    ['"quoted"', "quoted"],
    ["(maybe)...", "maybe"],
    ["well-known.", "well-known"],
    ["don't!", "don't"],
    ["'it's'", "it's"],
  ])("cleans %j to %j", (raw, expected) => {
    expect(normalizeVocabularyWord(raw)).toBe(expected);
  });

  it.each(["", "a", "I", "a.", "...", "--", "2024", "42%"])("returns null for %j", (raw) => {
    expect(normalizeVocabularyWord(raw)).toBeNull();
  });
});

describe("tokenizeChunk", () => {
  const chunk = '  "well-known" cats don\'t swim, in 2024!\nThey  nap. ';

  it("reproduces the original text exactly", () => {
    expect(
      tokenizeChunk(chunk)
        .map((token) => token.text)
        .join("")
    ).toBe(chunk);
  });

  it("marks only vocabulary words as clickable", () => {
    const found = tokenizeChunk(chunk)
      .map((token) => token.word)
      .filter((word) => word !== null);

    expect(found).toEqual(["well-known", "cats", "don't", "swim", "in", "They", "nap"]);
  });

  it("gives whitespace and punctuation tokens a null word", () => {
    const nonWords = tokenizeChunk(chunk).filter((token) => !/\p{L}/u.test(token.text));

    expect(nonWords.length).toBeGreaterThan(0);
    expect(nonWords.every((token) => token.word === null)).toBe(true);
  });
});
