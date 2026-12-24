import type {
  ApiClient,
  BulkCardsInput,
  BulkCardsResult,
  Card,
  ChatHistoryItem,
  GenerateVocabInput,
  GenerateVocabResult,
  GrammarQuestion,
  HealthStatus,
  NewCardInput,
  NewReadingInput,
  ReadingPassage,
  ReviewCardInput,
  TranslationItem,
  TranslationResult,
  TutorReply,
  WordsPage,
} from "./types";

/**
 * Error thrown by ApiClient when the server returns a non-2xx HTTP status,
 * invalid JSON, or when the network request fails.
 * status is 0 for network-level failures or unparseable responses.
 */
export class ApiClientError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
  }
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Longer than the server's own limit for a model reply, so its error normally arrives first. */
const REQUEST_TIMEOUT_MS = 120_000;

function requireText(value: string, field: string): void {
  if (value.trim().length === 0) {
    throw new Error(`${field} must not be blank`);
  }
}

function requireCount(count: number, max: number, field: string): void {
  if (count < 1 || count > max) {
    throw new Error(`${field} must have 1 to ${max} items`);
  }
}

function jsonPost(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

/** Reads { error: string } from a failed response, or falls back to a generic message. */
async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown } | null;
    if (typeof body?.error === "string" && body.error.trim().length > 0) {
      return body.error;
    }
  } catch {
    // The body is not JSON (e.g. an HTML error page), so use the fallback below.
  }
  return `The server returned an error (HTTP ${response.status})`;
}

/**
 * Creates a typed REST client backed by fetch.
 * - baseUrl defaults to "" (same-origin requests to /api/*).
 * - Trailing slashes on baseUrl are stripped.
 * - Validates client-side inputs where required (e.g. non-blank message, quality integer in 0..5).
 * - Parses JSON error bodies { error: string } into ApiClientError(status, error).
 * - Maps 503 responses cleanly so the UI can tell the user the local LLM is busy.
 * - Aborts a request that is not finished (including its body) after REQUEST_TIMEOUT_MS.
 */
export function createApiClient(
  fetchImpl: FetchLike = globalThis.fetch.bind(globalThis),
  baseUrl = ""
): ApiClient {
  const root = baseUrl.replace(/\/+$/, "");

  async function send<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${root}${path}`, init);
    } catch {
      throw new ApiClientError(0, "Cannot reach the server");
    }
    if (!response.ok) {
      throw new ApiClientError(response.status, await readErrorMessage(response));
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiClientError(0, "The server returned an invalid response");
    }
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await send<T>(path, { ...init, signal: controller.signal });
    } catch (reason) {
      // Only the timer aborts, so any failure after an abort is a timeout.
      if (controller.signal.aborted) {
        throw new ApiClientError(0, "The server took too long to respond");
      }
      throw reason;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async getHealth(): Promise<HealthStatus> {
      return request<HealthStatus>("/api/health");
    },
    async listCards(options?: { dueOnly?: boolean; limit?: number }): Promise<Card[]> {
      const params = new URLSearchParams();
      if (options?.dueOnly) {
        params.set("due", "1");
      }
      if (options?.limit !== undefined) {
        params.set("limit", String(options.limit));
      }
      const query = params.toString();
      return request<Card[]>(query ? `/api/cards?${query}` : "/api/cards");
    },
    async listWords({ offset, limit }: { offset: number; limit: number }): Promise<WordsPage> {
      return request<WordsPage>(`/api/words?offset=${offset}&limit=${limit}`);
    },
    async checkEnglishWords(words: string[]): Promise<string[]> {
      requireCount(words.length, 500, "Words");
      const response = await request<{ english: string[] }>("/api/words/check", jsonPost({ words }));
      return response.english;
    },
    async createCard(input: NewCardInput): Promise<Card> {
      requireText(input.front, "Card front");
      requireText(input.back, "Card back");
      return request<Card>("/api/cards",jsonPost(input));
    },
    async reviewCard({ cardId, quality }: ReviewCardInput): Promise<Card> {
      if (!Number.isInteger(quality) || quality < 0 || quality > 5) {
        throw new Error("Review quality must be an integer from 0 to 5");
      }
      return request<Card>("/api/cards/review",jsonPost({ cardId, quality }));
    },
    async deleteCard(cardId: number): Promise<void> {
      await request<{ deleted: boolean }>("/api/cards/delete", jsonPost({ cardId }));
    },
    async sendTutorMessage(
      message: string,
      history: ChatHistoryItem[] = []
    ): Promise<TutorReply> {
      requireText(message, "Message");
      return request<TutorReply>("/api/tutor/chat",jsonPost({ message, history }));
    },
    async generateGrammarQuiz(): Promise<GrammarQuestion> {
      return request<GrammarQuestion>("/api/quiz/grammar",jsonPost({}));
    },
    async listReadings(limit?: number): Promise<ReadingPassage[]> {
      return request<ReadingPassage[]>(
        limit === undefined ? "/api/reading" : `/api/reading?limit=${limit}`
      );
    },
    async createReading(input: NewReadingInput): Promise<ReadingPassage> {
      requireText(input.title, "Reading title");
      requireText(input.body, "Reading body");
      return request<ReadingPassage>("/api/reading",jsonPost(input));
    },
    async findKnownFronts(fronts: string[]): Promise<string[]> {
      requireCount(fronts.length, 500, "Fronts");
      const response = await request<{ known: string[] }>(
        "/api/cards/lookup",
        jsonPost({ fronts })
      );
      return response.known;
    },
    async createCards({ source, cards }: BulkCardsInput): Promise<BulkCardsResult> {
      requireCount(cards.length, 100, "Cards");
      for (const card of cards) {
        requireText(card.front, "Card front");
        requireText(card.back, "Card back");
      }
      return request<BulkCardsResult>("/api/cards/bulk", jsonPost({ source, cards }));
    },
    async translateWords(items: TranslationItem[]): Promise<TranslationResult> {
      requireCount(items.length, 12, "Words");
      for (const item of items) {
        requireText(item.word, "Word");
      }
      return request<TranslationResult>("/api/vocab/translate", jsonPost({ items }));
    },
    async generateVocab(input: GenerateVocabInput): Promise<GenerateVocabResult> {
      requireCount(input.count, 10, "Words");
      return request<GenerateVocabResult>("/api/vocab/generate", jsonPost(input));
    },
  };
}

/** Default same-origin API client instance used by the app. */
export const defaultApiClient: ApiClient = createApiClient();
