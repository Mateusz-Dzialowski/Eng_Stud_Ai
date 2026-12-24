import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ApiClientError } from "../api";
import { App } from "../App";
import type { BrowserSpeechRecognition, SpeechWindowLike } from "../speech";
import { CardsTab } from "../tabs/CardsTab";
import { GrammarTab } from "../tabs/GrammarTab";
import { ReadingTab } from "../tabs/ReadingTab";
import { TutorTab } from "../tabs/TutorTab";
import type {
  ApiClient,
  Card,
  GrammarQuestion,
  HealthStatus,
  ReadingPassage,
  TutorReply,
} from "../types";

afterEach(() => {
  cleanup();
});

const XSS = "<img src=x onerror=alert(1)>";

const card: Card = {
  id: 7,
  front: "apple",
  back: "jablko",
  example: "I eat an apple.",
  source: "manual",
  repetitions: 0,
  interval_days: 0,
  ease_factor: 2.5,
  next_review_utc_sec: 0,
};

const reply: TutorReply = {
  reply_en: "Nice to hear that!",
  correction_pl: "Czas przeszly od go to went.",
  corrected_sentence: "I went home.",
  parsed_structured: true,
};

const question: GrammarQuestion = {
  prompt: "She ___ to school every day.",
  options: ["go", "goes", "going", "gone"],
  correct_index: 1,
  explanation_pl: "Trzecia osoba liczby pojedynczej.",
};

const passage: ReadingPassage = {
  id: 3,
  title: "My pet",
  level: "A2",
  body: "The curious cat sleeps.",
  created_at_utc_sec: 0,
};

function createMockApi() {
  return {
    getHealth: vi.fn<ApiClient["getHealth"]>(async () => ({ ok: true, llm_available: true })),
    listCards: vi.fn<ApiClient["listCards"]>(async () => [card]),
    createCard: vi.fn<ApiClient["createCard"]>(async () => card),
    reviewCard: vi.fn<ApiClient["reviewCard"]>(async () => card),
    deleteCard: vi.fn<ApiClient["deleteCard"]>(async () => undefined),
    sendTutorMessage: vi.fn<ApiClient["sendTutorMessage"]>(async () => reply),
    generateGrammarQuiz: vi.fn<ApiClient["generateGrammarQuiz"]>(async () => question),
    listReadings: vi.fn<ApiClient["listReadings"]>(async () => [passage]),
    createReading: vi.fn<ApiClient["createReading"]>(async () => passage),
    listWords: vi.fn<ApiClient["listWords"]>(async () => ({ total: 0, cards: [] })),
    checkEnglishWords: vi.fn<ApiClient["checkEnglishWords"]>(async (words) => words),
    findKnownFronts: vi.fn<ApiClient["findKnownFronts"]>(async () => []),
    createCards: vi.fn<ApiClient["createCards"]>(async () => ({ created: 0, skipped: [] })),
    translateWords: vi.fn<ApiClient["translateWords"]>(async () => ({ translations: [] })),
    generateVocab: vi.fn<ApiClient["generateVocab"]>(async () => ({ created: [], skipped: [] })),
  };
}

function type(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } });
}

/** Returns queries scoped to the form that contains the given field. */
function formOf(field: HTMLElement) {
  const form = field.closest("form");
  expect(form).not.toBeNull();
  return within(form!);
}

describe("App", () => {
  it("fetches health on mount and shows the model status", async () => {
    const api = createMockApi();

    render(<App api={api} />);

    await waitFor(() => expect(api.getHealth).toHaveBeenCalled());
    expect((await screen.findAllByText(/gemma|llm|model/i)).length).toBeGreaterThan(0);
  });

  it("renders four tabs and switches between them", async () => {
    render(<App api={createMockApi()} />);

    for (const name of [/tutor/i, /cards/i, /grammar/i, /reading/i]) {
      expect(screen.getByRole("tab", { name })).toBeTruthy();
    }
    expect(screen.getByRole("tab", { name: /tutor/i }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: /cards/i }));
    expect(screen.getByRole("tab", { name: /cards/i }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("apple")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /reading/i }));
    expect((await screen.findAllByText(/My pet/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("apple")).toBeNull();
  });
});

