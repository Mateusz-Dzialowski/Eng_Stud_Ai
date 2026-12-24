import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { createApiClient, type FetchLike } from "../api";
import { App } from "../App";
import { en, pl, polishPlural } from "../i18n/dictionary";
import { LANGUAGE_STORAGE_KEY, LanguageContext } from "../i18n/language";
import { describeError, errorMessage } from "../i18n/messages";
import { MAX_PDF_BYTES, openPdf, type PdfjsLoader } from "../pdfText";
import {
  createSpeechController,
  type BrowserSpeechRecognition,
  type SpeechRecognitionConstructor,
} from "../speech";
import { CardsTab } from "../tabs/CardsTab";
import { DeleteCardButton } from "../tabs/DeleteCardButton";
import { GrammarTab } from "../tabs/GrammarTab";
import { ImportTab } from "../tabs/ImportTab";
import { ReadingTab } from "../tabs/ReadingTab";
import { TutorTab } from "../tabs/TutorTab";
import { VocabGenerator } from "../tabs/VocabGenerator";
import { WordCardPanel } from "../tabs/WordCardPanel";
import type { ApiClient } from "../types";

/** A localStorage kept in memory, so that no test sees the choice of another one. */
function fakeStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", fakeStorage());
  document.documentElement.lang = "";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function createMockApi(): ApiClient {
  return {
    getHealth: vi.fn(async () => ({ ok: true, llm_available: true })),
    listCards: vi.fn(async () => []),
    createCard: vi.fn(),
    reviewCard: vi.fn(),
    deleteCard: vi.fn(),
    sendTutorMessage: vi.fn(),
    generateGrammarQuiz: vi.fn(),
    listReadings: vi.fn(async () => []),
    createReading: vi.fn(),
    listWords: vi.fn(async () => ({ total: 0, cards: [] })),
    checkEnglishWords: vi.fn(async (words: string[]) => words),
    findKnownFronts: vi.fn(async () => []),
    createCards: vi.fn(async ({ cards }) => ({ created: cards.length, skipped: [] })),
    translateWords: vi.fn(),
    generateVocab: vi.fn(),
  };
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string) => screen.getByRole("button", { name });
const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);

const ENGLISH_TABS = ["Tutor", "Cards", "Words", "Grammar", "Reading", "Import"];
const POLISH_TABS = ["Rozmowa", "Fiszki", "Słówka", "Gramatyka", "Czytanie", "Import"];

function renderPolish(element: ReactElement) {
  return render(<LanguageContext.Provider value="pl">{element}</LanguageContext.Provider>);
}

/** A real error thrown by ApiClient for the given fetch. */
function apiError(fetchImpl: FetchLike): Promise<unknown> {
  return createApiClient(fetchImpl)
    .getHealth()
    .then(
      () => {
        throw new Error("The request should have failed");
      },
      (reason: unknown) => reason
    );
}

const respond =
  (status: number, body: string): FetchLike =>
  async () =>
    new Response(body, { status });

const serverError = (status: number, message: string) =>
  apiError(respond(status, JSON.stringify({ error: message })));

/** English keeps the original message, Polish says something else. */
function expectTranslated(error: unknown) {
  const original = (error as Error).message;
  expect(describeError(error, en)).toBe(original);
  expect(describeError(error, pl)).not.toBe(original);
}

