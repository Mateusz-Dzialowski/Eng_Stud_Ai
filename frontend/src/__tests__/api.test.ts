import { describe, it, expect, vi } from "vitest";
import { ApiClientError, createApiClient, type FetchLike } from "../api";
import type { Card, GrammarQuestion, ReadingPassage, TutorReply } from "../types";

const card: Card = {
  id: 1,
  front: "apple",
  back: "jablko",
  example: "",
  source: "manual",
  repetitions: 0,
  interval_days: 0,
  ease_factor: 2.5,
  next_review_utc_sec: 0,
};

const passage: ReadingPassage = {
  id: 3,
  title: "Cats",
  level: "A2",
  body: "The cat sleeps.",
  created_at_utc_sec: 0,
};

function fetchReturning(body: unknown, status = 200) {
  return vi.fn<FetchLike>(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      })
  );
}

function request(fetchMock: ReturnType<typeof fetchReturning>) {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [input, init] = fetchMock.mock.calls[0]!;
  return {
    url: new URL(String(input), "https://test.local"),
    raw: String(input),
    method: (init?.method ?? "GET").toUpperCase(),
    body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
  };
}

/** Client-side validation must reject on its own merit and never reach the network. */
async function expectRejectedBeforeFetch(
  promise: Promise<unknown>,
  fetchMock: ReturnType<typeof fetchReturning>
) {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).not.toMatch(/not implemented/i);
  expect(fetchMock).not.toHaveBeenCalled();
}

describe("getHealth", () => {
  it("calls GET /api/health and returns the status", async () => {
    const health = { ok: true, llm_available: false };
    const fetchMock = fetchReturning(health);

    await expect(createApiClient(fetchMock).getHealth()).resolves.toEqual(health);
    expect(request(fetchMock).raw).toBe("/api/health");
    expect(request(fetchMock).method).toBe("GET");
  });

  it("strips the trailing slash from baseUrl", async () => {
    const fetchMock = fetchReturning({ ok: true, llm_available: true });

    await createApiClient(fetchMock, "https://host:8443/").getHealth();

    expect(request(fetchMock).raw).toBe("https://host:8443/api/health");
  });
});

describe("cards", () => {
  it("lists all cards with GET /api/cards", async () => {
    const fetchMock = fetchReturning([card]);

    await expect(createApiClient(fetchMock).listCards()).resolves.toEqual([card]);

    const sent = request(fetchMock);
    expect(sent.method).toBe("GET");
    expect(sent.url.pathname).toBe("/api/cards");
    expect(sent.url.searchParams.has("due")).toBe(false);
  });

  it("adds due=1 and limit query parameters", async () => {
    const fetchMock = fetchReturning([]);

    await createApiClient(fetchMock).listCards({ dueOnly: true, limit: 20 });

    const { url } = request(fetchMock);
    expect(url.pathname).toBe("/api/cards");
    expect(url.searchParams.get("due")).toBe("1");
    expect(url.searchParams.get("limit")).toBe("20");
  });

  it("creates a card with a JSON POST", async () => {
    const fetchMock = fetchReturning(card, 201);
    const input = { front: "apple", back: "jablko" };

    await expect(createApiClient(fetchMock).createCard(input)).resolves.toEqual(card);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/cards");
    expect(sent.body).toMatchObject(input);
  });

  it.each([
    ["front", { front: "   ", back: "jablko" }],
    ["back", { front: "apple", back: "" }],
  ])("rejects a blank %s before fetching", async (_field, input) => {
    const fetchMock = fetchReturning(card);

    await expectRejectedBeforeFetch(createApiClient(fetchMock).createCard(input), fetchMock);
  });

  it.each([0, 5])("reviews a card with boundary quality %d", async (quality) => {
    const fetchMock = fetchReturning(card);

    await expect(createApiClient(fetchMock).reviewCard({ cardId: 1, quality })).resolves.toEqual(
      card
    );

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/cards/review");
    expect(sent.body).toEqual({ cardId: 1, quality });
  });

  it.each([-1, 6, 2.5, Number.NaN])("rejects quality %d before fetching", async (quality) => {
    const fetchMock = fetchReturning(card);

    await expectRejectedBeforeFetch(
      createApiClient(fetchMock).reviewCard({ cardId: 1, quality }),
      fetchMock
    );
  });
});