describe("TutorTab", () => {
  const micName = /mic|speak|dictat|record|voice/i;

  class SilentRecognition implements BrowserSpeechRecognition {
    lang = "";
    interimResults = false;
    continuous = false;
    maxAlternatives = 1;
    onresult = null;
    onerror = null;
    onend = null;
    start() {}
    stop() {}
    abort() {}
  }

  function send(message: string) {
    type(screen.getByRole("textbox"), message);
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
  }

  function renderTutor(api: ApiClient, speechWindow: SpeechWindowLike = {}) {
    return render(<TutorTab api={api} speechWindow={speechWindow} />);
  }

  it("offers a text input but no microphone when speech is unsupported", () => {
    renderTutor(createMockApi());

    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.queryByRole("button", { name: micName })).toBeNull();
  });

  it("shows a microphone button when speech is supported", () => {
    renderTutor(createMockApi(), { SpeechRecognition: SilentRecognition });

    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.getByRole("button", { name: micName })).toBeTruthy();
  });

  it("sends the message and shows the reply with corrections", async () => {
    const api = createMockApi();
    renderTutor(api);

    send("I goed home.");

    expect(await screen.findByText(reply.reply_en, { exact: false })).toBeTruthy();
    expect(screen.getByText(reply.correction_pl, { exact: false })).toBeTruthy();
    expect(screen.getByText(reply.corrected_sentence, { exact: false })).toBeTruthy();
    expect(api.sendTutorMessage.mock.calls[0]![0]).toBe("I goed home.");
  });

  it("renders model output as plain text, never as HTML", async () => {
    const api = createMockApi();
    api.sendTutorMessage.mockResolvedValue({
      reply_en: `reply ${XSS}`,
      correction_pl: `correction ${XSS}`,
      corrected_sentence: `sentence ${XSS}`,
      parsed_structured: true,
    });
    const { container } = renderTutor(api);

    send("Hello");

    for (const prefix of ["reply", "correction", "sentence"]) {
      expect(await screen.findByText(`${prefix} ${XSS}`, { exact: false })).toBeTruthy();
    }
    expect(container.querySelector("img")).toBeNull();
  });

  it("tells the user when the model is busy", async () => {
    const api = createMockApi();
    api.sendTutorMessage.mockRejectedValue(new ApiClientError(503, "LLM is busy"));
    renderTutor(api);

    send("Hello");

    expect(await screen.findByText(/busy/i)).toBeTruthy();
  });

  it("saves the corrected sentence as a flashcard", async () => {
    const api = createMockApi();
    renderTutor(api);
    send("I goed home.");
    await screen.findByText(reply.corrected_sentence, { exact: false });

    fireEvent.click(screen.getByRole("button", { name: /save|flashcard|add.*card/i }));

    await waitFor(() => expect(api.createCard).toHaveBeenCalledTimes(1));
    const input = api.createCard.mock.calls[0]![0];
    expect([input.front, input.back, input.example]).toContain(reply.corrected_sentence);
  });
});

