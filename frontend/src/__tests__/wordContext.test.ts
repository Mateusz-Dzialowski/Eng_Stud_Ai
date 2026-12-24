import { describe, it, expect } from "vitest";
import { tokenizeChunk } from "../readingChunks";
import { extendRange, phraseText, sentenceAround, utf8Length } from "../wordContext";

/** Selects the text from the first to the last given word; both must occur in the text. */
function select(text: string, firstWord: string, lastWord = firstWord) {
  const tokens = tokenizeChunk(text);
  const first = tokens.findIndex((token) => token.text === firstWord);
  const last = tokens.findIndex((token) => token.text === lastWord);
  if (first < 0 || last < 0) throw new Error("The test text does not contain the selected word");
  return { tokens, range: { first, last } };
}

function phrase(text: string, firstWord: string, lastWord?: string) {
  const { tokens, range } = select(text, firstWord, lastWord);
  return phraseText(tokens, range);
}

/** The phrase after adding a neighbouring word, or null when it cannot be added. */
function extended(text: string, direction: -1 | 1, firstWord: string, lastWord?: string) {
  const { tokens, range } = select(text, firstWord, lastWord);
  const result = extendRange(tokens, range, direction);
  return result === null ? null : phraseText(tokens, result);
}

function sentence(text: string, word: string, maxBytes = 160) {
  const { tokens, range } = select(text, word);
  return sentenceAround(tokens, range, maxBytes);
}

describe("utf8Length", () => {
  it.each([
    ["", 0],
    ["cat", 3],
    ["żółw", 7],
    ["😀", 4],
  ])("counts the bytes of %j as %d", (text, bytes) => {
    expect(utf8Length(text)).toBe(bytes);
  });
});

describe("phraseText", () => {
  it.each([
    ["I don’t know.", "don’t", "don't"],
    ["A well-known song.", "well-known", "well-known"],
    ["A well‐known song.", "well‐known", "well-known"],
    ["A well‑known song.", "well‑known", "well-known"],
  ])("returns the word selected in %j", (text, word, expected) => {
    expect(phrase(text, word)).toBe(expected);
  });

  it("joins the words of a phrase and collapses whitespace", () => {
    expect(phrase("Let me have a look at it.", "have", "look")).toBe("have a look");
    expect(phrase("Never give \n  up!", "give", "up")).toBe("give up");
  });
});

describe("extendRange", () => {
  it("returns the range with the next or previous word", () => {
    const { tokens, range } = select("Never give up", "give");

    expect(extendRange(tokens, range, 1)).toEqual({ first: range.first, last: range.last + 2 });
    expect(extendRange(tokens, range, -1)).toEqual({ first: range.first - 2, last: range.last });
  });

  it("adds short words that are not clickable on their own", () => {
    expect(extended("Let me have a look.", 1, "have")).toBe("have a");
    expect(extended("Let me have a look.", 1, "have", "a")).toBe("have a look");
    expect(extended("So I agree.", -1, "agree")).toBe("I agree");
  });

  it.each([
    ["give, up", "give", "up"],
    ["give. Up", "give", "Up"],
  ])("does not cross the punctuation in %j", (text, first, last) => {
    expect(extended(text, 1, first)).toBeNull();
    expect(extended(text, -1, last)).toBeNull();
  });

  it.each(["Never give up", "“Never give up.”"])("stops at both edges of %j", (text) => {
    expect(extended(text, -1, "Never")).toBeNull();
    expect(extended(text, 1, "up")).toBeNull();
  });

  it("allows five words but not six", () => {
    const text = "one two three four five six";

    expect(extended(text, 1, "one", "four")).toBe("one two three four five");
    expect(extended(text, 1, "one", "five")).toBeNull();
    expect(extended(text, -1, "two", "six")).toBeNull();
  });

  it("allows 80 bytes but not 81", () => {
    const first = "ż".repeat(20); // 40 bytes
    const fits = `${"ł".repeat(19)}a`; // 39 bytes, plus the space before it
    const tooLong = "ł".repeat(20);

    expect(extended(`${first} ${fits}`, 1, first)).toBe(`${first} ${fits}`);
    expect(extended(`${first} ${tooLong}`, 1, first)).toBeNull();
  });
});

