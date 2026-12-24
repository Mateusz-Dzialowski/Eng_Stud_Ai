import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ApiClientError, createApiClient, type FetchLike } from "../api";
import { LanguageContext } from "../i18n/language";
import { ImportTab } from "../tabs/ImportTab";
import type { ApiClient } from "../types";
import { extractVocabulary, hasPolishLetters } from "../vocabImport";

afterEach(() => {
  cleanup();
});

/** The methods the Import tab needs; any other call fails the test. */
function createMockApi() {
  const mocks = {
    findKnownFronts: vi.fn<ApiClient["findKnownFronts"]>(async () => []),
    checkEnglishWords: vi.fn<ApiClient["checkEnglishWords"]>(async (words) => words),
    translateWords: vi.fn<ApiClient["translateWords"]>(async (items) => ({
      translations: items.map(({ word }) => ({ word, back: `pl-${word}` })),
    })),
    createCards: vi.fn<ApiClient["createCards"]>(async ({ cards }) => ({
      created: cards.length,
      skipped: [],
    })),
  };
  return { ...mocks, api: mocks as Partial<ApiClient> as ApiClient };
}

/** Different words of letters only: "itemaa", "itemab", ... */
function words(count: number): string[] {
  const letter = (n: number) => String.fromCharCode("a".charCodeAt(0) + n);
  return Array.from({ length: count }, (_, i) => `item${letter(Math.floor(i / 26))}${letter(i % 26)}`);
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const checkbox = (word: string) =>
  screen.queryByRole<HTMLInputElement>("checkbox", { name: `Select ${word}` });
const select = (word: string) => fireEvent.click(checkbox(word)!);
/** Words of the shown rows; the "Select all" box above the list is not one of them. */
const listed = () =>
  within(screen.getByRole("list"))
    .getAllByRole("checkbox")
    .map((box) => box.getAttribute("aria-label")!.replace("Select ", ""));

async function findWords(text: string) {
  fireEvent.click(screen.getByRole("radio", { name: "Text" }));
  fireEvent.change(screen.getByRole("textbox", { name: "English text" }), {
    target: { value: text },
  });
  click("Find words");
  await screen.findAllByRole("checkbox");
}

async function reviewList(list: string) {
  fireEvent.click(screen.getByRole("radio", { name: "Word list" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Word list" }), {
    target: { value: list },
  });
  click("Review words");
  await screen.findAllByRole("checkbox");
}

const sentFronts = (createCards: ReturnType<typeof createMockApi>["createCards"]) =>
  createCards.mock.calls.flatMap(([input]) => input.cards.map((card) => card.front));

describe("ImportTab pages", () => {
  it("shows 25 words on a page", async () => {
    const all = words(30);
    render(<ImportTab api={createMockApi().api} />);
    await findWords(all.join(" "));

    expect(listed()).toEqual(all.slice(0, 25));
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    click("Next");
    expect(listed()).toEqual(all.slice(25));
    click("Previous");
    expect(listed()).toEqual(all.slice(0, 25));
  });

  it("has no page bar for 25 words", async () => {
    render(<ImportTab api={createMockApi().api} />);
    await findWords(words(25).join(" "));

    expect(listed()).toHaveLength(25);
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("translates and saves the selected words of all pages", async () => {
    const all = words(30);
    const mock = createMockApi();
    render(<ImportTab api={mock.api} />);
    await findWords(all.join(" "));

    select(all[0]!);
    click("Next");
    select(all[29]!);
    click("Previous");
    expect(checkbox(all[0]!)!.checked).toBe(true);

    click("Translate");
    await waitFor(() => expect(mock.translateWords).toHaveBeenCalledTimes(1));
    expect(mock.translateWords.mock.calls[0]![0].map((item) => item.word)).toEqual([
      all[0],
      all[29],
    ]);
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false)
    );
    click("Save");

    await screen.findByText(/Saved 2, skipped 0/);
    expect(sentFronts(mock.createCards)).toEqual([all[0], all[29]]);
  });

  it("saves a whole word list, not only the shown page", async () => {
    const all = words(30);
    const mock = createMockApi();
    render(<ImportTab api={mock.api} />);
    await reviewList(all.map((word) => `${word} - tekst`).join("\n"));
    expect(listed()).toHaveLength(25);

    click("Save");

    await screen.findByText(/Saved 30, skipped 0/);
    expect(sentFronts(mock.createCards)).toEqual(all);
  });

  it("moves to the last existing page when saved words leave the list", async () => {
    const all = words(55);
    render(<ImportTab api={createMockApi().api} />);
    await findWords(all.join(" "));
    click("Next");
    click("Next");
    expect(screen.getByText("Page 3 of 3")).toBeTruthy();

    for (const word of all.slice(50)) select(word);
    click("Translate");
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false)
    );
    click("Save");

    expect(await screen.findByText("Page 2 of 2")).toBeTruthy();
    expect(listed()).toEqual(all.slice(25, 50));
  });

  it("goes back to page 1 when words are read again", async () => {
    const all = words(30);
    render(<ImportTab api={createMockApi().api} />);
    await findWords(all.join(" "));
    click("Next");
    expect(listed()).toEqual(all.slice(25));

    click("Find words");

    expect(await screen.findByText("Page 1 of 2")).toBeTruthy();
    expect(listed()).toEqual(all.slice(0, 25));
  });
});

