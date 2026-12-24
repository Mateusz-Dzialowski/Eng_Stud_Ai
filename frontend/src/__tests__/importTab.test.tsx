import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    sendTutorMessage: vi.fn<ApiClient["sendTutorMessage"]>(),
    generateGrammarQuiz: vi.fn<ApiClient["generateGrammarQuiz"]>(),
    listReadings: vi.fn<ApiClient["listReadings"]>(async () => []),
    createReading: vi.fn<ApiClient["createReading"]>(),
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

describe.skip("ImportTab", () => {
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