describe("language switch", () => {
  it("starts in English with an EN and a PL button", async () => {
    render(<App api={createMockApi()} />);

    const group = screen.getByRole("group", { name: "Interface language" });
    const english = within(group).getByRole("button", { name: "EN" });
    const polish = within(group).getByRole("button", { name: "PL" });
    expect(english.getAttribute("aria-pressed")).toBe("true");
    expect(polish.getAttribute("aria-pressed")).toBe("false");
    expect(tabNames()).toEqual(ENGLISH_TABS);
    expect(document.documentElement.lang).toBe("en");
    expect(await screen.findByText("Server online, Gemma 4 ready")).toBeTruthy();
  });

  it("changes the tabs, the server status and the page language", async () => {
    render(<App api={createMockApi()} />);
    await screen.findByText("Server online, Gemma 4 ready");

    click("PL");

    expect(tabNames()).toEqual(POLISH_TABS);
    expect(screen.getByText("Serwer działa, Gemma 4 gotowa")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Język interfejsu" })).toBeTruthy();
    expect(button("PL").getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.lang).toBe("pl");

    click("EN");

    expect(tabNames()).toEqual(ENGLISH_TABS);
    expect(document.documentElement.lang).toBe("en");
  });

  it("keeps the choice after App is mounted again", () => {
    const first = render(<App api={createMockApi()} />);
    click("PL");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("pl");
    first.unmount();

    render(<App api={createMockApi()} />);

    expect(tabNames()).toEqual(POLISH_TABS);
  });

  it("still switches when localStorage throws", () => {
    const fail = () => {
      throw new Error("SecurityError");
    };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
    render(<App api={createMockApi()} />);

    click("PL");

    expect(tabNames()).toEqual(POLISH_TABS);
  });

  it("still switches without localStorage", () => {
    vi.stubGlobal("localStorage", undefined);
    render(<App api={createMockApi()} />);

    click("PL");

    expect(tabNames()).toEqual(POLISH_TABS);
  });

  it("treats an unknown stored value as English", () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");

    render(<App api={createMockApi()} />);

    expect(tabNames()).toEqual(ENGLISH_TABS);
    expect(button("EN").getAttribute("aria-pressed")).toBe("true");
  });

  it("translates a visible error", async () => {
    const api = createMockApi();
    const busy = await serverError(503, "the language model is busy, try again in a moment");
    vi.mocked(api.generateGrammarQuiz).mockRejectedValue(busy);
    render(<App api={api} initialTab="grammar" />);
    click("New question");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "the language model is busy, try again in a moment"
    );

    click("PL");

    expect(screen.getByRole("alert").textContent).toBe("Model jest zajęty, spróbuj za chwilę");
  });

  it("translates a visible save status of the import", async () => {
    render(<App api={createMockApi()} initialTab="import" />);
    fireEvent.click(screen.getByRole("radio", { name: "Word list" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Word list" }), {
      target: { value: "apple - jabłko\nriver - rzeka" },
    });
    click("Review words");
    click("Save");
    expect(await screen.findByText("Saved 2, skipped 0")).toBeTruthy();

    click("PL");

    expect(screen.getByText("Zapisano: 2, pominięto: 0")).toBeTruthy();
  });
});

describe("polishPlural", () => {
  it.each([
    [0, "many"],
    [1, "one"],
    [2, "few"],
    [5, "many"],
    [12, "many"],
    [22, "few"],
    [25, "many"],
  ])("chooses the form for %i", (count, form) => {
    expect(polishPlural(count, "one", "few", "many")).toBe(form);
  });
});