describe("Polish words in an imported text", () => {
  const text = "The river flows. żółw, rzeka, smartphone.";

  it("finds Polish letters", () => {
    for (const letter of "ąćęłńóśźżĄĆĘŁŃÓŚŹŻ") {
      expect(hasPolishLetters(`a ${letter} b`), letter).toBe(true);
    }
    // A letter followed by a combining mark, as some PDF files write it.
    expect(hasPolishLetters("z\u0307aba")).toBe(true);
    expect(hasPolishLetters("The river - rzeka, a café in Zürich.")).toBe(false);
    expect(hasPolishLetters("")).toBe(false);
  });

  it("leaves out words with a Polish letter", () => {
    const found = extractVocabulary("River rzeka. Żółw, Łódź, gęś, z\u0307aba. Cat café.");

    expect(found.candidates.map((c) => c.word).sort()).toEqual(["café", "cat", "river", "rzeka"]);
    expect(found.totalUnique).toBe(4);
  });

  it("puts unrecognized words at the end, not selected and marked", async () => {
    const mock = createMockApi();
    mock.checkEnglishWords.mockImplementation(async (asked) =>
      asked.filter((word) => word !== "rzeka" && word !== "smartphone")
    );
    render(<ImportTab api={mock.api} />);

    await findWords("Smartphone rzeka żółw. The river flows.");
    click("Show words that may not be English (2)");

    expect(mock.checkEnglishWords).toHaveBeenCalledTimes(1);
    expect([...mock.checkEnglishWords.mock.calls[0]![0]].sort()).toEqual([
      "flows",
      "river",
      "rzeka",
      "smartphone",
    ]);
    expect(listed()).toEqual(["river", "flows", "smartphone", "rzeka"]);
    expect(screen.getAllByText("(maybe not English)")).toHaveLength(2);
    for (const word of ["smartphone", "rzeka"]) {
      const row = checkbox(word)!.closest("li")!;
      expect(row.textContent).toContain("(maybe not English)");
      expect(checkbox(word)!.checked).toBe(false);
    }
  });

  it("marks them in Polish", async () => {
    const mock = createMockApi();
    mock.checkEnglishWords.mockResolvedValue([]);
    render(
      <LanguageContext.Provider value="pl">
        <ImportTab api={mock.api} />
      </LanguageContext.Provider>
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Tekst po angielsku" }), {
      target: { value: "rzeka żółw" },
    });
    click("Znajdź słówka");

    fireEvent.click(
      await screen.findByRole("button", { name: "Pokaż słowa, które mogą nie być angielskie (1)" })
    );
    expect(screen.getByText("(może nie po angielsku)")).toBeTruthy();
  });

  it("imports all other words when the check fails", async () => {
    const mock = createMockApi();
    mock.checkEnglishWords.mockRejectedValue(new ApiClientError(500, "Disk full"));
    render(<ImportTab api={mock.api} />);

    await findWords(text);

    expect(mock.checkEnglishWords).toHaveBeenCalledTimes(1);
    expect(listed()).toEqual(["river", "flows", "rzeka", "smartphone"]);
    expect(screen.queryByText("(maybe not English)")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not ask the server about a text without Polish letters", async () => {
    const mock = createMockApi();
    render(<ImportTab api={mock.api} />);

    await findWords("The river flows. An apple falls.");

    expect(mock.checkEnglishWords).not.toHaveBeenCalled();
    expect(screen.queryByText("(maybe not English)")).toBeNull();
  });

  it("does not filter a word list", async () => {
    const mock = createMockApi();
    render(<ImportTab api={mock.api} />);

    await reviewList("żółw - turtle\nrzeka");

    expect(listed()).toEqual(["żółw", "rzeka"]);
    expect(mock.checkEnglishWords).not.toHaveBeenCalled();
  });
});

