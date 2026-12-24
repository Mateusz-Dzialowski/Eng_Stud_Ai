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
      getPage(page: number): Promise<{
        getTextContent(): Promise<{ items: unknown[] }>;
        cleanup?(): unknown;
      }>;
    }>;
    destroy(): Promise<void>;
  };
}

/**
 * Loads pdfjs. The default loader imports pdfjs-dist/legacy/build/pdf.mjs
 * lazily and points it at legacy/build/pdf.worker.min.mjs.
 */
export type PdfjsLoader = () => Promise<PdfjsModule>;

const loadPdfjs: PdfjsLoader = async () => {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    // "?url" makes Vite copy the worker into the build and give back its address.
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
};

function toOpenError(reason: unknown): PdfImportError {
  const { name, message } = (reason ?? {}) as { name?: unknown; message?: unknown };
  if (name === "PasswordException" || /password/i.test(String(message ?? ""))) {
    return new PdfImportError("password", "This PDF is protected with a password");
  }
  return new PdfImportError("invalid", "This file cannot be read as a PDF");
}

function isTextItem(item: unknown): item is PdfTextItem {
  return typeof (item as { str?: unknown } | null)?.str === "string";
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new DOMException("The extraction was aborted", "AbortError");
  }
}

/**
 * Opens a PDF held in memory.
 * Rejects with PdfImportError: "too-large" for more than MAX_PDF_BYTES (without loading pdfjs),
 * "password" for a protected file (pdfjs PasswordException), "invalid" for any other failure to
 * open it. A failed loading task is destroyed.
 */
export async function openPdf(
  data: ArrayBuffer,
  load: PdfjsLoader = loadPdfjs
): Promise<PdfTextDocument> {
  if (data.byteLength > MAX_PDF_BYTES) {
    throw new PdfImportError("too-large", "The PDF is larger than 50 MB");
  }

  let task: ReturnType<PdfjsModule["getDocument"]> | undefined;
  let pdf: Awaited<ReturnType<PdfjsModule["getDocument"]>["promise"]>;
  try {
    const pdfjs = await load();
    // A variable, not a literal, so that the extra option passes the narrow PdfjsModule type.
    const source = { data: new Uint8Array(data), isEvalSupported: false };
    task = pdfjs.getDocument(source);
    pdf = await task.promise;
  } catch (reason) {
    // A failing destroy() must not hide the reason why opening failed.
    await task?.destroy().catch(() => {});
    throw toOpenError(reason);
  }

  const loadingTask = task;
  let closing: Promise<void> | undefined;

  return {
    pageCount: pdf.numPages,

    async extractText({ firstPage, lastPage, maxChars = Infinity, signal, onPage }) {
      const last = Math.min(lastPage, pdf.numPages);
      let text = "";
      let truncated = false;

      for (let number = firstPage; number <= last && !truncated; number++) {
        throwIfAborted(signal);
        const page = await pdf.getPage(number);
        try {
          const { items } = await page.getTextContent();
          if (number > firstPage) text += "\n";
          text += joinPdfTextItems(items.filter(isTextItem));
        } finally {
          page.cleanup?.();
        }
        onPage?.(number);
        throwIfAborted(signal);

        if (text.length > maxChars || (text.length === maxChars && number < last)) {
          // Do not keep only the first half of a surrogate pair (e.g. an emoji).
          const splitsPair = /[\uD800-\uDBFF]/.test(text.charAt(maxChars - 1));
          text = text.slice(0, splitsPair ? maxChars - 1 : maxChars);
          truncated = true;
        }
      }

      if (text.trim().length === 0) {
        throw new PdfImportError("no-text", "These pages have no text (they may be scans)");
      }
      return { text, truncated };
    },

    close() {
      closing ??= loadingTask.destroy();
      return closing;
    },
  };
}

/**
 * Concatenates items (pdfjs provides the spaces itself), adding "\n" after an item with hasEOL.
 * A word split by a hyphen at the end of a line, continued in lower case, is joined without the
 * hyphen ("impor-" + "tant" gives "important"). Trailing line breaks are removed.
 */
export function joinPdfTextItems(items: PdfTextItem[]): string {
  return items
    .map((item) => (item.hasEOL ? `${item.str}\n` : item.str))
    .join("")
    .replace(/(\p{L})[-‐\u00AD]\n(?=\p{Ll})/gu, "$1")
    .replace(/\n+$/, "");
}