describe("describeError", () => {
  it.each([
    [503, "the language model is busy, try again in a moment"],
    [502, "the language model request failed"],
    [500, "internal server error"],
    [404, "card not found"],
  ])("translates a server error %i", async (status, message) => {
    expectTranslated(await serverError(status, message));
  });

  it.each([
    "the reply was cut off, try a shorter message",
    "the list of words was cut off, try again",
  ])("keeps the advice of a cut off answer: %s", async (message) => {
    const error = await serverError(502, message);
    const general = await serverError(502, "the language model request failed");

    expectTranslated(error);
    expect(describeError(error, pl)).not.toBe(describeError(general, pl));
  });

  it("translates an unreachable server", async () => {
    expectTranslated(
      await apiError(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
  });

  it("translates an invalid response", async () => {
    expectTranslated(await apiError(respond(200, "not json")));
  });

  it("translates a timeout", async () => {
    vi.useFakeTimers();
    const pending = apiError(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })
    );
    await vi.advanceTimersByTimeAsync(120_000);

    expectTranslated(await pending);
  });

  it("translates an HTTP error without a message and keeps the status", async () => {
    const error = await apiError(respond(418, "<html></html>"));

    expectTranslated(error);
    expect(describeError(error, pl)).toContain("418");
  });

  it("translates every PDF error", async () => {
    const failing =
      (reason: Error): PdfjsLoader =>
      async () => ({
        getDocument: () => ({ promise: Promise.reject(reason), destroy: async () => {} }),
      });
    const blank: PdfjsLoader = async () => ({
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({ getTextContent: async () => ({ items: [] }) }),
        }),
        destroy: async () => {},
      }),
    });
    const caught = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (reason: unknown) => reason
      );
    const data = new ArrayBuffer(8);
    // Only the size is read before the error, so 50 MB need not be allocated.
    const huge = { byteLength: MAX_PDF_BYTES + 1 } as ArrayBuffer;
    const password = Object.assign(new Error("No password"), { name: "PasswordException" });

    expectTranslated(await caught(openPdf(huge)));
    expectTranslated(await caught(openPdf(data, failing(password))));
    expectTranslated(await caught(openPdf(data, failing(new Error("broken")))));
    const document = await openPdf(data, blank);
    expectTranslated(await caught(document.extractText({ firstPage: 1, lastPage: 1 })));
  });

  it("translates every speech error", () => {
    let recognition!: BrowserSpeechRecognition;
    const Recognition = function () {
      recognition = {
        start: () => {
          throw new Error("InvalidStateError");
        },
        stop() {},
        abort() {},
      } as unknown as BrowserSpeechRecognition;
      return recognition;
    } as unknown as SpeechRecognitionConstructor;
    const onError = vi.fn<(message: string) => void>();
    const callbacks = { onTranscript: vi.fn(), onError, onEnd: vi.fn() };

    expect(() => createSpeechController(callbacks, { win: {} })).toThrow();
    try {
      createSpeechController(callbacks, { win: {} });
    } catch (reason) {
      expectTranslated(reason);
    }
    createSpeechController(callbacks, { win: { SpeechRecognition: Recognition } }).start();
    recognition.onerror?.({ error: "network" });

    expect(onError).toHaveBeenCalledTimes(2);
    for (const [message] of onError.mock.calls) expectTranslated(new Error(message));
  });

  it.each([
    [400, "topic must not contain control characters"],
    [404, "not found"],
  ])("keeps another server message (%i)", async (status, message) => {
    const error = await serverError(status, message);

    expect(describeError(error, en)).toBe(message);
    expect(describeError(error, pl)).toBe(message);
  });

  it("keeps the message of an unknown error", () => {
    expect(describeError(new Error("disk on fire"), pl)).toBe("disk on fire");
  });

  it("describes a value that is not an Error", () => {
    expect(describeError("boom", en)).toBe("Something went wrong");
    expect(describeError("boom", pl)).not.toBe("Something went wrong");
  });

  it("is applied later by errorMessage", async () => {
    const error = await serverError(503, "the language model is busy, try again in a moment");
    const message = errorMessage(error);

    expect(message.text(en)).toBe("the language model is busy, try again in a moment");
    expect(message.text(pl)).toBe("Model jest zajęty, spróbuj za chwilę");
  });
});

