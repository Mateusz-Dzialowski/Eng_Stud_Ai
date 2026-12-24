import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiClientError } from "../api";
import { ReadingTab } from "../tabs/ReadingTab";
import type { ApiClient, ReadingPassage, TranslationResult } from "../types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const XSS = "<img src=x onerror=alert(1)>";
const LOOKING_UP = "Looking up the meaning...";

const passage: ReadingPassage = {
  id: 3,
  title: "My pet",
  level: "",
  body: "The curious cat sleeps all day. Never give up, my friend!",
  created_at_utc_sec: 0,
};

const otherPassage: ReadingPassage = {
  ...passage,
  id: 4,
  title: "Weather",
  body: "Heavy rain falls.",
};

function createMockApi(passages = [passage]) {
  return {
    getHealth: vi.fn<ApiClient["getHealth"]>(),
    listCards: vi.fn<ApiClient["listCards"]>(),
    createCard: vi.fn<ApiClient["createCard"]>(async (input) => ({
      id: 1,
      front: input.front,
      back: input.back,
      example: input.example ?? "",
      source: input.source ?? "",
      repetitions: 0,
      interval_days: 0,
      ease_factor: 2.5,
      next_review_utc_sec: 0,
    })),
    reviewCard: vi.fn<ApiClient["reviewCard"]>(),
    deleteCard: vi.fn<ApiClient["deleteCard"]>(async () => undefined),
    sendTutorMessage: vi.fn<ApiClient["sendTutorMessage"]>(),
    generateGrammarQuiz: vi.fn<ApiClient["generateGrammarQuiz"]>(),
    listReadings: vi.fn<ApiClient["listReadings"]>(async () => passages),
    createReading: vi.fn<ApiClient["createReading"]>(),
    listWords: vi.fn<ApiClient["listWords"]>(async () => ({ total: 0, cards: [] })),
    checkEnglishWords: vi.fn<ApiClient["checkEnglishWords"]>(async (words) => words),
    findKnownFronts: vi.fn<ApiClient["findKnownFronts"]>(async () => []),
    createCards: vi.fn<ApiClient["createCards"]>(),
    generateVocab: vi.fn<ApiClient["generateVocab"]>(),
    translateWords: vi.fn<ApiClient["translateWords"]>(async (items) => ({
      translations: items.map(({ word }) => ({ word, back: `pl-${word}` })),
    })),
  };
}

type MockApi = ReturnType<typeof createMockApi>;

/** Makes every translation wait until the test calls answer() or fail() for its word. */
function holdTranslations(api: MockApi) {
  const waiting = new Map<
    string,
    { resolve(result: TranslationResult): void; reject(error: Error): void }
  >();
  api.translateWords.mockImplementation(
    ([item]) =>
      new Promise((resolve, reject) => {
        waiting.set(item!.word, { resolve, reject });
      })
  );
  return {
    answer: (word: string) =>
      act(async () =>
        waiting.get(word)!.resolve({ translations: [{ word, back: `pl-${word}` }] })
      ),
    fail: (word: string) =>
      act(async () => waiting.get(word)!.reject(new ApiClientError(503, "The model is busy"))),
  };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const queryButton = (name: string) => screen.queryByRole("button", { name });
const backField = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Back / Meaning" });
const exampleField = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Example (optional)" });

function click(name: string) {
  fireEvent.click(button(name));
}

function type(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } });
}

async function openPassage(api: MockApi) {
  const view = render(<ReadingTab api={api} />);
  await screen.findByRole("button", { name: passage.title });
  return view;
}

async function waitForMeaning(meaning: string) {
  await waitFor(() => expect(backField().value).toBe(meaning));
}

const translatedWords = (api: MockApi) =>
  api.translateWords.mock.calls.flatMap(([items]) => items.map((item) => item.word));