describe("CardsTab", () => {
  it("loads cards on mount and hides the back", async () => {
    const api = createMockApi();

    render(<CardsTab api={api} />);

    expect(await screen.findByText("apple")).toBeTruthy();
    expect(api.listCards).toHaveBeenCalled();
    expect(screen.queryByText("jablko")).toBeNull();
  });

  it("reveals the answer and submits an SM-2 grade", async () => {
    const api = createMockApi();
    render(<CardsTab api={api} />);
    await screen.findByText("apple");

    fireEvent.click(screen.getByRole("button", { name: /show|reveal|flip/i }));
    expect(screen.getByText("jablko")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /\b4\b/ }));

    await waitFor(() => expect(api.reviewCard).toHaveBeenCalledWith({ cardId: 7, quality: 4 }));
  });

  it("creates a new card with the add-card form", async () => {
    const api = createMockApi();
    render(<CardsTab api={api} />);
    await screen.findByText("apple");

    const front = screen.getByRole("textbox", { name: /front/i });
    type(front, "dog");
    type(screen.getByRole("textbox", { name: /back/i }), "pies");
    fireEvent.click(formOf(front).getByRole("button", { name: /add|create|save/i }));

    await waitFor(() =>
      expect(api.createCard).toHaveBeenCalledWith(
        expect.objectContaining({ front: "dog", back: "pies" })
      )
    );
  });
});

