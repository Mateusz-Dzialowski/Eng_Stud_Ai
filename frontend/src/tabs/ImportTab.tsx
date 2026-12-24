import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import { MAX_PDF_BYTES, openPdf, type PdfTextDocument } from "../pdfText";
import type { ApiClient, BulkCardInput, TranslationItem } from "../types";
import { extractVocabulary, parseWordList, splitCardBatches } from "../vocabImport";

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
  /** The decoded .txt file. */
  textFile: { name: string; content: string } | null;
  items: ReviewItem[];
  /** Where the words on the review list came from; saved with the cards. */
  source: string;
  /** Operation in progress, or null when idle. */
  busy: "read" | "translate" | "save" | null;
  /** Last result shown to the learner, e.g. "Saved 2, skipped 0". */
  status: string | null;
  error: string | null;
}

export const EMPTY_IMPORT_SESSION: ImportSession = {
  mode: "text",
  text: "",
  wordList: "",
  pdf: null,
  textFile: null,
  items: [],
  source: "",
  busy: null,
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

const MODES: { id: ImportMode; label: string }[] = [
  { id: "file", label: "File" },
  { id: "text", label: "Text" },
  { id: "list", label: "Word list" },
];

const DEFAULT_LAST_PAGE = 20;
const MAX_PAGES_PER_EXTRACTION = 30;
const MAX_LOOKUP_FRONTS = 500;
const MAX_TRANSLATE_ITEMS = 12;
const MAX_BATCH_CARDS = 100;
const MAX_BATCH_BYTES = 60_000;
const MANY_SELECTED = 50;
const MAX_SOURCE_CHARS = 100;
// Server limits, in UTF-8 bytes (not string length).
const MAX_TRANSLATE_WORD_BYTES = 80;
const MAX_FRONT_BYTES = 120;
const MAX_BACK_BYTES = 240;
const MAX_EXAMPLE_BYTES = 400;

const encoder = new TextEncoder();

function fitsBytes(value: string, maxBytes: number): boolean {
  return encoder.encode(value).length <= maxBytes;
}

function fitsCardLimits({ front, back, example = "" }: BulkCardInput): boolean {
  return (
    fitsBytes(front, MAX_FRONT_BYTES) &&
    fitsBytes(back, MAX_BACK_BYTES) &&
    fitsBytes(example, MAX_EXAMPLE_BYTES)
  );
}

function toCard({ front, back, example }: ReviewItem): BulkCardInput {
  return {
    front: front.trim(),
    back: back.trim(),
    ...(example.trim() ? { example: example.trim() } : {}),
  };
}

/**
 * Running file or text reading of each session, so that Cancel also works after a tab switch.
 * The key is the session's setter, which React keeps stable.
 */
const readers = new WeakMap<Dispatch<SetStateAction<ImportSession>>, AbortController>();

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function closeDocument(document: PdfTextDocument | undefined) {
  // A failure to release the document is of no interest to the learner.
  void document?.close().catch(() => {});
}

function decodeText(data: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    // Not valid UTF-8: most likely an older Windows file.
    return new TextDecoder("windows-1250").decode(data);
  }
}

/**
 * Vocabulary import tab: PDF/.txt file, pasted text or word list -> review list -> flashcards.
 * - Words that already have a card are hidden (findKnownFronts).
 * - A repeated "Review words" adds only new words to an unsaved word-list review.
 * - "Translate" fills only empty meanings of the selected words, at most 12 per request.
 * - "Save" sends selected words with a meaning in batches (splitCardBatches); saved and skipped
 *   words leave the list, the others stay after an error.
 * - Words and cards over the server byte limits are not sent; they stay and are named.
 * - All imported and model text is rendered as plain text.
 */
