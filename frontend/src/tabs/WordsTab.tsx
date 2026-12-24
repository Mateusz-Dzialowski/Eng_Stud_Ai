import type { ApiClient } from "../types";

export interface WordsTabProps {
  api: ApiClient;
}

/**
 * All saved flashcards as a table with the columns word, meaning and example, PAGE_SIZE rows
 * per page (api.listWords), starting at page 1.
 * - Above the table: the number of all cards ("Words: 120").
 * - No cards: a message instead of the table.
 * - A failed request shows the error in an element with role "alert".
 * - The Pager stays usable while a page is loading; a late answer (or error) of an older
 *   request is ignored.
 * - A page that turns out to be empty while total > 0 (cards were deleted) is replaced by the
 *   last existing page.
 * - The English word and example are marked with lang="en". Card texts are plain text.
 */
export function WordsTab(_props: WordsTabProps) {
  return null;
}
