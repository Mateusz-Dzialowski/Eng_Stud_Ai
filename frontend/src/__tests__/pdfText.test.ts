import { describe, it, expect, vi } from "vitest";
import {
  joinPdfTextItems,
  MAX_PDF_BYTES,
  openPdf,
  PdfImportError,
  type PdfjsLoader,
  type PdfTextItem,
} from "../pdfText";

const line = (str: string, hasEOL = false): PdfTextItem => ({ str, hasEOL });

/** A fake pdfjs with one text item per page; openError makes opening fail. */
function fakePdfjs(pages: string[], openError?: Error) {
  const destroy = vi.fn(async () => {});
  const getPage = vi.fn(async (page: number) => ({
    getTextContent: async () => ({ items: [line(pages[page - 1] ?? "")] as unknown[] }),
  }));
  const load = vi.fn<PdfjsLoader>(async () => ({
    getDocument: () => ({
      // Created on demand, so a rejection is never left unhandled.
      promise: openError
        ? Promise.reject(openError)
        : Promise.resolve({ numPages: pages.length, getPage }),
      destroy,
    }),
  }));
  return { load, destroy, getPage };
}

function namedError(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

const data = () => new ArrayBuffer(8);

describe.skip("openPdf", () => {
  it("reports the page count and extracts only the requested pages", async () => {
    const pdf = fakePdfjs(["one", "two", "three", "four"]);
    const onPage = vi.fn();

    const document = await openPdf(data(), pdf.load);
    const result = await document.extractText({ firstPage: 2, lastPage: 3, onPage });

    expect(document.pageCount).toBe(4);
    expect(result).toEqual({ text: "two\nthree", truncated: false });
    expect(pdf.getPage.mock.calls.map(([page]) => page)).toEqual([2, 3]);
    expect(onPage.mock.calls).toEqual([[2], [3]]);
  });

  it("treats a last page past the end as the last page", async () => {
    const document = await openPdf(data(), fakePdfjs(["one", "two"]).load);

    await expect(document.extractText({ firstPage: 1, lastPage: 99 })).resolves.toEqual({
      text: "one\ntwo",
      truncated: false,
    });
  });

  it("cuts the text at maxChars and stops reading pages", async () => {
    const pdf = fakePdfjs(["abcdef", "ghijkl", "mnopqr"]);
    const document = await openPdf(data(), pdf.load);

    const result = await document.extractText({ firstPage: 1, lastPage: 3, maxChars: 4 });

    expect(result).toEqual({ text: "abcd", truncated: true });
    expect(pdf.getPage).toHaveBeenCalledTimes(1);
  });

  it("stops when the signal is aborted", async () => {
    const pdf = fakePdfjs(["one", "two", "three"]);
    const controller = new AbortController();
    const document = await openPdf(data(), pdf.load);

    const promise = document.extractText({
      firstPage: 1,
      lastPage: 3,
      signal: controller.signal,
      onPage: () => controller.abort(),
    });

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(pdf.getPage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["password", "PasswordException"],
    ["invalid", "InvalidPDFException"],
  ])("maps a failure to open to PdfImportError(%s)", async (code, name) => {
    const pdf = fakePdfjs([], namedError(name));

    const error = await openPdf(data(), pdf.load).then(
      () => null,
      (reason: unknown) => reason
    );

    expect(error).toBeInstanceOf(PdfImportError);
    expect(error).toMatchObject({ code });
    expect(pdf.destroy).toHaveBeenCalledTimes(1);
  });

  it("rejects a document without a text layer", async () => {
    const document = await openPdf(data(), fakePdfjs(["", "   "]).load);

    await expect(document.extractText({ firstPage: 1, lastPage: 2 })).rejects.toMatchObject({
      name: "PdfImportError",
      code: "no-text",
    });
  });

  it("rejects a file over 50 MB without loading pdfjs", async () => {
    const pdf = fakePdfjs(["one"]);

    const promise = openPdf(new ArrayBuffer(MAX_PDF_BYTES + 1), pdf.load);

    await expect(promise).rejects.toMatchObject({ code: "too-large" });
    expect(pdf.load).not.toHaveBeenCalled();
  });

  it("destroys the pdfjs loading task on close", async () => {
    const pdf = fakePdfjs(["one"]);
    const document = await openPdf(data(), pdf.load);
    expect(pdf.destroy).not.toHaveBeenCalled();

    await document.close();

    expect(pdf.destroy).toHaveBeenCalledTimes(1);
  });
});

describe.skip("joinPdfTextItems", () => {
  it("concatenates items and breaks lines at EOL", () => {
    expect(
      joinPdfTextItems([line("Hello"), line(" "), line("world", true), line("again", true)])
    ).toBe("Hello world\nagain");
  });

  it("joins a word hyphenated at the end of a line", () => {
    expect(joinPdfTextItems([line("It is impor-", true), line("tant.")])).toBe("It is important.");
  });

  it("joins a hyphenated word when the EOL is a separate empty item", () => {
    expect(joinPdfTextItems([line("impor-"), line("", true), line("tant")])).toBe("important");
  });

  it("keeps a hyphen inside a line and before a capitalized line", () => {
    expect(joinPdfTextItems([line("well-known Anglo-", true), line("Saxon")])).toBe(
      "well-known Anglo-\nSaxon"
    );
  });

  it("returns an empty string for no items", () => {
    expect(joinPdfTextItems([])).toBe("");
  });
});