describe("sentenceAround", () => {
  it.each([".", "!", "?", "…"])("ends a sentence at %j", (end) => {
    const text = `The cat sleeps${end} The dog barks${end} The bird sings${end}`;

    expect(sentence(text, "cat")).toBe(`The cat sleeps${end}`);
    expect(sentence(text, "dog")).toBe(`The dog barks${end}`);
    expect(sentence(text, "bird")).toBe(`The bird sings${end}`);
  });

  it.each([
    ["“", "”"],
    ['"', '"'],
  ])("keeps the quotation marks %s %s with their sentence", (open, close) => {
    const text = `She said, ${open}Go home.${close} Then he left. ${open}Stay here,${close} I said.`;

    expect(sentence(text, "home")).toBe(`She said, ${open}Go home.${close}`);
    expect(sentence(text, "left")).toBe("Then he left.");
    expect(sentence(text, "here")).toBe(`${open}Stay here,${close} I said.`);
  });

  it("does not end a sentence at a line break and collapses whitespace", () => {
    expect(sentence("The old\ncat   sleeps\nall day. It is happy.", "cat")).toBe(
      "The old cat sleeps all day."
    );
  });

  it("returns a sentence of exactly 160 bytes whole and shortens one of 161 bytes", () => {
    const start = `café${" word".repeat(30)}`; // 155 bytes, 154 characters

    expect(sentence(`${start} look`, "café")).toBe(`${start} look`);
    expect(sentence(`${start} looks`, "café")).toBe(start);
  });

  describe("in a very long sentence", () => {
    // 60 words of 6 bytes, so 23 words with spaces take exactly 160 bytes.
    const words = Array.from({ length: 60 }, (_, index) => `word${index + 10}`);
    const text = words.join(" ");

    it("keeps a word from the end", () => {
      expect(sentence(text, "word69")).toBe(words.slice(-23).join(" "));
    });

    it("keeps the words on both sides of the selection", () => {
      const result = sentence(text, "word40");

      expect(result).toContain("word39 word40 word41");
      expect(text).toContain(result);
      expect(result.split(" ")).toHaveLength(23);
    });

    it("never cuts an emoji", () => {
      const emoji = "👩‍💻"; // two emoji joined into one, 11 bytes
      const emojiText = words.join(` ${emoji} `);

      for (let maxBytes = 60; maxBytes <= 80; maxBytes += 1) {
        const result = sentence(emojiText, "word40", maxBytes);
        expect(result).toContain("word40");
        expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(maxBytes);
        expect(result.replaceAll(emoji, "")).toMatch(/^[a-z0-9 ]+$/);
      }
    });
  });
});

describe.skip("sentenceAround review fixes: abbreviations", () => {
  it.each(["Brown", "Mr"])("does not end a sentence after Mr. when %j is selected", (word) => {
    expect(sentence("Mr. Brown went home. He slept.", word)).toBe("Mr. Brown went home.");
  });

  it.each(["Mr", "Mrs", "Ms", "Dr", "Prof", "St", "vs", "e.g", "i.e"])(
    "does not end a sentence after %s.",
    (abbreviation) => {
      const text = `We met ${abbreviation}. Smith there. He slept.`;

      expect(sentence(text, "Smith")).toBe(`We met ${abbreviation}. Smith there.`);
    }
  );

  it("knows an abbreviation after an opening bracket", () => {
    const text = "Bring fruit (e.g. apples) today. Thanks.";

    expect(sentence(text, "apples")).toBe("Bring fruit (e.g. apples) today.");
  });

  it.each(["best", "Sms"])("still ends a sentence after %s.", (word) => {
    expect(sentence(`She is the ${word}. He slept.`, "slept")).toBe("He slept.");
  });
});