describe("Polish components", () => {
  it("Tutor", () => {
    renderPolish(<TutorTab api={createMockApi()} />);

    expect(button("Wyślij")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Twoja wiadomość" })).toBeTruthy();
  });

  it("Cards", async () => {
    renderPolish(<CardsTab api={createMockApi()} />);

    expect(button("Dodaj fiszkę")).toBeTruthy();
    expect(await screen.findByText("Brak fiszek do powtórki.")).toBeTruthy();
  });

  it("Grammar", () => {
    renderPolish(<GrammarTab api={createMockApi()} />);

    expect(button("Nowe pytanie")).toBeTruthy();
    expect(screen.getByText("Wynik: 0 / 0")).toBeTruthy();
  });

  it("Reading", async () => {
    const api = createMockApi();
    renderPolish(<ReadingTab api={api} />);

    expect(button("Dodaj czytankę")).toBeTruthy();
    await waitFor(() => expect(api.listReadings).toHaveBeenCalled());
  });

  it("Import", () => {
    renderPolish(<ImportTab api={createMockApi()} />);

    expect(button("Znajdź słówka")).toBeTruthy();
  });

  it("VocabGenerator", () => {
    renderPolish(<VocabGenerator api={createMockApi()} onSaved={() => {}} />);

    expect(button("Generuj i zapisz")).toBeTruthy();
    expect(screen.getByLabelText("Liczba słówek")).toBeTruthy();
  });

  it("WordCardPanel", () => {
    renderPolish(
      <WordCardPanel
        api={createMockApi()}
        word="cat"
        example="The cat sleeps."
        meaning={{ status: "ready", back: "kot" }}
        known={false}
        onRetry={() => {}}
      />
    );

    expect(button("Zapisz fiszkę")).toBeTruthy();
    expect(screen.getByLabelText("Przód")).toBeTruthy();
  });

  it("DeleteCardButton", () => {
    renderPolish(<DeleteCardButton api={createMockApi()} cardId={7} onDeleted={() => {}} />);

    click("Usuń fiszkę");

    expect(screen.getByText("Usunąć tę fiszkę?")).toBeTruthy();
    expect(button("Tak, usuń")).toBeTruthy();
    expect(button("Anuluj")).toBeTruthy();
  });
});

describe("interface language review fixes", () => {
  /** The language a screen reader would use for the element; undefined when nothing sets it. */
  const langOf = (element: Element) => element.closest("[lang]")?.getAttribute("lang");

  it("marks the English content of a passage and a flashcard, not the Polish interface", async () => {
    const api = createMockApi();
    vi.mocked(api.listReadings).mockResolvedValue([
      { id: 1, title: "My cat", level: "A1", body: "The cat sleeps." },
    ] as Awaited<ReturnType<ApiClient["listReadings"]>>);
    const reading = renderPolish(<ReadingTab api={api} />);

    expect(langOf(await screen.findByRole("button", { name: "sleeps" }))).toBe("en");
    expect(langOf(screen.getByRole("heading", { name: "My cat" }))).toBe("en");
    expect(langOf(screen.getByText(pl.reading.clickWordHint))).not.toBe("en");
    expect(langOf(button("Dodaj czytankę"))).not.toBe("en");
    reading.unmount();

    vi.mocked(api.listCards).mockResolvedValue([
      { id: 1, front: "river", back: "rzeka", example: "The river is wide." },
    ] as Awaited<ReturnType<ApiClient["listCards"]>>);
    renderPolish(<CardsTab api={api} />);

    expect(langOf(await screen.findByText("river"))).toBe("en");
    expect(langOf(button("Pokaż odpowiedź"))).not.toBe("en");
  });

  it("names the import sources in the nominative", () => {
    renderPolish(<ImportTab api={createMockApi()} />);

    expect(screen.getByRole("group", { name: "Źródło" })).toBeTruthy();
    for (const name of ["Plik", "Tekst", "Lista słówek"]) {
      expect(screen.getByRole("radio", { name })).toBeTruthy();
    }
  });

  it("marks the languages of a tutor turn", async () => {
    const api = createMockApi();
    vi.mocked(api.sendTutorMessage).mockResolvedValue({
      reply_en: "Nice to hear that.",
      correction_pl: "Użyj czasu przeszłego.",
      corrected_sentence: "I went home.",
      parsed_structured: true,
    });
    renderPolish(<TutorTab api={api} />);
    const field = screen.getByRole("textbox", { name: "Twoja wiadomość" });
    fireEvent.change(field, { target: { value: "I goed home." } });
    click("Wyślij");

    expect(langOf(await screen.findByText("Nice to hear that."))).toBe("en");
    expect(langOf(screen.getByText("I goed home."))).toBe("en");
    expect(langOf(screen.getByText("I went home."))).toBe("en");
    expect(langOf(screen.getByText("Użyj czasu przeszłego."))).toBe("pl");
    expect(langOf(screen.getByText("Poprawnie:"))).not.toBe("en");
    expect(langOf(field)).toBe("en");
  });

  it.each([
    ["not-allowed", "Brak zgody na użycie mikrofonu"],
    ["service-not-allowed", "Brak zgody na użycie mikrofonu"],
    ["no-speech", "Nic nie słychać, spróbuj ponownie"],
    ["audio-capture", "Nie znaleziono mikrofonu"],
    ["network", "Rozpoznawanie mowy nie ma połączenia z siecią"],
  ])("explains the dictation error %s in Polish", (code, polish) => {
    for (const message of [
      `Speech recognition failed: ${code}`,
      `Speech recognition failed: ${code} (Some browser text: details.)`,
    ]) {
      expect(describeError(new Error(message), pl)).toBe(polish);
      expect(describeError(new Error(message), en)).toBe(message);
    }
  });

  it.each(["bad-grammar", "constructor", "toString"])(
    "keeps the unknown dictation error %s visible",
    (code) => {
      const message = `Speech recognition failed: ${code}`;

      expect(describeError(new Error(message), pl)).toBe(`Błąd rozpoznawania mowy: ${code}`);
      expect(describeError(new Error(message), en)).toBe(message);
    }
  );

  it("does not load anything again when the language changes", async () => {
    const api = createMockApi();
    render(<App api={api} />);
    await screen.findByText("Server online, Gemma 4 ready");

    fireEvent.click(screen.getByRole("tab", { name: "Cards" }));
    await screen.findByText("No cards to review.");
    click("PL");
    expect(screen.getByText("Brak fiszek do powtórki.")).toBeTruthy();
    expect(api.listCards).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "Czytanie" }));
    await waitFor(() => expect(api.listReadings).toHaveBeenCalled());
    click("EN");

    expect(api.listReadings).toHaveBeenCalledTimes(1);
    expect(api.listCards).toHaveBeenCalledTimes(1);
    expect(api.getHealth).toHaveBeenCalledTimes(1);
  });

  it("keeps unsent text when the language changes", () => {
    render(<App api={createMockApi()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Your message" }), {
      target: { value: "I like" },
    });
    click("PL");
    const message = screen.getByRole("textbox", { name: "Twoja wiadomość" });
    expect((message as HTMLInputElement).value).toBe("I like");

    fireEvent.click(screen.getByRole("tab", { name: "Fiszki" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Temat (opcjonalnie)" }), {
      target: { value: "travel" },
    });
    click("EN");

    const topic = screen.getByRole("textbox", { name: "Topic (optional)" });
    expect((topic as HTMLInputElement).value).toBe("travel");
  });

  it("translates a visible summary of the generator with its numbers", async () => {
    const api = createMockApi();
    const created = ["one", "two", "three"].map((front) => ({
      front,
      back: `${front}-pl`,
      example: `Example ${front}.`,
    }));
    vi.mocked(api.generateVocab)
      .mockResolvedValueOnce({ created, skipped: [] })
      .mockResolvedValue({ created: [], skipped: [] });
    render(<App api={api} initialTab="cards" />);
    click("Generate and save");
    expect(await screen.findByText(en.vocabGenerator.exhausted(3, 10))).toBeTruthy();

    click("PL");

    expect(
      screen.getByText(
        "Zapisano 3 z 10 słówek. Model nie znalazł więcej nowych słówek. " +
          "Spróbuj innego tematu lub poziomu."
      )
    ).toBeTruthy();
  });
});
