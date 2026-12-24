import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ApiClientError } from "../api";
import { App } from "../App";
import type { openPdf, PdfTextDocument } from "../pdfText";
import { ImportTab } from "../tabs/ImportTab";
import type { ApiClient } from "../types";

afterEach(() => {
  cleanup();
});

const XSS = "<img src=x onerror=alert(1)>";

function createMockApi() {
  return {
    getHealth: vi.fn<ApiClient["getHealth"]>(async () => ({ ok: true, llm_available: true })),
    listCards: vi.fn<ApiClient["listCards"]>(async () => []),
    createCard: vi.fn<ApiClient["createCard"]>(),
    reviewCard: vi.fn<ApiClient["reviewCard"]>(),
    deleteCard: vi.fn<ApiClient["deleteCard"]>(async () => undefined),
    sendTutorMessage: vi.fn<ApiClient["sendTutorMessage"]>(),
    generateGrammarQuiz: vi.fn<ApiClient["generateGrammarQuiz"]>(),
    listReadings: vi.fn<ApiClient["listReadings"]>(async () => []),
    createReading: vi.fn<ApiClient["createReading"]>(),
    listWords: vi.fn<ApiClient["listWords"]>(async () => ({ total: 0, cards: [] })),
    checkEnglishWords: vi.fn<ApiClient["checkEnglishWords"]>(async (words) => words),
    findKnownFronts: vi.fn<ApiClient["findKnownFronts"]>(async () => []),
    createCards: vi.fn<ApiClient["createCards"]>(async ({ cards }) => ({
      created: cards.length,
      skipped: [],
    })),
    translateWords: vi.fn<ApiClient["translateWords"]>(async (items) => ({
      translations: items.map(({ word }) => ({ word, back: `pl-${word}` })),
    })),
    generateVocab: vi.fn<ApiClient["generateVocab"]>(async () => ({ created: [], skipped: [] })),
  };
}

function type(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } });
}

function click(role: "button" | "radio" | "tab" | "checkbox", name: string) {
  fireEvent.click(screen.getByRole(role, { name }));
}

const meaning = (word: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: `Meaning of ${word}` });

const checkbox = (word: string) =>
  screen.queryByRole<HTMLInputElement>("checkbox", { name: `Select ${word}` });

async function findWords(text: string) {
  click("radio", "Text");
  type(screen.getByRole("textbox", { name: "English text" }), text);
  click("button", "Find words");
  await screen.findAllByRole("checkbox");
}

async function reviewList(list: string) {
  click("radio", "Word list");
  type(screen.getByRole("textbox", { name: "Word list" }), list);
  click("button", "Review words");
  await screen.findAllByRole("checkbox");
}

