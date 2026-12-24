import type { ApiClient, CefrLevel, GeneratedCard } from "./types";

/** What the learner asked for. */
export interface GenerationPlan {
  level: CefrLevel;
  /** Empty when the server should pick a topic. */
  topic: string;
  total: number;
}

// The server's limits for one request.
const MAX_BATCH_SIZE = 10;
const MAX_AVOID_WORDS = 50;

const MAX_EMPTY_BATCHES = 2;

/**
 * Requests batches of at most 10 cards until plan.total cards are created. Sends the last 50
 * skipped words as avoid.
 * - Resolves to "done", "stopped" (shouldStop returned true between batches) or "exhausted"
 *   (2 batches in a row without a new card, or ceil(total / 10) + 2 requests).
 * - Calls onCreated after every batch with new cards.
 * - Rejects on the first failed request.
 */
export async function generateVocabulary(
  api: Pick<ApiClient, "generateVocab">,
  plan: GenerationPlan,
  onCreated: (cards: GeneratedCard[]) => void,
  shouldStop: () => boolean
): Promise<"done" | "stopped" | "exhausted"> {
  const topic = plan.topic.trim();
  const maxRequests = Math.ceil(plan.total / MAX_BATCH_SIZE) + 2;
  const skipped: string[] = [];
  let missing = plan.total;
  let emptyInARow = 0;

  for (let requests = 0; requests < maxRequests; requests++) {
    // slice(-50) takes the last 50 words.
    const avoid = skipped.slice(-MAX_AVOID_WORDS);
    const result = await api.generateVocab({
      level: plan.level,
      count: Math.min(MAX_BATCH_SIZE, missing),
      // "...(condition ? { field } : {})" adds the field only when the condition is true.
      ...(topic ? { topic } : {}),
      ...(avoid.length > 0 ? { avoid } : {}),
    });

    skipped.push(...result.skipped);
    if (result.created.length > 0) {
      missing -= result.created.length;
      emptyInARow = 0;
      onCreated(result.created);
    } else {
      emptyInARow++;
    }

    if (missing <= 0) return "done";
    if (shouldStop()) return "stopped";
    if (emptyInARow >= MAX_EMPTY_BATCHES) return "exhausted";
  }
  return "exhausted";
}