describe("tutor and grammar", () => {
  it("sends message and history to POST /api/tutor/chat", async () => {
    const reply: TutorReply = {
      reply_en: "Hi!",
      correction_pl: "",
      corrected_sentence: "",
      parsed_structured: true,
    };
    const fetchMock = fetchReturning(reply);
    const history = [{ role: "assistant" as const, content: "Hello" }];

    await expect(
      createApiClient(fetchMock).sendTutorMessage("I goed home", history)
    ).resolves.toEqual(reply);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/tutor/chat");
    expect(sent.body).toEqual({ message: "I goed home", history });
  });

  it("rejects a blank message before fetching", async () => {
    const fetchMock = fetchReturning({});

    await expectRejectedBeforeFetch(
      createApiClient(fetchMock).sendTutorMessage("  \n "),
      fetchMock
    );
  });

  it("surfaces HTTP 503 as ApiClientError", async () => {
    const client = createApiClient(fetchReturning({ error: "LLM is busy" }, 503));

    const promise = client.sendTutorMessage("Hello");

    await expect(promise).rejects.toBeInstanceOf(ApiClientError);
    await expect(promise).rejects.toMatchObject({ status: 503 });
    await expect(promise).rejects.toThrow(/busy/i);
  });

  it("generates a grammar question with POST /api/quiz/grammar", async () => {
    const question: GrammarQuestion = {
      prompt: "She ___ home.",
      options: ["go", "goes"],
      correct_index: 1,
      explanation_pl: "Trzecia osoba.",
    };
    const fetchMock = fetchReturning(question);

    await expect(createApiClient(fetchMock).generateGrammarQuiz()).resolves.toEqual(question);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/quiz/grammar");
  });
});

describe("readings", () => {
  it("lists readings with GET /api/reading", async () => {
    const fetchMock = fetchReturning([passage]);

    await expect(createApiClient(fetchMock).listReadings()).resolves.toEqual([passage]);

    const sent = request(fetchMock);
    expect(sent.method).toBe("GET");
    expect(sent.url.pathname).toBe("/api/reading");
  });

  it("creates a reading with POST /api/reading", async () => {
    const fetchMock = fetchReturning(passage, 201);
    const input = { title: "Cats", level: "A2", body: "The cat sleeps." };

    await expect(createApiClient(fetchMock).createReading(input)).resolves.toEqual(passage);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/reading");
    expect(sent.body).toEqual(input);
  });

  it.each([
    ["title", { title: " ", body: "Text" }],
    ["body", { title: "Title", body: "\n\t" }],
  ])("rejects a blank %s before fetching", async (_field, input) => {
    const fetchMock = fetchReturning(passage);

    await expectRejectedBeforeFetch(createApiClient(fetchMock).createReading(input), fetchMock);
  });
});