describe("GrammarTab", () => {
  async function generate() {
    fireEvent.click(screen.getByRole("button", { name: /generate|new question|next|start/i }));
    await screen.findByText(question.prompt);
  }

  /** Works for option buttons, or radios followed by a check/submit button. */
  function pick(option: string) {
    const name = new RegExp(`\\b${option}\\b`);
    const radio = screen.queryByRole("radio", { name });
    fireEvent.click(radio ?? screen.getByRole("button", { name }));
    if (radio) {
      fireEvent.click(screen.getByRole("button", { name: /check|submit/i }));
    }
  }

  it("generates a question only on demand", async () => {
    const api = createMockApi();
    render(<GrammarTab api={api} />);
    expect(api.generateGrammarQuiz).not.toHaveBeenCalled();

    await generate();

    expect(api.generateGrammarQuiz).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(question.explanation_pl, { exact: false })).toBeNull();
  });

  it("marks a right answer, explains it and counts it", async () => {
    render(<GrammarTab api={createMockApi()} />);
    await generate();

    pick("goes");

    expect(screen.getByText(question.explanation_pl, { exact: false })).toBeTruthy();
    expect(screen.getAllByText(/\bcorrect\b|\bright\b/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/incorrect|wrong/i)).toBeNull();
    expect(document.body.textContent).toMatch(/1\s*(\/|of)\s*1/);
  });

  it("marks a wrong answer and updates the session score", async () => {
    const api = createMockApi();
    api.generateGrammarQuiz
      .mockResolvedValueOnce(question)
      .mockResolvedValueOnce({ ...question, prompt: "He ___ now." });
    render(<GrammarTab api={api} />);
    await generate();
    pick("goes");

    fireEvent.click(screen.getByRole("button", { name: /generate|new question|next|start/i }));
    await screen.findByText("He ___ now.");
    pick("gone");

    expect(screen.getAllByText(/incorrect|wrong/i).length).toBeGreaterThan(0);
    expect(document.body.textContent).toMatch(/1\s*(\/|of)\s*2/);
  });

  it("renders the explanation as plain text, never as HTML", async () => {
    const api = createMockApi();
    api.generateGrammarQuiz.mockResolvedValue({ ...question, explanation_pl: XSS });
    const { container } = render(<GrammarTab api={api} />);
    await generate();

    pick("goes");

    expect(screen.getByText(XSS, { exact: false })).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("ReadingTab", () => {
  /** Opens the saved passage unless it is already displayed, then returns a word button. */
  async function findWord(word: string) {
    await screen.findAllByText(/My pet/);
    if (!screen.queryByRole("button", { name: word })) {
      fireEvent.click(screen.getByRole("button", { name: /My pet/ }));
    }
    return screen.findByRole("button", { name: word });
  }

  it("loads saved passages on mount", async () => {
    const api = createMockApi();

    render(<ReadingTab api={api} />);

    expect((await screen.findAllByText(/My pet/)).length).toBeGreaterThan(0);
    expect(api.listReadings).toHaveBeenCalled();
  });

  it("adds a new passage", async () => {
    const api = createMockApi();
    api.listReadings.mockResolvedValue([]);
    render(<ReadingTab api={api} />);
    await waitFor(() => expect(api.listReadings).toHaveBeenCalled());

    const title = screen.getByRole("textbox", { name: /title/i });
    type(title, "Dogs");
    type(screen.getByRole("textbox", { name: /body|^text|passage text|content/i }), "Dogs bark.");
    fireEvent.click(formOf(title).getByRole("button", { name: /add|create|save/i }));

    await waitFor(() =>
      expect(api.createReading).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Dogs", body: "Dogs bark." })
      )
    );
  });

  it("splits the body into clickable words", async () => {
    render(<ReadingTab api={createMockApi()} />);

    expect(await findWord("curious")).toBeTruthy();
    for (const word of ["The", "cat", "sleeps"]) {
      expect(screen.getByRole("button", { name: word })).toBeTruthy();
    }
  });

  it("saves a clicked word as a flashcard from reading", async () => {
    const api = createMockApi();
    render(<ReadingTab api={api} />);

    fireEvent.click(await findWord("curious"));
    const back = screen.getByRole("textbox", { name: /back|meaning|translation/i });
    type(back, "ciekawski");
    fireEvent.click(formOf(back).getByRole("button", { name: /save|add|create/i }));

    await waitFor(() =>
      expect(api.createCard).toHaveBeenCalledWith(
        expect.objectContaining({ front: "curious", back: "ciekawski", source: "reading" })
      )
    );
  });
});

describe("App session state across tab switches", () => {
  function openTab(name: RegExp) {
    fireEvent.click(screen.getByRole("tab", { name }));
  }

  it("keeps the tutor conversation after visiting another tab", async () => {
    render(<App api={createMockApi()} />);
    type(screen.getByRole("textbox"), "I goed home.");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await screen.findByText(reply.reply_en);

    openTab(/cards/i);
    await screen.findByText("apple");
    openTab(/tutor/i);

    expect(screen.getByText("I goed home.")).toBeTruthy();
    expect(screen.getByText(reply.reply_en)).toBeTruthy();
  });

  it("keeps the grammar score and question after visiting another tab", async () => {
    const api = createMockApi();
    render(<App api={api} />);
    openTab(/grammar/i);
    fireEvent.click(screen.getByRole("button", { name: /new question/i }));
    await screen.findByText(question.prompt);
    fireEvent.click(screen.getByRole("button", { name: "goes" }));
    expect(document.body.textContent).toMatch(/1\s*\/\s*1/);

    openTab(/tutor/i);
    expect(screen.getByRole("button", { name: /send/i })).toBeTruthy();
    openTab(/grammar/i);

    expect(document.body.textContent).toMatch(/1\s*\/\s*1/);
    expect(screen.getByText(question.prompt)).toBeTruthy();
    expect(screen.getByText(question.explanation_pl)).toBeTruthy();
    expect(api.generateGrammarQuiz).toHaveBeenCalledTimes(1);
  });
});

describe("TutorTab request limits and mobile input", () => {
  it("bounds the history of a long conversation and keeps the newest turns", async () => {
    const turnCount = 12;
    const messageOf = (turn: number) => `Message ${turn}: ${"x".repeat(2000)}`;
    const replyOf = (turn: number) => `Reply number ${turn}`;
    const api = createMockApi();
    render(<TutorTab api={api} speechWindow={{}} />);

    for (let turn = 1; turn <= turnCount; turn++) {
      api.sendTutorMessage.mockResolvedValueOnce({ ...reply, reply_en: replyOf(turn) });
      type(screen.getByRole("textbox"), messageOf(turn));
      fireEvent.click(screen.getByRole("button", { name: /send/i }));
      await screen.findByText(replyOf(turn));
    }

    expect(api.sendTutorMessage).toHaveBeenCalledTimes(turnCount);
    for (const [, history = []] of api.sendTutorMessage.mock.calls) {
      expect(history.length).toBeLessThanOrEqual(20);
      expect(JSON.stringify(history).length).toBeLessThanOrEqual(20000);
    }
    const [lastMessage, lastHistory = []] = api.sendTutorMessage.mock.calls[turnCount - 1]!;
    expect(lastMessage).toBe(messageOf(turnCount));
    expect(lastHistory.slice(-2)).toEqual([
      { role: "user", content: messageOf(turnCount - 1) },
      { role: "assistant", content: replyOf(turnCount - 1) },
    ]);
    expect(lastHistory.map((item) => item.content)).not.toContain(messageOf(1));
  });

  it("disables spell checking and autocorrection on the message input", () => {
    render(<TutorTab api={createMockApi()} speechWindow={{}} />);

    const input = screen.getByRole("textbox");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.getAttribute("autocorrect")).toBe("off");
  });
});

describe("List limits and card batches", () => {
  it("requests the largest card list the server allows in both modes", async () => {
    const api = createMockApi();
    render(<CardsTab api={api} />);
    await screen.findByText("apple");
    expect(api.listCards).toHaveBeenLastCalledWith({ dueOnly: true, limit: 200 });

    fireEvent.click(screen.getByRole("button", { name: /all cards/i }));
    await screen.findByText("apple");
    expect(api.listCards).toHaveBeenLastCalledWith({ dueOnly: false, limit: 200 });
  });

  it("requests the largest reading list the server allows", async () => {
    const api = createMockApi();
    render(<ReadingTab api={api} />);
    await screen.findAllByText(/My pet/);

    expect(api.listReadings).toHaveBeenCalledWith(50);
  });

  it("loads the next due cards after the last card of a batch is reviewed", async () => {
    const api = createMockApi();
    api.listCards
      .mockResolvedValue([])
      .mockResolvedValueOnce([card])
      .mockResolvedValueOnce([{ ...card, id: 8, front: "banana", back: "banan" }]);
    render(<CardsTab api={api} />);

    async function review(front: string) {
      await screen.findByText(front);
      fireEvent.click(screen.getByRole("button", { name: /show/i }));
      fireEvent.click(screen.getByRole("button", { name: /\b4\b/ }));
      await waitFor(() => expect(screen.queryByText(front)).toBeNull());
    }

    await review("apple");
    expect(await screen.findByText("banana")).toBeTruthy();
    expect(api.listCards.mock.calls[1]![0]?.dueOnly).toBe(true);

    // The third response is empty, so the tab must settle instead of reloading forever.
    await review("banana");
    await waitFor(() => expect(api.listCards).toHaveBeenCalledTimes(3));
    expect(await screen.findByText(/no cards/i)).toBeTruthy();
    expect(api.listCards).toHaveBeenCalledTimes(3);
  });
});

describe("Loop 2 resilience and UX", () => {
  const healthReady: HealthStatus = { ok: true, llm_available: true };
  const healthOffline: HealthStatus = { ok: true, llm_available: false };

  afterEach(() => {
    // Restores document.visibilityState.
    vi.restoreAllMocks();
  });

  /** A promise settled by the test, used to control the order of responses. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    return { promise, resolve, reject };
  }

  function openTab(name: RegExp) {
    fireEvent.click(screen.getByRole("tab", { name }));
  }

  /** Simulates the browser hiding the page or bringing it back to the foreground. */
  function changeVisibility(state: DocumentVisibilityState) {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    fireEvent(document, new Event("visibilitychange"));
  }

  it("keeps the unsent tutor draft after visiting another tab", async () => {
    render(<App api={createMockApi()} />);
    type(screen.getByRole("textbox"), "I has a cat");

    openTab(/cards/i);
    await screen.findByText("apple");
    openTab(/tutor/i);

    expect(screen.getByRole("textbox")).toHaveValue("I has a cat");
  });

  it("shows a tutor error and gives the message back when it fails on another tab", async () => {
    const api = createMockApi();
    const pending = deferred<TutorReply>();
    api.sendTutorMessage.mockReturnValueOnce(pending.promise);
    render(<App api={api} />);
    type(screen.getByRole("textbox"), "I goed home.");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    expect(api.sendTutorMessage).toHaveBeenCalledTimes(1);

    openTab(/cards/i);
    await screen.findByText("apple");
    await act(async () => pending.reject(new ApiClientError(503, "LLM is busy")));
    openTab(/tutor/i);

    expect(screen.getByRole("alert")).toHaveTextContent("LLM is busy");
    expect(screen.getByRole("textbox")).toHaveValue("I goed home.");
  });

  it("shows a grammar error when the quiz request fails on another tab", async () => {
    const api = createMockApi();
    const pending = deferred<GrammarQuestion>();
    api.generateGrammarQuiz.mockReturnValueOnce(pending.promise);
    render(<App api={api} />);
    openTab(/grammar/i);
    fireEvent.click(screen.getByRole("button", { name: /new question/i }));
    expect(api.generateGrammarQuiz).toHaveBeenCalledTimes(1);

    openTab(/tutor/i);
    await act(async () => pending.reject(new ApiClientError(503, "LLM is busy")));
    openTab(/grammar/i);

    expect(screen.getByRole("alert")).toHaveTextContent("LLM is busy");
  });

  it("offers a Refresh button outside the status badge when the model is offline", async () => {
    const api = createMockApi();
    api.getHealth.mockResolvedValueOnce(healthOffline).mockResolvedValue(healthReady);
    render(<App api={api} />);
    await screen.findByText(/gemma 4 offline/i);

    const refresh = screen.getByRole("button", { name: /refresh/i });
    expect(screen.getByRole("status")).not.toContainElement(refresh);
    fireEvent.click(refresh);

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/gemma 4 ready/i)
    );
    expect(api.getHealth).toHaveBeenCalledTimes(2);
  });

  it("refreshes the health status when the page becomes visible again", async () => {
    const api = createMockApi();
    api.getHealth.mockResolvedValueOnce(healthOffline).mockResolvedValue(healthReady);
    render(<App api={api} />);
    await screen.findByText(/gemma 4 offline/i);

    changeVisibility("hidden");
    expect(api.getHealth).toHaveBeenCalledTimes(1);
    changeVisibility("visible");

    await waitFor(() => expect(api.getHealth).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/gemma 4 ready/i)).toBeTruthy();
  });

  it("ignores a slow health response that arrives after a newer one", async () => {
    const api = createMockApi();
    const slow = deferred<HealthStatus>();
    api.getHealth.mockReturnValueOnce(slow.promise).mockResolvedValue(healthReady);
    render(<App api={api} />);

    changeVisibility("visible");
    await waitFor(() => expect(api.getHealth).toHaveBeenCalledTimes(2));
    await screen.findByText(/gemma 4 ready/i);
    await act(async () => slow.resolve(healthOffline));

    expect(screen.getByRole("status")).toHaveTextContent(/gemma 4 ready/i);
  });

  it("keeps a card added while the card list is still loading", async () => {
    const api = createMockApi();
    const list = deferred<Card[]>();
    api.listCards.mockReturnValueOnce(list.promise);
    api.createCard.mockResolvedValueOnce({ ...card, id: 8, front: "dog", back: "pies" });
    render(<CardsTab api={api} />);

    const front = screen.getByRole("textbox", { name: /front/i });
    type(front, "dog");
    type(screen.getByRole("textbox", { name: /back/i }), "pies");
    fireEvent.click(formOf(front).getByRole("button", { name: /add/i }));
    // The form is cleared only after the card has been saved.
    await waitFor(() => expect(front).toHaveValue(""));
    await act(async () => list.resolve([card]));

    expect(await screen.findByText(/cards in queue: 2/i)).toBeTruthy();
    expect(screen.getByText("apple")).toBeTruthy();
    // New cards go to the end of the queue, so "dog" follows the loaded card.
    fireEvent.click(screen.getByRole("button", { name: /show/i }));
    fireEvent.click(screen.getByRole("button", { name: /\b4\b/ }));
    expect(await screen.findByText("dog")).toBeTruthy();
  });

  it("does not claim the queue is empty when loading the cards failed", async () => {
    const api = createMockApi();
    api.listCards.mockRejectedValueOnce(new ApiClientError(500, "internal server error"));
    render(<CardsTab api={api} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("internal server error");
    // The error may be rendered just before loading ends, so wait for the final state.
    await waitFor(() => expect(screen.queryByText(/loading cards/i)).toBeNull());

    expect(screen.queryByText(/no cards to review/i)).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});

describe("Loop 3 polish", () => {
  /** Speech recognition mock that lets a test deliver results by hand. */
  class ControlledRecognition implements BrowserSpeechRecognition {
    static latest: ControlledRecognition | null = null;
    lang = "";
    interimResults = false;
    continuous = false;
    maxAlternatives = 1;
    onresult: BrowserSpeechRecognition["onresult"] = null;
    onerror: BrowserSpeechRecognition["onerror"] = null;
    onend: BrowserSpeechRecognition["onend"] = null;
    abort = vi.fn<() => void>();

    constructor() {
      ControlledRecognition.latest = this;
    }

    start() {}
    stop() {}

    hear(transcript: string) {
      act(() => this.onresult?.({ results: [{ isFinal: false, 0: { transcript } }] }));
    }
  }

  function openTab(name: RegExp) {
    fireEvent.click(screen.getByRole("tab", { name }));
  }

  it("tells the learner when a tutor reply has no correction", async () => {
    const api = createMockApi();
    api.sendTutorMessage.mockResolvedValue({
      reply_en: "Hello, nice to meet you!",
      correction_pl: "",
      corrected_sentence: "",
      parsed_structured: false,
    });
    render(<TutorTab api={api} speechWindow={{}} />);
    type(screen.getByRole("textbox"), "Hello");
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    await screen.findByText("Hello, nice to meet you!");

    expect(screen.getByText(/no correction/i)).toBeTruthy();
  });

  it("limits the tutor message to 1000 characters", () => {
    render(<TutorTab api={createMockApi()} speechWindow={{}} />);

    expect(screen.getByRole("textbox")).toHaveAttribute("maxlength", "1000");
  });

  it("cancels dictation when the learner types and keeps the manual edit", () => {
    ControlledRecognition.latest = null;
    render(
      <TutorTab api={createMockApi()} speechWindow={{ SpeechRecognition: ControlledRecognition }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /dictate/i }));
    const recognition = ControlledRecognition.latest!;
    recognition.hear("I has a cat");
    expect(screen.getByRole("textbox")).toHaveValue("I has a cat");

    type(screen.getByRole("textbox"), "I have a cat");
    expect(recognition.abort).toHaveBeenCalled();
    recognition.hear("I has a cat and a dog");

    expect(screen.getByRole("textbox")).toHaveValue("I have a cat");
    expect(screen.getByRole("button", { name: /dictate/i })).toBeTruthy();
  });

  it("keeps the unsent new passage after visiting another tab", async () => {
    render(<App api={createMockApi()} />);
    openTab(/reading/i);
    await screen.findAllByText(/My pet/);
    type(screen.getByRole("textbox", { name: /title/i }), "Dogs");
    type(screen.getByRole("textbox", { name: /level/i }), "B1");
    type(screen.getByRole("textbox", { name: /passage text/i }), "Dogs bark.");

    openTab(/cards/i);
    await screen.findByText("apple");
    openTab(/reading/i);
    await screen.findAllByText(/My pet/);

    expect(screen.getByRole("textbox", { name: /title/i })).toHaveValue("Dogs");
    expect(screen.getByRole("textbox", { name: /level/i })).toHaveValue("B1");
    expect(screen.getByRole("textbox", { name: /passage text/i })).toHaveValue("Dogs bark.");
  });
});
