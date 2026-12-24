import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ApiClientError, createApiClient, type FetchLike } from "../api";
import { App } from "../App";
import { LanguageContext } from "../i18n/language";
import { WordsTab } from "../tabs/WordsTab";
import type { ApiClient, Card, WordsPage } from "../types";

beforeEach(() => {
  // No test may see a language chosen by another one.
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const XSS = "<img src=x onerror=alert(1)>";

function card(id: number, front = `word${id}`): Card {
  return {
    id,
    front,
    back: `meaning${id}`,
    example: `Example with ${front}.`,
    source: "manual",
    repetitions: 0,
    interval_days: 0,
    ease_factor: 2.5,
    next_review_utc_sec: 0,
  };
}

/** A server with total cards word0, word1, ... */
function pagesOf(total: number) {
  const all = Array.from({ length: total }, (_, i) => card(i));
  return vi.fn<ApiClient["listWords"]>(async ({ offset, limit }) => ({
    total,
    cards: all.slice(offset, offset + limit),
  }));
}

/** Only the method the Words tab needs; any other call fails the test. */
function apiWith(listWords: ApiClient["listWords"]): ApiClient {
  return { listWords } as Partial<ApiClient> as ApiClient;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
/** The data rows, without the header row. */
const rows = () => screen.getAllByRole("row").slice(1);
const headers = () => screen.getAllByRole("columnheader").map((cell) => cell.textContent);

describe("WordsTab", () => {
  it("shows the saved words in a table", async () => {
    const listWords = pagesOf(3);
    render(<WordsTab api={apiWith(listWords)} />);

    expect(await screen.findByRole("table")).toBeTruthy();
    expect(headers()).toEqual(["Word", "Meaning", "Example"]);
    expect(rows()).toHaveLength(3);
    const cells = within(rows()[0]!).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "word0",
      "meaning0",
      "Example with word0.",
    ]);
    const langOf = (text: string) => screen.getByText(text).closest("[lang]")?.getAttribute("lang");
    expect(langOf("word0")).toBe("en");
    expect(langOf("Example with word0.")).toBe("en");
    expect(langOf("meaning0")).not.toBe("en");
    expect(screen.getByText("Words: 3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(listWords.mock.calls[0]![0]).toEqual({ offset: 0, limit: 25 });
  });

  it("moves to the next and the previous page", async () => {
    const listWords = pagesOf(60);
    render(<WordsTab api={apiWith(listWords)} />);
    expect(await screen.findByText("word0")).toBeTruthy();
    expect(rows()).toHaveLength(25);
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();

    click("Next");
    expect(await screen.findByText("word25")).toBeTruthy();
    expect(screen.queryByText("word0")).toBeNull();
    expect(listWords.mock.lastCall![0]).toEqual({ offset: 25, limit: 25 });

    click("Next");
    expect(await screen.findByText("word50")).toBeTruthy();
    expect(rows()).toHaveLength(10);
    expect(screen.getByText("Page 3 of 3")).toBeTruthy();
    expect(screen.getByText("Words: 60")).toBeTruthy();

    click("Previous");
    expect(await screen.findByText("word25")).toBeTruthy();
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
  });

  it.each(["answer", "error"])("ignores a late %s of an older page", async (kind) => {
    const listWords = pagesOf(60);
    render(<WordsTab api={apiWith(listWords)} />);
    await screen.findByText("word0");
    const slow = deferred<WordsPage>();
    listWords.mockReturnValueOnce(slow.promise);

    click("Next");
    click("Previous");
    expect(await screen.findByText("word0")).toBeTruthy();
    await act(async () => {
      if (kind === "answer") slow.resolve({ total: 60, cards: [card(999, "stale")] });
      else slow.reject(new ApiClientError(500, "Disk full"));
    });

    expect(screen.queryByText("stale")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("word0")).toBeTruthy();
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
  });

  it("goes to the last existing page when the page turns out to be empty", async () => {
    const listWords = pagesOf(60);
    render(<WordsTab api={apiWith(listWords)} />);
    await screen.findByText("word0");
    click("Next");
    await screen.findByText("word25");

    // Cards were deleted elsewhere: only 30 are left, so page 3 is empty.
    const fewer = pagesOf(30);
    listWords.mockImplementation((page) => fewer(page));
    click("Next");

    expect(await screen.findByText("Page 2 of 2")).toBeTruthy();
    expect(await screen.findByText("word29")).toBeTruthy();
    expect(screen.getByText("Words: 30")).toBeTruthy();
    expect(listWords.mock.lastCall![0]).toEqual({ offset: 25, limit: 25 });
  });

  it("shows a message instead of an empty table", async () => {
    render(<WordsTab api={apiWith(pagesOf(0))} />);

    expect(await screen.findByText("No saved words yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("shows an error", async () => {
    const listWords = vi.fn<ApiClient["listWords"]>(async () => {
      throw new ApiClientError(500, "Disk full");
    });
    render(<WordsTab api={apiWith(listWords)} />);

    expect((await screen.findByRole("alert")).textContent).toContain("Disk full");
    expect(screen.queryByText("No saved words yet.")).toBeNull();
  });

  it("renders card markup as plain text", async () => {
    const listWords = vi.fn<ApiClient["listWords"]>(async () => ({
      total: 1,
      cards: [{ ...card(1, XSS), back: XSS, example: XSS }],
    }));
    const { container } = render(<WordsTab api={apiWith(listWords)} />);

    expect(await screen.findAllByText(XSS)).toHaveLength(3);
    expect(container.querySelector("img")).toBeNull();
  });

  it("speaks Polish", async () => {
    render(
      <LanguageContext.Provider value="pl">
        <WordsTab api={apiWith(pagesOf(30))} />
      </LanguageContext.Provider>
    );

    expect(await screen.findByText("Słówka: 30")).toBeTruthy();
    expect(headers()).toEqual(["Słówko", "Znaczenie", "Przykład"]);
    expect(screen.getByText("Strona 1 z 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Następna" })).toBeTruthy();
  });
});

describe("Words tab in App", () => {
  const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);

  it("is the third tab, between Cards and Grammar", async () => {
    const api = {
      getHealth: async () => ({ ok: true, llm_available: true }),
      listCards: async () => [],
      listWords: pagesOf(1),
    } as Partial<ApiClient> as ApiClient;
    render(<App api={api} />);

    expect(tabNames()).toEqual(["Tutor", "Cards", "Words", "Grammar", "Reading", "Import"]);
    fireEvent.click(screen.getByRole("tab", { name: "Words" }));
    expect(await screen.findByRole("table")).toBeTruthy();
    click("PL");
    expect(tabNames()).toEqual([
      "Rozmowa",
      "Fiszki",
      "Słówka",
      "Gramatyka",
      "Czytanie",
      "Import",
    ]);
  });
});

describe("ApiClient.listWords", () => {
  it("asks for one page", async () => {
    const page = { total: 30, cards: [card(1)] };
    const fetchMock = vi.fn<FetchLike>(async () => new Response(JSON.stringify(page)));

    await expect(createApiClient(fetchMock).listWords({ offset: 25, limit: 25 })).resolves.toEqual(
      page
    );
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/words?offset=25&limit=25");
  });
});

describe.skip("Words tab without examples", () => {
  it("has only the word and meaning columns", async () => {
    render(<WordsTab api={apiWith(pagesOf(3))} />);
    await screen.findByRole("table");

    expect(headers()).toEqual(["Word", "Meaning"]);
    expect(within(rows()[0]!).getAllByRole("cell")).toHaveLength(2);
    expect(screen.queryByText("Example with word0.")).toBeNull();
  });

  it("has only those two columns in Polish", async () => {
    render(
      <LanguageContext.Provider value="pl">
        <WordsTab api={apiWith(pagesOf(1))} />
      </LanguageContext.Provider>
    );
    await screen.findByRole("table");

    expect(headers()).toEqual(["Słówko", "Znaczenie"]);
  });
});