export function ImportTab({ api, sessionState, openPdfImpl = openPdf }: ImportTabProps) {
  const localState = useState(EMPTY_IMPORT_SESSION);
  const [session, setSession] = sessionState ?? localState;
  const { mode, text, wordList, pdf, textFile, items, busy, status, error } = session;

  // A local session dies with the tab, so its PDF has to be released then.
  const ownedDocument = useRef<PdfTextDocument | undefined>(undefined);
  ownedDocument.current = sessionState ? undefined : pdf?.document;
  const ownsSession = !sessionState;
  useEffect(
    () => () => {
      if (!ownsSession) return;
      readers.get(setSession)?.abort();
      closeDocument(ownedDocument.current);
    },
    [ownsSession, setSession]
  );

  function patch(changes: Partial<ImportSession>) {
    setSession((s) => ({ ...s, ...changes }));
  }

  function updateItem(front: string, changes: Partial<ReviewItem>) {
    setSession((s) => ({
      ...s,
      items: s.items.map((item) => (item.front === front ? { ...item, ...changes } : item)),
    }));
  }

  function startReading(): AbortSignal {
    readers.get(setSession)?.abort();
    const controller = new AbortController();
    readers.set(setSession, controller);
    patch({ busy: "read", status: null, error: null });
    return controller.signal;
  }

  function cancelReading() {
    readers.get(setSession)?.abort();
    patch({ busy: null });
  }

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    // Lets the learner choose the same file again.
    input.value = "";

    const signal = startReading();
    closeDocument(pdf?.document);
    patch({ pdf: null, textFile: null });
    try {
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      // Checked before reading, so that a huge file is never loaded into memory.
      if (isPdf && file.size > MAX_PDF_BYTES) {
        throw new Error("The PDF file is too large");
      }
      const data = await file.arrayBuffer();
      if (signal.aborted) return;
      if (!isPdf) {
        patch({ textFile: { name: file.name, content: decodeText(data) }, busy: null });
        return;
      }
      const document = await openPdfImpl(data);
      if (signal.aborted) {
        closeDocument(document);
        return;
      }
      patch({
        pdf: {
          name: file.name,
          document,
          firstPage: 1,
          lastPage: Math.min(DEFAULT_LAST_PAGE, document.pageCount),
        },
        busy: null,
      });
    } catch (reason) {
      if (!signal.aborted) patch({ busy: null, error: errorText(reason) });
    }
  }

  /** Builds the review list from a text, leaving out the words that already have a card. */
  async function reviewText(content: string, source: string, signal: AbortSignal, note: string) {
    const { candidates, totalUnique } = extractVocabulary(content);
    const fronts = candidates.map((candidate) => candidate.word);
    const known = new Set<string>();
    for (let i = 0; i < fronts.length; i += MAX_LOOKUP_FRONTS) {
      const found = await api.findKnownFronts(fronts.slice(i, i + MAX_LOOKUP_FRONTS));
      if (signal.aborted) return;
      for (const front of found) known.add(front.toLowerCase());
    }
    const unknown = candidates.filter((candidate) => !known.has(candidate.word.toLowerCase()));
    const parts = [
      `Unique words: ${totalUnique}`,
      `already have a card: ${candidates.length - unknown.length}`,
    ];
    if (totalUnique > candidates.length) parts.push(`checked the first ${candidates.length}`);
    patch({
      items: unknown.map(({ word, example, likelyName }) => ({
        front: word,
        back: "",
        example,
        selected: false,
        likelyName,
      })),
      source,
      busy: null,
      status: `${parts.join(", ")}.${note}`,
    });
  }

  async function findInText(content: string, source: string) {
    const signal = startReading();
    try {
      await reviewText(content, source, signal, "");
    } catch (reason) {
      if (!signal.aborted) patch({ busy: null, error: errorText(reason) });
    }
  }

  async function findInPdf({ name, document, firstPage, lastPage }: NonNullable<typeof pdf>) {
    const valid =
      Number.isInteger(firstPage) &&
      Number.isInteger(lastPage) &&
      firstPage >= 1 &&
      firstPage <= lastPage &&
      lastPage <= document.pageCount;
    if (!valid) {
      patch({ error: `Choose a page range between 1 and ${document.pageCount}` });
      return;
    }
    const last = Math.min(lastPage, firstPage + MAX_PAGES_PER_EXTRACTION - 1);
    const note =
      last < lastPage
        ? ` Read pages ${firstPage}-${last} only (${MAX_PAGES_PER_EXTRACTION} pages at a time).`
        : "";
    const signal = startReading();
    try {
      const result = await document.extractText({ firstPage, lastPage: last, signal });
      if (signal.aborted) return;
      await reviewText(result.text, name, signal, note);
    } catch (reason) {
      if (!signal.aborted) patch({ busy: null, error: errorText(reason) });
    }
  }

  function reviewWordList() {
    const { entries, skippedLines } = parseWordList(wordList);
    // The front identifies a row, so a repeated word is listed once.
    const unique = new Map<string, ReviewItem>();
    // Unsaved words of an earlier word list stay as the learner left them.
    if (session.source === "word-list") {
      for (const item of items) unique.set(item.front.toLowerCase(), item);
    }
    for (const { front, back, example } of entries) {
      const key = front.toLowerCase();
      if (!unique.has(key)) {
        unique.set(key, { front, back, example, selected: true, likelyName: false });
      }
    }
    const lines = wordList.split("\n");
    patch({
      items: [...unique.values()],
      source: "word-list",
      // Only the lines that need a correction stay in the field.
      wordList: skippedLines.map((n) => lines[n - 1]?.replace(/\r$/, "") ?? "").join("\n"),
      status: skippedLines.length > 0 ? `Skipped lines: ${skippedLines.join(", ")}` : null,
      error: null,
    });
  }

  const selected = items.filter((item) => item.selected);
  const untranslated = selected.filter((item) => !item.back.trim());
  const saveable = selected.filter((item) => item.front.trim() && item.back.trim());
  const translatable = untranslated.filter((item) =>
    fitsBytes(item.front, MAX_TRANSLATE_WORD_BYTES)
  );

  async function translate() {
    const tooLong = untranslated.filter((item) => !translatable.includes(item));
    const skippedMessage =
      tooLong.length > 0
        ? `Too long to translate: ${tooLong.map((item) => item.front).join(", ")}`
        : null;
    if (translatable.length === 0) {
      patch({ status: null, error: skippedMessage });
      return;
    }
    const request: TranslationItem[] = translatable
      .slice(0, MAX_TRANSLATE_ITEMS)
      .map(({ front, example }) =>
        example ? { word: front, context: example } : { word: front }
      );
    patch({ busy: "translate", status: skippedMessage, error: null });
    try {
      const { translations } = await api.translateWords(request);
      const backs = new Map(translations.map(({ word, back }) => [word.toLowerCase(), back]));
      setSession((s) => ({
        ...s,
        busy: null,
        // Meanings typed by the learner, also while waiting, are never overwritten.
        items: s.items.map((item) =>
          item.back.trim()
            ? item
            : { ...item, back: backs.get(item.front.toLowerCase()) ?? item.back }
        ),
      }));
    } catch (reason) {
      patch({ busy: null, error: errorText(reason) });
    }
  }

  async function save() {
    const sent = saveable.filter((item) => fitsCardLimits(toCard(item)));
    const cards = sent.map(toCard);
    const tooLong = saveable.filter((item) => !sent.includes(item));
    const skippedMessage =
      tooLong.length > 0
        ? `Too long to save: ${tooLong.map((item) => item.front).join(", ")}`
        : null;
    const source = Array.from(session.source).slice(0, MAX_SOURCE_CHARS).join("");
    patch({ busy: "save", status: skippedMessage, error: null });
    let created = 0;
    let skipped = 0;
    let offset = 0;
    try {
      for (const batch of splitCardBatches(cards, MAX_BATCH_CARDS, MAX_BATCH_BYTES)) {
        const result = await api.createCards({ source, cards: batch });
        created += result.created;
        skipped += result.skipped.length;
        // Batches keep the order of the cards, so this is the part that was just sent.
        const done = new Set(sent.slice(offset, offset + batch.length).map((item) => item.front));
        offset += batch.length;
        const saved = `Saved ${created}, skipped ${skipped}`;
        const message = skippedMessage ? `${saved}. ${skippedMessage}` : saved;
        setSession((s) => ({
          ...s,
          items: s.items.filter((item) => !done.has(item.front)),
          status: message,
        }));
      }
      patch({ busy: null });
    } catch (reason) {
      patch({ busy: null, error: errorText(reason) });
    }
  }

  const idle = busy === null;
  const saving = busy === "save";

  return (
    <section className="panel stack">
      <fieldset className="import-modes">
        <legend className="muted">Import from</legend>
        {MODES.map(({ id, label }) => (
          <label key={id} className="import-mode">
            <input
              type="radio"
              name="import-mode"
              checked={mode === id}
              onChange={() => patch({ mode: id })}
            />
            {label}
          </label>
        ))}
      </fieldset>

      {mode === "file" && (
        <div className="stack">
          <label className="stack">
            Choose file
            <input
              type="file"
              className="input"
              accept=".pdf,.txt,text/plain,application/pdf"
              disabled={!idle}
              onChange={(event) => void handleFile(event)}
            />
          </label>
          {pdf && (
            <>
              <div className="muted">
                {pdf.name}: {pdf.document.pageCount}{" "}
                {pdf.document.pageCount === 1 ? "page" : "pages"}
              </div>
              <div className="row">
                {(
                  [
                    ["firstPage", "First page"],
                    ["lastPage", "Last page"],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className="row">
                    {label}
                    <input
                      type="number"
                      className="input import-page"
                      min={1}
                      max={pdf.document.pageCount}
                      // 0 stands for an emptied field.
                      value={pdf[field] || ""}
                      disabled={!idle}
                      onChange={(event) =>
                        patch({ pdf: { ...pdf, [field]: Number(event.target.value) } })
                      }
                    />
                  </label>
                ))}
              </div>
            </>
          )}
          {textFile && <div className="muted">{textFile.name}</div>}
          {(pdf || textFile) && (
            <div className="row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!idle}
                onClick={() =>
                  void (pdf
                    ? findInPdf(pdf)
                    : textFile && findInText(textFile.content, textFile.name))
                }
              >
                Find words
              </button>
            </div>
          )}
        </div>
      )}

      {mode === "text" && (
        <div className="stack">
          <textarea
            className="textarea"
            aria-label="English text"
            placeholder="Paste an English text"
            value={text}
            onChange={(event) => patch({ text: event.target.value })}
          />
          <div className="row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!idle || !text.trim()}
              onClick={() => void findInText(text, "text")}
            >
              Find words
            </button>
          </div>
        </div>
      )}

      {mode === "list" && (
        <div className="stack">
          <textarea
            className="textarea"
            aria-label="Word list"
            placeholder={"One word per line: apple - jabłko"}
            value={wordList}
            onChange={(event) => patch({ wordList: event.target.value })}
          />
          <div className="row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!idle || !wordList.trim()}
              onClick={reviewWordList}
            >
              Review words
            </button>
          </div>
        </div>
      )}

      {busy === "read" && (
        <div className="row">
          <span className="muted">Reading...</span>
          <button type="button" className="btn" onClick={cancelReading}>
            Cancel
          </button>
        </div>
      )}

      {status !== null && (
        <div className="muted" role="status">
          {status}
        </div>
      )}
      {error !== null && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {items.length > 0 && (
        <>
          <ul className="import-list">
            {items.map((item) => (
              <li key={item.front} className="import-row">
                <div className="row">
                  <input
                    type="checkbox"
                    aria-label={`Select ${item.front}`}
                    checked={item.selected}
                    disabled={saving}
                    onChange={(event) =>
                      updateItem(item.front, { selected: event.target.checked })
                    }
                  />
                  <span className="import-word">{item.front}</span>
                  {item.likelyName && <span className="muted">(likely a name)</span>}
                </div>
                <input
                  type="text"
                  className="input"
                  aria-label={`Meaning of ${item.front}`}
                  placeholder="Meaning"
                  value={item.back}
                  disabled={saving}
                  onChange={(event) => updateItem(item.front, { back: event.target.value })}
                />
                <input
                  type="text"
                  className="input import-example"
                  aria-label={`Example for ${item.front}`}
                  placeholder="Example (optional)"
                  value={item.example}
                  disabled={saving}
                  onChange={(event) => updateItem(item.front, { example: event.target.value })}
                />
              </li>
            ))}
          </ul>

          {selected.length > MANY_SELECTED && (
            <div className="status-warn">
              {selected.length} words selected. That is a lot to learn at once.
            </div>
          )}
          {untranslated.length > 0 && (
            <div className="muted">
              Selected words without a meaning: {untranslated.length}. They will not be saved.
            </div>
          )}

          <div className="row">
            <button
              type="button"
              className="btn"
              disabled={!idle || untranslated.length === 0}
              onClick={() => void translate()}
            >
              {translatable.length > MAX_TRANSLATE_ITEMS
                ? `Translate next ${MAX_TRANSLATE_ITEMS}`
                : "Translate"}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!idle || saveable.length === 0}
              onClick={() => void save()}
            >
              Save
            </button>
            {busy === "translate" && <span className="muted">Translating...</span>}
            {saving && <span className="muted">Saving...</span>}
          </div>
        </>
      )}
    </section>
  );
}
