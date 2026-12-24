import type { ReactElement } from "react";
import type { ApiClient } from "../types";

/** Progress of looking up the meaning of the selected word or phrase. */
export type MeaningState =
  | { status: "loading" }
  | { status: "ready"; back: string }
  | { status: "error"; message: string };

export interface WordCardPanelProps {
  api: Pick<ApiClient, "createCard">;
  word: string;
  /** Sentence from the text, used as the initial example. */
  example: string;
  meaning: MeaningState;
  /** True when the word already has a flashcard. */
  known: boolean;
  onRetry: () => void;
  /** Omitted when the phrase cannot be extended in that direction. */
  onAddPrevious?: () => void;
  onAddNext?: () => void;
  onReset?: () => void;
}

/**
 * Shows the meaning of the selected word and saves it as a flashcard (source: "reading").
 * - A ready meaning fills "Back / Meaning" only when the learner has not typed there.
 * - Typing a meaning and saving work while the meaning is loading and after an error.
 * - A known word shows its meaning, but cannot be saved again.
 * - The meaning comes from the model, so it is rendered as plain text only.
 */
export function WordCardPanel(_props: WordCardPanelProps): ReactElement {
  throw new Error("Not implemented: WordCardPanel");
}