describe("ImportTab", () => {
  it("offers three source modes", () => {
    render(<ImportTab api={createMockApi()} />);

    click("radio", "File");
    expect(screen.getByLabelText("Choose file")).toBeTruthy();
    click("radio", "Text");
    expect(screen.getByRole("textbox", { name: "English text" })).toBeTruthy();
    click("radio", "Word list");
    expect(screen.getByRole("textbox", { name: "Word list" })).toBeTruthy();
  });

  it("imports words from a text: hide known, select, translate, save", async () => {
    const api = createMockApi();
    api.findKnownFronts.mockResolvedValue(["apple"]);
    render(<ImportTab api={api} />);

    await findWords("The river flows. An apple falls.");

    expect(api.findKnownFronts.mock.calls[0]![0]).toEqual(
      expect.arrayContaining(["river", "flows", "apple", "falls"])
    );
    expect(checkbox("apple")).toBeNull();
    expect(checkbox("river")!.checked).toBe(false);

    click("checkbox", "Select river");
    click("checkbox", "Select flows");
    type(meaning("flows"), "płynie");
    click("button", "Translate");

    await waitFor(() => expect(meaning("river").value).toBe("pl-river"));
    expect(meaning("flows").value).toBe("płynie");
    expect(meaning("falls").value).toBe("");
    expect(api.translateWords.mock.calls[0]![0]).toEqual([
      { word: "river", context: "The river flows." },
    ]);

    click("button", "Save");

    expect(await screen.findByText(/Saved 2, skipped 0/)).toBeTruthy();
    expect(api.createCards).toHaveBeenCalledTimes(1);
    expect(api.createCards.mock.calls[0]![0]).toEqual({
      source: expect.any(String),
      cards: [
        { front: "river", back: "pl-river", example: "The river flows." },
        { front: "flows", back: "płynie", example: "The river flows." },
      ],
    });
    expect(checkbox("river")).toBeNull();
    expect(checkbox("falls")).not.toBeNull();
  });

  it("turns a word list straight into a selected review list", async () => {
    const api = createMockApi();
    api.createCards.mockResolvedValue({ created: 1, skipped: ["river"] });
    render(<ImportTab api={api} />);

    await reviewList("apple - jabłko\nriver - rzeka");

    expect(checkbox("apple")!.checked).toBe(true);
    expect(meaning("apple").value).toBe("jabłko");
    expect(meaning("river").value).toBe("rzeka");

    click("button", "Save");

    expect(await screen.findByText(/Saved 1, skipped 1/)).toBeTruthy();
    expect(api.translateWords).not.toHaveBeenCalled();
  });

  it("shows the page count of a PDF and extracts its text", async () => {
    const extractText = vi.fn<PdfTextDocument["extractText"]>(async () => ({
      text: "The river flows.",
      truncated: false,
    }));
    const close = vi.fn(async () => {});
    const openPdfImpl = vi.fn<typeof openPdf>(async () => ({ pageCount: 3, extractText, close }));
    render(<ImportTab api={createMockApi()} openPdfImpl={openPdfImpl} />);
    const file = new File(["%PDF"], "book.pdf", { type: "application/pdf" });
    // jsdom does not implement Blob.arrayBuffer().
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(4) });

    click("radio", "File");
    fireEvent.change(screen.getByLabelText("Choose file"), { target: { files: [file] } });

    expect(await screen.findByText(/3 pages/)).toBeTruthy();
    expect(openPdfImpl).toHaveBeenCalledTimes(1);
    type(screen.getByRole("spinbutton", { name: "First page" }), "2");
    type(screen.getByRole("spinbutton", { name: "Last page" }), "3");
    click("button", "Find words");

    expect(await screen.findByRole("checkbox", { name: "Select river" })).toBeTruthy();
    expect(extractText.mock.calls[0]![0]).toMatchObject({ firstPage: 2, lastPage: 3 });
  });

  it("keeps the learner's edits when translation returns 503", async () => {
    const api = createMockApi();
    api.translateWords.mockRejectedValue(new ApiClientError(503, "LLM is busy"));
    render(<ImportTab api={api} />);
    await reviewList("apple - moje jabłko\nriver");

    click("button", "Translate");

    expect((await screen.findByRole("alert")).textContent).toMatch(/busy/i);
    expect(meaning("apple").value).toBe("moje jabłko");
    expect(meaning("river").value).toBe("");
    expect(checkbox("river")!.checked).toBe(true);
  });

  it("keeps unsaved cards when the second batch fails", async () => {
    const api = createMockApi();
    api.createCards
      .mockResolvedValueOnce({ created: 100, skipped: [] })
      .mockRejectedValueOnce(new ApiClientError(500, "Disk full"));
    render(<ImportTab api={api} />);
    await reviewList(Array.from({ length: 101 }, (_, i) => `word${i} - tekst`).join("\n"));

    click("button", "Save");

    expect((await screen.findByRole("alert")).textContent).toMatch(/Disk full/);
    expect(api.createCards).toHaveBeenCalledTimes(2);
    expect(checkbox("word0")).toBeNull();
    expect(checkbox("word100")).not.toBeNull();
    expect(screen.getByText(/Saved 100, skipped 0/)).toBeTruthy();
  });

  it("renders imported and translated markup as plain text", async () => {
    const api = createMockApi();
    api.translateWords.mockResolvedValue({ translations: [{ word: XSS, back: XSS }] });
    const { container } = render(<ImportTab api={api} />);
    await reviewList(XSS);

    expect(screen.getByText(XSS)).toBeTruthy();
    click("button", "Translate");

    await waitFor(() => expect(meaning(XSS).value).toBe(XSS));
    expect(container.querySelector("img")).toBeNull();
  });

  it("keeps the import state across tab switches", async () => {
    render(<App api={createMockApi()} initialTab="import" />);
    await reviewList("apple - jabłko");
    type(meaning("apple"), "jabłuszko");

    click("tab", "Cards");
    expect(screen.queryByRole("textbox", { name: "Meaning of apple" })).toBeNull();
    click("tab", "Import");

    expect(meaning("apple").value).toBe("jabłuszko");
  });
});

