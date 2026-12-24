/**
 * Shared TypeScript contracts matching the C++20 REST API in backend/src/tls_server.cpp.
 * All LLM-generated text must be rendered as plain text only (no dangerouslySetInnerHTML).
 */

export type TabId = "tutor" | "cards" | "grammar" | "reading" | "import";

/** Response from GET /api/health. */
export interface HealthStatus {
  ok: boolean;
  llm_available: boolean;
}

/** Flashcard stored in SQLite and returned by /api/cards and /api/cards/review. */
export interface Card {
  id: number;
  front: string;
  back: string;
  example: string;
  source: string;
  repetitions: number;
  interval_days: number;
  ease_factor: number;
  next_review_utc_sec: number;
}

/** Request payload for POST /api/cards. */
export interface NewCardInput {
  front: string;
  back: string;
  example?: string;
  source?: string;
}

/** Request payload for POST /api/cards/review (quality is an integer in 0..5). */
export interface ReviewCardInput {
  cardId: number;
  quality: number;
}

/** One prior turn sent in POST /api/tutor/chat history. */
export interface ChatHistoryItem {
  role: "user" | "assistant";
  content: string;
}

/** Response from POST /api/tutor/chat. */
export interface TutorReply {
  reply_en: string;
  correction_pl: string;
  corrected_sentence: string;
  parsed_structured: boolean;
}

/** Response from POST /api/quiz/grammar. */
export interface GrammarQuestion {
  prompt: string;
  options: string[];
  correct_index: number;
  explanation_pl: string;
}

/** Saved reading text returned by GET /api/reading and POST /api/reading. */
export interface ReadingPassage {
  id: number;
  title: string;
  level: string;
  body: string;
  created_at_utc_sec: number;
}

/** Request payload for POST /api/reading. */
export interface NewReadingInput {
  title: string;
  level?: string;
  body: string;
}

/** One card sent in POST /api/cards/bulk (server limits in UTF-8 bytes: 120 / 240 / 400). */
export interface BulkCardInput {
  front: string;
  back: string;
  example?: string;
}

/** Request payload for POST /api/cards/bulk (1..100 cards). */
export interface BulkCardsInput {
  source: string;
  cards: BulkCardInput[];
}

/** Response from POST /api/cards/bulk; skipped lists the fronts that already existed. */
export interface BulkCardsResult {
  created: number;
  skipped: string[];
}

/** One word sent in POST /api/vocab/translate (1..12 per request). */
export interface TranslationItem {
  word: string;
  context?: string;
}

/** Response from POST /api/vocab/translate; words the model did not translate are left out. */
export interface TranslationResult {
  translations: { word: string; back: string }[];
}

/** Client interface injected into components for clean unit testing. */
export interface ApiClient {
  getHealth(): Promise<HealthStatus>;
  listCards(options?: { dueOnly?: boolean; limit?: number }): Promise<Card[]>;
  createCard(input: NewCardInput): Promise<Card>;
  reviewCard(input: ReviewCardInput): Promise<Card>;
  sendTutorMessage(message: string, history?: ChatHistoryItem[]): Promise<TutorReply>;
  generateGrammarQuiz(): Promise<GrammarQuestion>;
  listReadings(limit?: number): Promise<ReadingPassage[]>;
  createReading(input: NewReadingInput): Promise<ReadingPassage>;
  /**
   * POST /api/cards/lookup with { fronts } (1..500). Resolves to the "known" array of the
   * response: the fronts that already have a card, spelled as in the request.
   */
  findKnownFronts(fronts: string[]): Promise<string[]>;
  /** POST /api/cards/bulk with { source, cards } (1..100 cards). */
  createCards(input: BulkCardsInput): Promise<BulkCardsResult>;
  /** POST /api/vocab/translate with { items } (1..12). Rejects with status 503 when busy. */
  translateWords(items: TranslationItem[]): Promise<TranslationResult>;
}
