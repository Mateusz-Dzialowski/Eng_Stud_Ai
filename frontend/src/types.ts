/**
 * Shared TypeScript contracts matching the C++20 REST API in backend/src/tls_server.cpp.
 * All LLM-generated text must be rendered as plain text only (no dangerouslySetInnerHTML).
 */

export type TabId = "tutor" | "cards" | "grammar" | "reading";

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
}