describe("ImportTab review fixes", () => {
  const shownMessages = () =>
    [...screen.queryAllByRole("alert"), ...screen.queryAllByRole("status")]
      .map((element) => element.textContent)
      .join(" ");

  it("merges new words into the review list on repeated Review words", async () => {
    render(<ImportTab api={createMockApi()} />);

    await reviewList("apple - jabłko\n - missing\nriver - rzeka");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Word list" }).value).toBe(
      " - missing"
    );
    await reviewList("mountain - góra");

    expect(meaning("apple").value).toBe("jabłko");
    expect(meaning("river").value).toBe("rzeka");
    expect(meaning("mountain").value).toBe("góra");
  });

  it("does not send a word over the server byte limit to translation", async () => {
    // 45 characters but 90 UTF-8 bytes: the translate endpoint accepts at most 80 bytes.
    const oversized = "ż".repeat(45);
    const api = createMockApi();
    render(<ImportTab api={api} />);
    await reviewList(`${oversized}\nreluctant`);

    click("button", "Translate");

    await waitFor(() => expect(meaning("reluctant").value).toBe("pl-reluctant"));
    expect(api.translateWords).toHaveBeenCalledTimes(1);
    expect(api.translateWords.mock.calls[0]![0]).toEqual([{ word: "reluctant" }]);
    expect(meaning(oversized).value).toBe("");
    expect(shownMessages()).toContain(oversized);
  });

  it("does not send a card over the server byte limit when saving", async () => {
    const api = createMockApi();
    render(<ImportTab api={api} />);
    await reviewList("apple - jabłko\ngiant - wielki");
    // 121 characters but 242 UTF-8 bytes: the server accepts at most 240 bytes.
    type(meaning("giant"), "ł".repeat(121));

    click("button", "Save");

    await waitFor(() => expect(checkbox("apple")).toBeNull());
    expect(api.createCards).toHaveBeenCalledTimes(1);
    expect(api.createCards.mock.calls[0]![0]).toEqual({
      source: "word-list",
      cards: [{ front: "apple", back: "jabłko" }],
    });
    expect(checkbox("giant")).not.toBeNull();
    await waitFor(() => expect(shownMessages()).toContain("giant"));
  });
});

describe.skip("ImportTab without examples", () => {
  const exampleField = () => screen.queryByRole("textbox", { name: /^Example/ });

  it("has no example field for words from a text", async () => {
    render(<ImportTab api={createMockApi()} />);

    await findWords("The river flows.");

    expect(meaning("river")).toBeTruthy();
    expect(exampleField()).toBeNull();
    // The text field above the list keeps the sentence, so only the list is searched.
    expect(within(screen.getByRole("list")).queryByDisplayValue("The river flows.")).toBeNull();
  });

  it("has no example field for a word list", async () => {
    render(<ImportTab api={createMockApi()} />);

    await reviewList("river\trzeka\tThe river is wide.");

    expect(exampleField()).toBeNull();
    expect(screen.queryByDisplayValue("The river is wide.")).toBeNull();
  });

  it("saves words from a text without an example, but translates them with the sentence", async () => {
    const api = createMockApi();
    render(<ImportTab api={api} />);
    await findWords("The river flows.");
    click("checkbox", "Select river");

    click("button", "Translate");
    await waitFor(() => expect(meaning("river").value).toBe("pl-river"));
    expect(api.translateWords.mock.calls[0]![0]).toEqual([
      { word: "river", context: "The river flows." },
    ]);
    click("button", "Save");

    await screen.findByText(/Saved 1, skipped 0/);
    expect(api.createCards.mock.calls[0]![0].cards).toStrictEqual([
      { front: "river", back: "pl-river" },
    ]);
  });

  it("still saves and sends the example typed in a word list", async () => {
    const api = createMockApi();
    render(<ImportTab api={api} />);
    await reviewList("river\t\tThe river is wide.");

    click("button", "Translate");
    await waitFor(() => expect(meaning("river").value).toBe("pl-river"));
    expect(api.translateWords.mock.calls[0]![0]).toEqual([
      { word: "river", context: "The river is wide." },
    ]);
    click("button", "Save");

    await screen.findByText(/Saved 1, skipped 0/);
    expect(api.createCards.mock.calls[0]![0].cards).toStrictEqual([
      { front: "river", back: "pl-river", example: "The river is wide." },
    ]);
  });
});
