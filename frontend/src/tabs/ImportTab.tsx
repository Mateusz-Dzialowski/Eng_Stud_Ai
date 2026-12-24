import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useT } from "../i18n/language";
import { errorMessage, type UiMessage } from "../i18n/messages";
import { MAX_PDF_BYTES, openPdf, PdfImportError, type PdfTextDocument } from "../pdfText";
import type { ApiClient, BulkCardInput, TranslationItem } from "../types";
import {
  extractVocabulary,
  hasPolishLetters,
  parseWordList,
  splitCardBatches,
} from "../vocabImport";
import { PAGE_SIZE, pageCount, Pager } from "./Pager";

export type ImportMode = "file" | "text" | "list";

/** A word on the review list. */
export interface ReviewItem {
  front: string;
  back: string;
  example: string;
  selected: boolean;
  likelyName: boolean;
  /**
   * True when the text had Polish letters and the server did not find the word in its English
   * dictionary. Such words stay on the list, at its end, not selected.
   */
  maybeForeign: boolean;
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
  /**
   * Shown page of the review list, from 1, with PAGE_SIZE words per page. A new reading of
   * words goes back to 1. Selecting, translating and saving use the words of all pages.
   */
  page: number;
  /** True while the words marked maybeForeign are shown; a new reading of words hides them. */
  showForeign: boolean;
  /** Where the words on the review list came from; saved with the cards. */
  source: string;
  /** Operation in progress, or null when idle. */
  busy: "read" | "translate" | "save" | null;
  /** Last result shown to the learner, e.g. "Saved 2, skipped 0". */
  status: UiMessage | null;
  error: UiMessage | null;
}