describe("Word meaning in ReadingTab", () => {
  it("looks up the clicked word with its sentence and checks the flashcards", async () => {
    const api = createMockApi();
    await openPassage(api);

    click("give");

    expect(api.translateWords.mock.calls).toEqual([
      [[{ word: "give", context: "Never give up, my friend!" }]],
    ]);
    expect(api.findKnownFronts.mock.calls).toEqual([[["give"]]]);
    await waitForMeaning("pl-give");
  });

  it("fills in the meaning and the sentence and saves them as a card", async () => {
    const api = createMockApi();
    await openPassage(api);

    click("give");
    await waitForMeaning("pl-give");
    expect(screen.queryByText(LOOKING_UP)).toBeNull();
    expect(exampleField().value).toBe("Never give up, my friend!");
    click("Save card");

    await waitFor(() =>
      expect(api.createCard).toHaveBeenCalledWith({
        front: "give",
        back: "pl-give",
        example: "Never give up, my friend!",
        source: "reading",
      })
    );
  });

  it("shortens a long sentence for the lookup but not for the example", async () => {
    const longSentence = `Yesterday${" we walked home slowly".repeat(9)} tired.`; // 214 bytes
    const api = createMockApi([{ ...passage, body: longSentence }]);
    await openPassage(api);

    click("tired");

    const context = api.translateWords.mock.calls[0]?.[0][0]?.context ?? "";
    expect(context).toContain("tired");
    expect(context.length).toBeLessThanOrEqual(160);
    expect(exampleField().value).toBe(longSentence);
    await waitForMeaning("pl-tired");
  });

  it("lets the learner type and save a meaning while waiting", async () => {
    const api = createMockApi();
    holdTranslations(api);
    await openPassage(api);

    click("give");
    expect(screen.getByText(LOOKING_UP).closest('[role="status"]')).not.toBeNull();
    type(backField(), "dawać");
    click("Save card");

    await waitFor(() =>
      expect(api.createCard).toHaveBeenCalledWith(
        expect.objectContaining({ front: "give", back: "dawać", source: "reading" })
      )
    );
  });

  it("does not overwrite a meaning typed by the learner", async () => {
    const api = createMockApi();
    const translations = holdTranslations(api);
    await openPassage(api);

    click("give");
    type(backField(), "dawać");
    expect(translatedWords(api)).toEqual(["give"]);
    await translations.answer("give");

    expect(screen.queryByText(LOOKING_UP)).toBeNull();
    expect(backField().value).toBe("dawać");
  });

  it.each<[string, () => Promise<TranslationResult>]>([
    ["a busy model", () => Promise.reject(new ApiClientError(503, "The model is busy"))],
    ["a bad model reply", () => Promise.reject(new ApiClientError(502, "Invalid model reply"))],
    ["a network failure", () => Promise.reject(new ApiClientError(0, "Cannot reach the server"))],
    ["an empty list of translations", () => Promise.resolve({ translations: [] })],
  ])("after %s offers another try and still saves by hand", async (_name, translate) => {
    const api = createMockApi();
    api.translateWords.mockImplementation(translate);
    await openPassage(api);

    click("give");
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
    expect(button("Try again")).toBeTruthy();
    expect(screen.queryByText(LOOKING_UP)).toBeNull();

    type(backField(), "dawać");
    click("Save card");
    await waitFor(() =>
      expect(api.createCard).toHaveBeenCalledWith(
        expect.objectContaining({ front: "give", back: "dawać" })
      )
    );
  });

  it("looks up the same word again after Try again", async () => {
    const api = createMockApi();
    api.translateWords.mockRejectedValueOnce(new ApiClientError(503, "The model is busy"));
    await openPassage(api);

    click("give");
    await screen.findByRole("alert");
    click("Try again");

    await waitForMeaning("pl-give");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(translatedWords(api)).toEqual(["give", "give"]);
  });

  it("shows the meaning of a known word but does not save it again", async () => {
    const api = createMockApi();
    api.findKnownFronts.mockResolvedValue(["give"]);
    await openPassage(api);

    click("give");

    expect(await screen.findByText(/Already in your flashcards/)).toBeTruthy();
    await waitForMeaning("pl-give");
    expect(button("Save card").disabled).toBe(true);
  });

  it("still saves when the flashcard check fails", async () => {
    const api = createMockApi();
    api.findKnownFronts.mockRejectedValue(new ApiClientError(0, "Cannot reach the server"));
    await openPassage(api);

    click("give");
    await waitForMeaning("pl-give");
    click("Save card");

    await waitFor(() => expect(api.createCard).toHaveBeenCalledTimes(1));
  });

  it("extends the phrase, looks it up and resets it", async () => {
    const api = createMockApi();
    await openPassage(api);

    click("give");
    await waitForMeaning("pl-give");
    click("Add next word");
    await waitForMeaning("pl-give up");
    expect(api.translateWords).toHaveBeenLastCalledWith([
      { word: "give up", context: "Never give up, my friend!" },
    ]);
    expect(api.findKnownFronts).toHaveBeenLastCalledWith(["give up"]);

    click("Add previous word");
    await waitForMeaning("pl-Never give up");
    click("Reset");
    await waitForMeaning("pl-give");
  });

  it("offers only the directions in which the phrase can grow", async () => {
    await openPassage(createMockApi());

    click("The");
    expect(queryButton("Add previous word")).toBeNull();
    expect(queryButton("Add next word")).not.toBeNull();

    click("up");
    expect(queryButton("Add previous word")).not.toBeNull();
    expect(queryButton("Add next word")).toBeNull();
    await waitForMeaning("pl-up");
  });

  it("marks every word of the selected phrase", async () => {
    await openPassage(createMockApi());

    click("give");
    expect(button("give").getAttribute("aria-pressed")).toBe("true");
    expect(button("up").getAttribute("aria-pressed")).not.toBe("true");

    click("Add next word");
    expect(button("give").getAttribute("aria-pressed")).toBe("true");
    expect(button("up").getAttribute("aria-pressed")).toBe("true");
    await waitForMeaning("pl-give up");
  });

  it("translates one word at a time and shows only the newest one", async () => {
    const api = createMockApi();
    const translations = holdTranslations(api);
    await openPassage(api);

    click("curious");
    click("cat");
    click("sleeps");
    expect(translatedWords(api)).toEqual(["curious"]);

    await translations.answer("curious");
    expect(translatedWords(api)).toEqual(["curious", "sleeps"]);
    expect(backField().value).toBe("");

    await translations.answer("sleeps");
    expect(backField().value).toBe("pl-sleeps");
  });

  it("drops the old meaning after another passage is opened", async () => {
    const api = createMockApi([passage, otherPassage]);
    const translations = holdTranslations(api);
    await openPassage(api);

    click("give");
    click("Weather");
    click("rain");
    // The server still works on the first word, so the second one has to wait.
    expect(translatedWords(api)).toEqual(["give"]);

    await translations.answer("give");
    expect(backField().value).toBe("");
    await translations.answer("rain");
    expect(backField().value).toBe("pl-rain");
  });

  it.each(["answer", "fail"] as const)(
    "stays quiet when a lookup ends after unmounting (%s)",
    async (ending) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const api = createMockApi();
      const translations = holdTranslations(api);
      const { unmount } = await openPassage(api);

      click("cat");
      click("sleeps");
      expect(translatedWords(api)).toEqual(["cat"]);
      unmount();
      await translations[ending]("cat");

      expect(translatedWords(api)).toEqual(["cat"]);
      expect(consoleError).not.toHaveBeenCalled();
    }
  );

  it("shows HTML in a translation as plain text", async () => {
    const api = createMockApi();
    api.translateWords.mockResolvedValue({ translations: [{ word: "give", back: XSS }] });
    const { container } = await openPassage(api);

    click("give");

    await waitForMeaning(XSS);
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("Word meaning review fixes: clicking the selected word again", () => {
  it("keeps the typed meaning and example and asks only once", async () => {
    const api = createMockApi();
    await openPassage(api);
    click("give");
    await waitForMeaning("pl-give");
    type(backField(), "dawać");
    type(exampleField(), "My own example.");

    click("give");

    expect(backField().value).toBe("dawać");
    expect(exampleField().value).toBe("My own example.");
    expect(translatedWords(api)).toEqual(["give"]);
    expect(api.findKnownFronts).toHaveBeenCalledTimes(1);
  });

  it("sends no second lookup when the first one is still running", async () => {
    const api = createMockApi();
    const translations = holdTranslations(api);
    await openPassage(api);

    click("give");
    click("give");
    await translations.answer("give");

    expect(translatedWords(api)).toEqual(["give"]);
    expect(backField().value).toBe("pl-give");
  });

  it("still selects the word alone when a phrase is selected", async () => {
    const api = createMockApi();
    await openPassage(api);
    click("give");
    click("Add next word");
    await waitForMeaning("pl-give up");

    click("give");

    await waitForMeaning("pl-give");
    expect(button("up").getAttribute("aria-pressed")).not.toBe("true");
  });
});