describe("ApiClient.checkEnglishWords", () => {
  const answer = (english: string[]) =>
    vi.fn<FetchLike>(async () => new Response(JSON.stringify({ english })));

  it("posts the words and returns the English ones", async () => {
    const fetchMock = answer(["river"]);

    await expect(createApiClient(fetchMock).checkEnglishWords(["river", "rzeka"])).resolves.toEqual(
      ["river"]
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/words/check");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ words: ["river", "rzeka"] });
  });

  it("accepts 500 words and rejects 501 or none without a request", async () => {
    const fetchMock = answer([]);
    const client = createApiClient(fetchMock);

    await expect(client.checkEnglishWords(words(500))).resolves.toEqual([]);
    await expect(client.checkEnglishWords(words(501))).rejects.toThrow(/1 to 500/);
    await expect(client.checkEnglishWords([])).rejects.toThrow(/1 to 500/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("ImportTab hides words that may not be English", () => {
  /** Asks for a text with Polish letters; the server knows only words starting with "item". */
  function findMixed(content: string, api = createMockApi()) {
    api.checkEnglishWords.mockImplementation(async (asked) =>
      asked.filter((word) => word.startsWith("item"))
    );
    render(<ImportTab api={api.api} />);
    fireEvent.change(screen.getByRole("textbox", { name: "English text" }), {
      target: { value: `${content} żółw` },
    });
    click("Find words");
    return api;
  }

  const toggle = (count: number) =>
    screen.getByRole<HTMLButtonElement>("button", {
      name: `Show words that may not be English (${count})`,
    });
  const findToggle = (count: number) =>
    screen.findByRole("button", { name: `Show words that may not be English (${count})` });
  const shown = () => (screen.queryAllByRole("checkbox").length === 0 ? [] : listed());

  it("shows them only while the button is pressed", async () => {
    findMixed("itemaa rzeka itemab kot");
    await findToggle(2);

    expect(shown()).toEqual(["itemaa", "itemab"]);
    expect(toggle(2).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(toggle(2));
    expect(shown()).toEqual(["itemaa", "itemab", "rzeka", "kot"]);
    expect(toggle(2).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(toggle(2));
    expect(shown()).toEqual(["itemaa", "itemab"]);
  });

  it("counts pages without the hidden words", async () => {
    findMixed(`${words(25).join(" ")} rzeka`);
    await findToggle(1);

    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    fireEvent.click(toggle(1));
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    click("Next");
    expect(listed()).toEqual(["rzeka"]);
    fireEvent.click(toggle(1));
    expect(listed()).toEqual(words(25));
  });

  it("keeps a selected one on the list, and saves it", async () => {
    const mock = findMixed("itemaa rzeka kot");
    await findToggle(2);
    fireEvent.click(toggle(2));
    select("rzeka");
    fireEvent.click(toggle(2));

    expect(shown()).toEqual(["itemaa", "rzeka"]);
    expect(checkbox("rzeka")!.checked).toBe(true);
    expect(toggle(2)).toBeTruthy();

    click("Translate");
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false)
    );
    click("Save");

    await screen.findByText(/Saved 1, skipped 0/);
    expect(sentFronts(mock.createCards)).toEqual(["rzeka"]);
    expect(toggle(1)).toBeTruthy();
  });

  it("shows the button also when every word is hidden", async () => {
    findMixed("rzeka kot");
    await findToggle(2);

    expect(shown()).toEqual([]);
    fireEvent.click(toggle(2));
    expect(shown()).toEqual(["rzeka", "kot"]);
  });

  it("hides them again when words are read again", async () => {
    findMixed("itemaa rzeka");
    await findToggle(1);
    fireEvent.click(toggle(1));

    click("Find words");

    await waitFor(() => expect(toggle(1).getAttribute("aria-pressed")).toBe("false"));
    expect(shown()).toEqual(["itemaa"]);
  });

  it("has no button when there is nothing to hide", async () => {
    render(<ImportTab api={createMockApi().api} />);
    await findWords("The river flows. żółw");

    expect(screen.queryByRole("button", { name: /may not be English/ })).toBeNull();
  });

  it("names the button in Polish", async () => {
    const mock = createMockApi();
    mock.checkEnglishWords.mockResolvedValue([]);
    render(
      <LanguageContext.Provider value="pl">
        <ImportTab api={mock.api} />
      </LanguageContext.Provider>
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Tekst po angielsku" }), {
      target: { value: "rzeka żółw" },
    });
    click("Znajdź słówka");

    expect(
      await screen.findByRole("button", { name: "Pokaż słowa, które mogą nie być angielskie (1)" })
    ).toBeTruthy();
  });
});

describe.skip("ImportTab selects all words", () => {
  const selectAll = (count: number) =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: `Select all (${count})` });
  const saveButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });

  /** Asks for a text with Polish letters; the server knows only words starting with "item". */
  async function findMixed(content: string) {
    const mock = createMockApi();
    mock.checkEnglishWords.mockImplementation(async (asked) =>
      asked.filter((word) => word.startsWith("item"))
    );
    render(<ImportTab api={mock.api} />);
    await findWords(`${content} żółw`);
    return mock;
  }

  it("selects the words of all pages, which are then translated and saved", async () => {
    const all = words(30);
    const mock = createMockApi();
    render(<ImportTab api={mock.api} />);
    await findWords(all.join(" "));

    fireEvent.click(selectAll(30));

    expect(selectAll(30).checked).toBe(true);
    expect(checkbox(all[0]!)!.checked).toBe(true);
    click("Next");
    expect(checkbox(all[29]!)!.checked).toBe(true);

    // 12 words per request.
    for (const calls of [1, 2, 3]) {
      await waitFor(() =>
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name: /^Translate/ }).disabled
        ).toBe(false)
      );
      fireEvent.click(screen.getByRole("button", { name: /^Translate/ }));
      await waitFor(() => expect(mock.translateWords).toHaveBeenCalledTimes(calls));
    }
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    click("Save");

    await screen.findByText(/Saved 30, skipped 0/);
    expect(sentFronts(mock.createCards)).toEqual(all);
  });

  it("clears all of them when all are selected", async () => {
    const all = words(30);
    render(<ImportTab api={createMockApi().api} />);
    await findWords(all.join(" "));

    fireEvent.click(selectAll(30));
    fireEvent.click(selectAll(30));

    expect(selectAll(30).checked).toBe(false);
    expect(selectAll(30).indeterminate).toBe(false);
    expect(checkbox(all[0]!)!.checked).toBe(false);
    click("Next");
    expect(checkbox(all[29]!)!.checked).toBe(false);
  });

  it("is indeterminate for a part of the words, and then selects the rest", async () => {
    const all = words(30);
    render(<ImportTab api={createMockApi().api} />);
    await findWords(all.join(" "));
    expect(selectAll(30).indeterminate).toBe(false);

    select(all[0]!);
    expect(selectAll(30).indeterminate).toBe(true);
    expect(selectAll(30).checked).toBe(false);

    fireEvent.click(selectAll(30));
    expect(selectAll(30).indeterminate).toBe(false);
    expect(selectAll(30).checked).toBe(true);
    expect(checkbox(all[0]!)!.checked).toBe(true);
    expect(checkbox(all[1]!)!.checked).toBe(true);
  });

  it("does not change meanings or examples", async () => {
    render(<ImportTab api={createMockApi().api} />);
    await reviewList("river - rzeka - The river flows.\nflows");
    const values = () =>
      within(screen.getByRole("list"))
        .getAllByRole<HTMLInputElement>("textbox")
        .map((input) => input.value);
    const before = values();

    fireEvent.click(selectAll(2));
    expect(checkbox("river")!.checked).toBe(false);
    fireEvent.click(selectAll(2));

    expect(checkbox("river")!.checked).toBe(true);
    expect(values()).toEqual(before);
  });

  it("leaves hidden words that may not be English", async () => {
    await findMixed("itemaa rzeka itemab");

    fireEvent.click(selectAll(2));

    expect(selectAll(2).checked).toBe(true);
    click("Show words that may not be English (1)");
    expect(checkbox("rzeka")!.checked).toBe(false);
    expect(selectAll(3).indeterminate).toBe(true);
  });

  it("selects those words too while they are shown", async () => {
    await findMixed("itemaa rzeka");
    click("Show words that may not be English (1)");

    fireEvent.click(selectAll(2));
    expect(checkbox("rzeka")!.checked).toBe(true);

    // A selected word is never hidden.
    click("Show words that may not be English (1)");
    expect(selectAll(2).checked).toBe(true);
    fireEvent.click(selectAll(2));
    expect(checkbox("rzeka")).toBeNull();
    expect(selectAll(1).checked).toBe(false);
  });

  it("is not there when the list shows no words", async () => {
    const mock = createMockApi();
    mock.checkEnglishWords.mockResolvedValue([]);
    render(<ImportTab api={mock.api} />);
    expect(screen.queryByRole("checkbox", { name: /Select all/ })).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "English text" }), {
      target: { value: "rzeka żółw" },
    });
    click("Find words");
    await screen.findByRole("button", { name: "Show words that may not be English (1)" });

    expect(screen.queryByRole("checkbox", { name: /Select all/ })).toBeNull();
  });

  it("is disabled while saving", async () => {
    const mock = createMockApi();
    mock.createCards.mockImplementation(() => new Promise(() => {}));
    render(<ImportTab api={mock.api} />);
    await reviewList("river - rzeka");
    expect(selectAll(1).disabled).toBe(false);

    click("Save");

    expect(selectAll(1).disabled).toBe(true);
  });

  it("is named in Polish", async () => {
    render(
      <LanguageContext.Provider value="pl">
        <ImportTab api={createMockApi().api} />
      </LanguageContext.Provider>
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Tekst po angielsku" }), {
      target: { value: "river flows" },
    });
    click("Znajdź słówka");

    expect(
      await screen.findByRole("checkbox", { name: "Zaznacz wszystkie (2)" })
    ).toBeTruthy();
  });
});