export const EMPTY_IMPORT_SESSION: ImportSession = {
  mode: "text",
  text: "",
  wordList: "",
  pdf: null,
  textFile: null,
  items: [],
  page: 1,
  showForeign: false,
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

const MODES: ImportMode[] = ["file", "text", "list"];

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
 * - For a text with Polish letters, words that the server does not know as English
 *   (checkEnglishWords) go to the end of the list and are marked. Likely names are not checked.
 *   When the check fails, the list is built without it.
 * - Marked words are hidden until a button shows them; selected ones are always on the list.
 * - "Select all" above the list selects or clears the words of all its pages, not the hidden ones.
 * - The review list is shown in pages of PAGE_SIZE words.
 * - A repeated "Review words" adds only new words to an unsaved word-list review.
 * - "Translate" fills only empty meanings of the selected words, at most 12 per request.
 * - "Save" sends selected words with a meaning in batches (splitCardBatches); saved and skipped
 *   words leave the list, the others stay after an error.
 * - Words and cards over the server byte limits are not sent; they stay and are named.
 * - All imported and model text is rendered as plain text.
 */
export function ImportTab({ api, sessionState, openPdfImpl = openPdf }: ImportTabProps) {
  const t = useT();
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

  /** Changes the words on the list, on all its pages; hidden words stay as they are. */
  function setListedSelected(value: boolean) {
    const fronts = new Set(listedItems.map((item) => item.front));
    setSession((s) => ({
      ...s,
      items: s.items.map((item) =>
        fronts.has(item.front) ? { ...item, selected: value } : item
      ),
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
        throw new PdfImportError("too-large", "The PDF file is too large");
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
      if (!signal.aborted) patch({ busy: null, error: errorMessage(reason) });
    }
  }

  /** Builds the review list from a text, leaving out the words that already have a card. */
  async function reviewText(
    content: string,
    source: string,
    signal: AbortSignal,
    note: UiMessage | null
  ) {
    const { candidates, totalUnique } = extractVocabulary(content);
    const fronts = candidates.map((candidate) => candidate.word);
    const known = new Set<string>();
    for (let i = 0; i < fronts.length; i += MAX_LOOKUP_FRONTS) {
      const found = await api.findKnownFronts(fronts.slice(i, i + MAX_LOOKUP_FRONTS));
      if (signal.aborted) return;
      for (const front of found) known.add(front.toLowerCase());
    }
    const unknown = candidates.filter((candidate) => !known.has(candidate.word.toLowerCase()));
    let english: Set<string> | null = null;
    // Likely names are not checked: they are marked already and no dictionary has them all.
    const toCheck = unknown
      .filter(({ word, likelyName }) => !likelyName && fitsBytes(word, MAX_FRONT_BYTES))
      .map(({ word }) => word);
    // At most 300 candidates, so one request (limit 500) is enough.
    if (toCheck.length > 0 && hasPolishLetters(content)) {
      try {
        english = new Set(await api.checkEnglishWords(toCheck));
      } catch {
        // The filter is only a help: without it the import works as before.
      }
      if (signal.aborted) return;
    }
    const foreign = new Set(english ? toCheck.filter((word) => !english.has(word)) : []);
    const reviewItems = unknown.map(({ word, example, likelyName }) => ({
      front: word,
      back: "",
      example,
      selected: false,
      likelyName,
      maybeForeign: foreign.has(word),
    }));
    // The sort is stable, so the words keep their order within both groups.
    reviewItems.sort((a, b) => Number(a.maybeForeign) - Number(b.maybeForeign));
    const checked = candidates.length;
    const knownCount = checked - unknown.length;
    const summary: UiMessage = {
      text: (t) => {
        const parts = [
          t.import.uniqueWords(totalUnique),
          t.import.alreadyHaveCard(knownCount),
        ];
        if (totalUnique > checked) parts.push(t.import.checkedFirst(checked));
        return `${parts.join(", ")}.${note ? ` ${note.text(t)}` : ""}`;
      },
    };
    patch({
      items: reviewItems,
      page: 1,
      showForeign: false,
      source,
      busy: null,
      status: summary,
    });
  }

  async function findInText(content: string, source: string) {
    const signal = startReading();
    try {
      await reviewText(content, source, signal, null);
    } catch (reason) {
      if (!signal.aborted) patch({ busy: null, error: errorMessage(reason) });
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
      const { pageCount } = document;
      patch({ error: { text: (t) => t.import.pageRange(pageCount) } });
      return;
    }
    const last = Math.min(lastPage, firstPage + MAX_PAGES_PER_EXTRACTION - 1);
    const note: UiMessage | null =
      last < lastPage
        ? { text: (t) => t.import.pagesLimit(firstPage, last, MAX_PAGES_PER_EXTRACTION) }
        : null;
    const signal = startReading();
    try {
      const result = await document.extractText({ firstPage, lastPage: last, signal });
      if (signal.aborted) return;
      await reviewText(result.text, name, signal, note);
    } catch (reason) {
      if (!signal.aborted) patch({ busy: null, error: errorMessage(reason) });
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
        unique.set(key, {
          front,
          back,
          example,
          selected: true,
          likelyName: false,
          maybeForeign: false,
        });
      }
    }
    const lines = wordList.split("\n");
    const skippedNumbers = skippedLines.join(", ");
    patch({
      items: [...unique.values()],
      page: 1,
      showForeign: false,
      source: "word-list",
      // Only the lines that need a correction stay in the field.
      wordList: skippedLines.map((n) => lines[n - 1]?.replace(/\r$/, "") ?? "").join("\n"),
      status:
        skippedLines.length > 0 ? { text: (t) => t.import.skippedLines(skippedNumbers) } : null,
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
    const tooLongWords = tooLong.map((item) => item.front).join(", ");
    const skippedMessage: UiMessage | null =
      tooLong.length > 0 ? { text: (t) => t.import.tooLongTranslate(tooLongWords) } : null;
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
      patch({ busy: null, error: errorMessage(reason) });
    }
  }

  async function save() {
    const sent = saveable.filter((item) => fitsCardLimits(toCard(item)));
    const cards = sent.map(toCard);
    const tooLong = saveable.filter((item) => !sent.includes(item));
    const tooLongWords = tooLong.map((item) => item.front).join(", ");
    const skippedMessage: UiMessage | null =
      tooLong.length > 0 ? { text: (t) => t.import.tooLongSave(tooLongWords) } : null;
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
        // Copies, because the message is built later, when the counters may have grown.
        const counts = { created, skipped };
        const message: UiMessage = {
          text: (t) => {
            const saved = t.import.saved(counts.created, counts.skipped);
            return skippedMessage ? `${saved}. ${skippedMessage.text(t)}` : saved;
          },
        };
        setSession((s) => ({
          ...s,
          items: s.items.filter((item) => !done.has(item.front)),
          status: message,
        }));
      }
      patch({ busy: null });
    } catch (reason) {
      patch({ busy: null, error: errorMessage(reason) });
    }
  }

  const foreignCount = items.filter((item) => item.maybeForeign).length;
  // A selected word is never hidden: it would be saved without the learner seeing it.
  const listedItems = items.filter(
    (item) => !item.maybeForeign || item.selected || session.showForeign
  );
  // Words that left the list may have taken the last page with them.
  const pages = pageCount(listedItems.length, PAGE_SIZE);
  const page = Math.min(session.page, pages);
  const pageItems = listedItems.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const allSelected = listedItems.every((item) => item.selected);
  const someSelected = !allSelected && listedItems.some((item) => item.selected);

  const idle = busy === null;
  const saving = busy === "save";

  return (
    <section className="panel stack">
      <fieldset className="import-modes">
        <legend className="muted">{t.import.importFrom}</legend>
        {MODES.map((id) => (
          <label key={id} className="import-mode">
            <input
              type="radio"
              name="import-mode"
              checked={mode === id}
              onChange={() => patch({ mode: id })}
            />
            {t.import.modes[id]}
          </label>
        ))}
      </fieldset>

      {mode === "file" && (
        <div className="stack">
          <label className="stack">
            {t.import.chooseFile}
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
                {t.import.pageCount(pdf.name, pdf.document.pageCount)}
              </div>
              <div className="row">
                {(
                  [
                    ["firstPage", t.import.firstPage],
                    ["lastPage", t.import.lastPage],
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
                {t.import.findWords}
              </button>
            </div>
          )}
        </div>
      )}

      {mode === "text" && (
        <div className="stack">
          <textarea
            className="textarea"
            lang="en"
            aria-label={t.import.englishTextLabel}
            placeholder={t.import.englishTextPlaceholder}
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
              {t.import.findWords}
            </button>
          </div>
        </div>
      )}

      {mode === "list" && (
        <div className="stack">
          <textarea
            className="textarea"
            aria-label={t.import.wordListLabel}
            placeholder={t.import.wordListPlaceholder}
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
              {t.import.reviewWords}
            </button>
          </div>
        </div>
      )}

      {busy === "read" && (
        <div className="row">
          <span className="muted">{t.import.reading}</span>
          <button type="button" className="btn" onClick={cancelReading}>
            {t.common.cancel}
          </button>
        </div>
      )}

      {status !== null && (
        <div className="muted" role="status">
          {status.text(t)}
        </div>
      )}
      {error !== null && (
        <div className="error-banner" role="alert">
          {error.text(t)}
        </div>
      )}

      {items.length > 0 && (
        <>
          {listedItems.length > 0 && (
            <label className="import-mode">
              <input
                type="checkbox"
                // "indeterminate" has no HTML attribute, so it is set on the element.
                ref={(box) => {
                  if (box) box.indeterminate = someSelected;
                }}
                checked={allSelected}
                disabled={saving}
                onChange={() => setListedSelected(!allSelected)}
              />
              {t.import.selectAll(listedItems.length)}
            </label>
          )}
          <ul className="import-list">
            {pageItems.map((item) => (
              <li key={item.front} className="import-row">
                <div className="row">
                  <input
                    type="checkbox"
                    aria-label={t.import.select(item.front)}
                    checked={item.selected}
                    disabled={saving}
                    onChange={(event) =>
                      updateItem(item.front, { selected: event.target.checked })
                    }
                  />
                  <span className="import-word" lang="en">
                    {item.front}
                  </span>
                  {item.likelyName && <span className="muted">{t.import.likelyName}</span>}
                  {item.maybeForeign && <span className="muted">{t.import.maybeForeign}</span>}
                </div>
                <input
                  type="text"
                  className="input"
                  lang="pl"
                  aria-label={t.import.meaningOf(item.front)}
                  placeholder={t.import.meaning}
                  value={item.back}
                  disabled={saving}
                  onChange={(event) => updateItem(item.front, { back: event.target.value })}
                />
                <input
                  type="text"
                  className="input import-example"
                  lang="en"
                  aria-label={t.import.exampleFor(item.front)}
                  placeholder={t.common.exampleOptional}
                  value={item.example}
                  disabled={saving}
                  onChange={(event) => updateItem(item.front, { example: event.target.value })}
                />
              </li>
            ))}
          </ul>
          <Pager page={page} pageCount={pages} onChange={(next) => patch({ page: next })} />
          {foreignCount > 0 && (
            <div className="row">
              <button
                type="button"
                className={session.showForeign ? "btn btn-primary" : "btn"}
                aria-pressed={session.showForeign}
                onClick={() => patch({ showForeign: !session.showForeign })}
              >
                {t.import.showForeign(foreignCount)}
              </button>
            </div>
          )}

          {selected.length > MANY_SELECTED && (
            <div className="status-warn">
              {t.import.manySelected(selected.length)}
            </div>
          )}
          {untranslated.length > 0 && (
            <div className="muted">
              {t.import.withoutMeaning(untranslated.length)}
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
                ? t.import.translateNext(MAX_TRANSLATE_ITEMS)
                : t.import.translate}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!idle || saveable.length === 0}
              onClick={() => void save()}
            >
              {t.import.save}
            </button>
            {busy === "translate" && <span className="muted">{t.import.translating}</span>}
            {saving && <span className="muted">{t.import.saving}</span>}
          </div>
        </>
      )}
    </section>
  );
}
