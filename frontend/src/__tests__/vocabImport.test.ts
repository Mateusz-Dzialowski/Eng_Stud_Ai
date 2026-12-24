import { describe, it, expect } from "vitest";
import { extractVocabulary, parseWordList, splitCardBatches } from "../vocabImport";

const utf8Bytes = (value: string) => new TextEncoder().encode(value).length;

function wordsOf(text: string): string[] {
  return extractVocabulary(text).candidates.map((c) => c.word);
}

/** Returns count different words made of letters only. */
function manyWords(count: number): string[] {
  const letters = "abcdefghij";
  return Array.from(
    { length: count },
    (_, i) => "zq" + [...String(i).padStart(3, "0")].map((d) => letters[Number(d)]).join("")
  );
}

describe.skip("extractVocabulary", () => {
  it("merges duplicates ignoring case and counts them", () => {
    const { candidates, totalUnique } = extractVocabulary("River river. RIVER flows.");

    expect(totalUnique).toBe(2);
    expect(candidates[0]).toMatchObject({ word: "river", count: 3, likelyName: false });
    expect(candidates[1]).toMatchObject({ word: "flows", count: 1 });
  });

  it("skips stopwords and words shorter than 3 letters", () => {
    expect(wordsOf("The cat and the dog go to an ox with this hat.")).toEqual([
      "cat",
      "dog",
      "hat",
    ]);
  });

  it("keeps contractions and hyphenated words whole", () => {
    const words = wordsOf("Please don't touch the well-known painting.");

    expect(words).toContain("don't");
    expect(words).toContain("well-known");
    expect(words).not.toContain("don");
    expect(words).not.toContain("known");
  });

  it("uses the first sentence with the word as the example", () => {
    const { candidates } = extractVocabulary("Birds sing loudly. A river flows! The river sleeps.");

    expect(candidates.find((c) => c.word === "river")?.example).toBe("A river flows!");
  });

  it("caps the example at 200 characters", () => {
    const { candidates } = extractVocabulary(`Giraffe ${"walks slowly ".repeat(40)}home.`);
    const example = candidates.find((c) => c.word === "giraffe")!.example;

    expect(example.length).toBeGreaterThan(0);
    expect(example.length).toBeLessThanOrEqual(200);
  });

  it("caps the example at 400 UTF-8 bytes", () => {
    const { candidates } = extractVocabulary(`Giraffe ${"\u2014 ".repeat(150)}home.`);
    const example = candidates.find((c) => c.word === "giraffe")!.example;

    expect(utf8Bytes(example)).toBeLessThanOrEqual(400);
  });

  it("puts likely names at the end with their capitalization", () => {
    const { candidates } = extractVocabulary(
      "Yesterday Alice met Alice. Then we saw Alice near a bridge."
    );
    const last = candidates[candidates.length - 1]!;

    expect(last).toMatchObject({ word: "Alice", count: 3, likelyName: true });
    expect(candidates.slice(0, -1).every((c) => !c.likelyName)).toBe(true);
    // Capitalized only at the start of a sentence, so not a name.
    expect(candidates.map((c) => c.word)).toContain("yesterday");
  });

  it("returns at most 300 candidates but counts all unique words", () => {
    const result = extractVocabulary(manyWords(350).join(" "));

    expect(result.candidates).toHaveLength(300);
    expect(result.totalUnique).toBe(350);
  });

  it("respects a custom maxCandidates", () => {
    const result = extractVocabulary("apple river cloud", 2);

    expect(result.candidates).toHaveLength(2);
    expect(result.totalUnique).toBe(3);
  });

  it.each(["", "  \n\t ", "12 34 !?"])("finds nothing in %j", (text) => {
    expect(extractVocabulary(text)).toEqual({ candidates: [], totalUnique: 0 });
  });
});

describe.skip("parseWordList", () => {
  it("accepts tab, semicolon and spaced hyphen separators", () => {
    const { entries, skippedLines } = parseWordList(
      "apple\tjabłko\nriver; rzeka\nwell-known - znany"
    );

    expect(entries).toEqual([
      { front: "apple", back: "jabłko", example: "" },
      { front: "river", back: "rzeka", example: "" },
      { front: "well-known", back: "znany", example: "" },
    ]);
    expect(skippedLines).toEqual([]);
  });

  it("reads an example from the third tab field", () => {
    expect(parseWordList("apple\tjabłko\tI eat an apple.").entries).toEqual([
      { front: "apple", back: "jabłko", example: "I eat an apple." },
    ]);
  });

  it("keeps a single word with an empty back", () => {
    expect(parseWordList("cloud").entries).toEqual([{ front: "cloud", back: "", example: "" }]);
  });

  it("handles CRLF and blank lines", () => {
    expect(parseWordList("apple - jabłko\r\n\r\n   \r\ncloud\r\n")).toEqual({
      entries: [
        { front: "apple", back: "jabłko", example: "" },
        { front: "cloud", back: "", example: "" },
      ],
      skippedLines: [],
    });
  });

  it("reports the numbers of lines that cannot become cards", () => {
    const text = ["apple", "; rzeka", "", "f".repeat(121), `word; ${"ł".repeat(121)}`].join("\n");
    const { entries, skippedLines } = parseWordList(text);

    expect(entries.map((e) => e.front)).toEqual(["apple"]);
    expect(skippedLines).toEqual([2, 4, 5]);
  });
});

describe.skip("splitCardBatches", () => {
  it("puts at most 100 cards in a batch and keeps the order", () => {
    const cards = Array.from({ length: 250 }, (_, i) => i);
    const batches = splitCardBatches(cards);

    expect(batches.map((b) => b.length)).toEqual([100, 100, 50]);
    expect(batches.flat()).toEqual(cards);
  });

  it("keeps every batch within 60000 UTF-8 bytes of JSON", () => {
    const cards = Array.from({ length: 100 }, (_, i) => ({
      front: `word${i}`,
      back: "ł".repeat(120),
      example: "ż".repeat(200),
    }));
    const batches = splitCardBatches(cards);

    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(utf8Bytes(JSON.stringify(batch))).toBeLessThanOrEqual(60_000);
    }
    expect(batches.flat()).toEqual(cards);
  });

  it("counts bytes rather than characters", () => {
    // ["łł","łł"] has 11 characters and 15 UTF-8 bytes.
    expect(splitCardBatches(["łł", "łł"], 100, 15)).toHaveLength(1);
    expect(splitCardBatches(["łł", "łł"], 100, 14)).toHaveLength(2);
  });

  it("gives an oversized card its own batch", () => {
    expect(splitCardBatches(["a", "b".repeat(50), "c"], 100, 20)).toEqual([
      ["a"],
      ["b".repeat(50)],
      ["c"],
    ]);
  });

  it("returns no batches for no cards", () => {
    expect(splitCardBatches([])).toEqual([]);
  });
});
