import type { ApiClient } from "../types";

export interface VocabGeneratorProps {
  api: ApiClient;
  /** Called after a run that saved at least one card, also when it failed or was stopped. */
  onSaved: () => void;
}

/**
 * Form that asks the local model for new words and saves them as flashcards.
 * - Fields: "Level" (A1-C1, default B1), "Topic (optional)", "Number of words" (5, 10, 20;
 *   default 10). "Generate and save" starts a run, "Stop" ends it after the current batch.
 * - Shows the progress in role="status" and the list of saved cards (word, meaning, example).
 * - Shows an error in role="alert" and keeps the cards saved by earlier batches.
 * - Unmounting ends the run after the current batch and reports no errors.
 * - All model text is rendered as plain text.
 */
export function VocabGenerator(_props: VocabGeneratorProps) {
  return <div data-testid="vocab-generator-skeleton">VocabGenerator: not implemented</div>;
}
