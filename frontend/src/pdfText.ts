/** PDF text extraction in the browser, based on pdfjs-dist. */

/** Largest accepted PDF file. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

export type PdfImportErrorCode = "password" | "invalid" | "no-text" | "too-large";

export class PdfImportError extends Error {
  readonly code: PdfImportErrorCode;

  constructor(code: PdfImportErrorCode, message: string) {
    super(message);
    this.name = "PdfImportError";
    this.code = code;
  }
}

/** The part of a pdfjs text item that is used here. */
export interface PdfTextItem {
  str: string;
  hasEOL: boolean;
}

export interface PdfExtractOptions {
  /** 1-based, inclusive. */
  firstPage: number;
  /** Inclusive; values above pageCount are treated as pageCount. */
  lastPage: number;
  /** Largest length of the returned text. Unlimited when omitted. */
  maxChars?: number;
  signal?: AbortSignal;
  /** Called with the number of each page after it has been read. */
  onPage?: (page: number) => void;
}

export interface PdfTextDocument {
  pageCount: number;
  /**
   * Reads the pages in order, each joined with joinPdfTextItems(), separated by "\n".
   * truncated is true when text was cut to maxChars; later pages are then not read.
   * Rejects with an error named "AbortError" when signal is aborted, and with
   * PdfImportError("no-text") when the pages have no text (e.g. a scan).
   */
  extractText(options: PdfExtractOptions): Promise<{ text: string; truncated: boolean }>;
  /** Releases the pdfjs document and its worker. */
  close(): Promise<void>;
}

/** The part of the pdfjs-dist module used here, so that tests can replace it. */
export interface PdfjsModule {
  getDocument(source: { data: Uint8Array }): {
    promise: Promise<{
      numPages: number;
      getPage(page: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }>;
    }>;
    destroy(): Promise<void>;
  };
}

/**
 * Loads pdfjs. The default loader (to be implemented) imports pdfjs-dist/legacy/build/pdf.mjs
 * lazily and points it at legacy/build/pdf.worker.min.mjs.
 */
export type PdfjsLoader = () => Promise<PdfjsModule>;

/**
 * Opens a PDF held in memory.
 * Rejects with PdfImportError: "too-large" for more than MAX_PDF_BYTES (without loading pdfjs),
 * "password" for a protected file (pdfjs PasswordException), "invalid" for any other failure to
 * open it. A failed loading task is destroyed.
 */
export async function openPdf(_data: ArrayBuffer, _load?: PdfjsLoader): Promise<PdfTextDocument> {
  throw new Error("Not implemented: openPdf");
}

/**
 * Concatenates items (pdfjs provides the spaces itself), adding "\n" after an item with hasEOL.
 * A word split by a hyphen at the end of a line, continued in lower case, is joined without the
 * hyphen ("impor-" + "tant" gives "important"). Trailing line breaks are removed.
 */
export function joinPdfTextItems(_items: PdfTextItem[]): string {
  throw new Error("Not implemented: joinPdfTextItems");
}
