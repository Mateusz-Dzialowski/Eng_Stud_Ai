import type { Dispatch, SetStateAction } from "react";
import type { openPdf, PdfTextDocument } from "../pdfText";
import type { ApiClient } from "../types";

export type ImportMode = "file" | "text" | "list";

/** A word on the review list. */
export interface ReviewItem {
  front: string;
  back: string;
  example: string;
  selected: boolean;
  likelyName: boolean;
}

export interface ImportSession {
  mode: ImportMode;
  /** Content of the "English text" field. */
  text: string;
  /** Content of the "Word list" field. */
  wordList: string;
  /** The opened PDF and the chosen page range. */
  pdf: {
    name: string;
    document: PdfTextDocument;
    firstPage: number;
    lastPage: number;
  } | null;
  items: ReviewItem[];
  busy: boolean;
  /** Last result shown to the learner, e.g. "Saved 2, skipped 0". */
  status: string | null;
  error: string | null;
}

export const EMPTY_IMPORT_SESSION: ImportSession = {
  mode: "text",
  text: "",
  wordList: "",
  pdf: null,
  items: [],
  busy: false,
  status: null,
  error: null,
};

export interface ImportTabProps {
  api: ApiClient;
  /** Import progress owned by the parent, so it survives tab switches. Local when omitted. */
  sessionState?: [ImportSession, Dispatch<SetStateAction<ImportSession>>];
  /** Replaced in tests. Defaults to openPdf. */
  openPdfImpl?: typeof openPdf;
}

/**
 * Vocabulary import tab: PDF/.txt file, pasted text or word list -> review list -> flashcards.
 * - Words that already have a card are hidden (findKnownFronts).
 * - "Translate" fills only empty meanings of the selected words, at most 12 per request.
 * - "Save" sends selected words with a meaning in batches (splitCardBatches); saved and skipped
 *   words leave the list, the others stay after an error.
 * - All imported and model text is rendered as plain text.
 */
export function ImportTab(_props: ImportTabProps) {
  return <div data-testid="import-tab-skeleton">ImportTab: not implemented</div>;
}