describe.skip("vocab import endpoints", () => {
  const cards = [{ front: "apple", back: "jabłko", example: "I eat an apple." }];
  const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`);

  it("looks up known fronts with POST /api/cards/lookup", async () => {
    const fetchMock = fetchReturning({ known: ["apple"] });

    await expect(createApiClient(fetchMock).findKnownFronts(["apple", "river"])).resolves.toEqual([
      "apple",
    ]);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/cards/lookup");
    expect(sent.body).toEqual({ fronts: ["apple", "river"] });
  });

  it("creates cards with POST /api/cards/bulk", async () => {
    const result = { created: 1, skipped: [] };
    const fetchMock = fetchReturning(result);

    await expect(
      createApiClient(fetchMock).createCards({ source: "import", cards })
    ).resolves.toEqual(result);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/cards/bulk");
    expect(sent.body).toEqual({ source: "import", cards });
  });

  it("translates words with POST /api/vocab/translate", async () => {
    const result = { translations: [{ word: "apple", back: "jabłko" }] };
    const fetchMock = fetchReturning(result);
    const items = [{ word: "apple", context: "I eat an apple." }];

    await expect(createApiClient(fetchMock).translateWords(items)).resolves.toEqual(result);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/vocab/translate");
    expect(sent.body).toEqual({ items });
  });

  it.each([0, 501])("rejects a lookup of %d fronts before fetching", async (count) => {
    const fetchMock = fetchReturning({ known: [] });

    await expectRejectedBeforeFetch(
      createApiClient(fetchMock).findKnownFronts(words(count)),
      fetchMock
    );
  });

  it.each([0, 101])("rejects a bulk save of %d cards before fetching", async (count) => {
    const fetchMock = fetchReturning({ created: 0, skipped: [] });
    const many = words(count).map((front) => ({ front, back: "tekst" }));

    await expectRejectedBeforeFetch(
      createApiClient(fetchMock).createCards({ source: "import", cards: many }),
      fetchMock
    );
  });

  it.each([0, 13])("rejects a translation of %d words before fetching", async (count) => {
    const fetchMock = fetchReturning({ translations: [] });

    await expectRejectedBeforeFetch(
      createApiClient(fetchMock).translateWords(words(count).map((word) => ({ word }))),
      fetchMock
    );
  });

  it("surfaces a busy model as ApiClientError 503", async () => {
    const client = createApiClient(fetchReturning({ error: "LLM is busy" }, 503));

    const promise = client.translateWords([{ word: "apple" }]);

    await expect(promise).rejects.toBeInstanceOf(ApiClientError);
    await expect(promise).rejects.toMatchObject({ status: 503 });
    await expect(promise).rejects.toThrow(/busy/i);
  });
});

// Skipped until the implementation is added in the next commit.
describe.skip("vocab generation endpoint", () => {
  it("generates cards with POST /api/vocab/generate", async () => {
    const result = {
      created: [{ front: "apple", back: "jabłko", example: "I eat an apple." }],
      skipped: ["river"],
    };
    const fetchMock = fetchReturning(result);
    const input = { level: "B1" as const, topic: "food", count: 10, avoid: ["bread"] };

    await expect(createApiClient(fetchMock).generateVocab(input)).resolves.toEqual(result);

    const sent = request(fetchMock);
    expect(sent.method).toBe("POST");
    expect(sent.url.pathname).toBe("/api/vocab/generate");
    expect(sent.body).toEqual(input);
  });
});

describe("transport errors", () => {
  it("rejects a non-JSON error response with ApiClientError", async () => {
    const fetchMock = vi.fn<FetchLike>(
      async () => new Response("<html>Bad gateway</html>", { status: 502 })
    );

    const promise = createApiClient(fetchMock).getHealth();

    await expect(promise).rejects.toBeInstanceOf(ApiClientError);
    // The contract allows either the HTTP status or 0 for unparseable responses.
    await expect(promise).rejects.toSatisfy((e: ApiClientError) => [0, 502].includes(e.status));
  });

  it("rejects a network failure with status 0", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => {
      throw new TypeError("Failed to fetch");
    });

    const promise = createApiClient(fetchMock).getHealth();

    await expect(promise).rejects.toBeInstanceOf(ApiClientError);
    await expect(promise).rejects.toMatchObject({ status: 0 });
  });
});

describe("request timeout", () => {
  it("aborts a request that never finishes and reports it as a timeout", async () => {
    vi.useFakeTimers();
    try {
      // Like the real fetch: stays pending until the signal is aborted.
      const fetchMock = vi.fn<FetchLike>(
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("The operation was aborted.", "AbortError"))
            );
          })
      );

      // Handled right away, so the rejection is never reported as unhandled.
      const outcome = createApiClient(fetchMock)
        .sendTutorMessage("Hello")
        .then(
          () => null,
          (reason: unknown) => reason
        );

      // Checked before any waiting: without a signal the promise would never settle.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const signal = fetchMock.mock.calls[0]![1]?.signal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(120_000);

      expect(signal?.aborted).toBe(true);
      const error = await outcome;
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).status).toBe(0);
      expect((error as ApiClientError).message).toMatch(/too long|timed out/i);
    } finally {
      vi.useRealTimers();
    }
  });
});
