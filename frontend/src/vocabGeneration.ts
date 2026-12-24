import type { ApiClient, CefrLevel, GeneratedCard } from "./types";

/** What the learner asked for. */
export interface GenerationPlan {
  level: CefrLevel;
  /** Empty when the server should pick a topic. */
  topic: string;
  total: number;
}

/**
 * Requests batches of at most 10 cards until plan.total cards are created. Sends the last 50
 * skipped words as avoid.
 * - Resolves to "done", "stopped" (shouldStop returned true between batches) or "exhausted"
 *   (2 batches in a row without a new card, or ceil(total / 10) + 2 requests).
 * - Calls onCreated after every batch with new cards.
 * - Rejects on the first failed request.
 */
export async function generateVocabulary(
  _api: Pick<ApiClient, "generateVocab">,
  _plan: GenerationPlan,
  _onCreated: (cards: GeneratedCard[]) => void,
  _shouldStop: () => boolean
): Promise<"done" | "stopped" | "exhausted"> {
  throw new Error("Not implemented: generateVocabulary");
}
