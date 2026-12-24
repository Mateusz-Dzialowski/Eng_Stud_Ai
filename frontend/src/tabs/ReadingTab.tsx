import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";
import { useT } from "../i18n/language";
import { errorMessage, type UiMessage } from "../i18n/messages";
import { createLatestOnly } from "../latestOnly";
import { splitPassageForDisplay, tokenizeChunk, type TextToken } from "../readingChunks";
import type { ApiClient, ReadingPassage, TranslationResult } from "../types";
import {
  extendRange,
  MAX_CONTEXT_BYTES,
  MAX_EXAMPLE_BYTES,
  phraseText,
  sentenceAround,
  type TokenRange,
} from "../wordContext";
import { WordCardPanel, type MeaningState } from "./WordCardPanel";

/** Unsent fields of the "New passage" form. */
export interface ReadingDraft {
  title: string;
  level: string;
  body: string;
}

export const EMPTY_READING_DRAFT: ReadingDraft = { title: "", level: "", body: "" };

export interface ReadingTabProps {
  api: ApiClient;
  /** Form draft owned by the parent, so it survives tab switches. Local when omitted. */
  draftState?: [ReadingDraft, Dispatch<SetStateAction<ReadingDraft>>];
}

/**
 * The selected word or phrase. `key` is new for every selection, so that answers can be matched
 * to it and the card form starts empty again.
 */
interface WordSelection {
  key: number;
  chunkIndex: number;
  /** Token index of the clicked word. */
  clicked: number;
  range: TokenRange;
}

/** One request for the meaning of a selection. */
interface LookupQuery {
  key: number;
  word: string;
  context: string;
}

function toMeaning(
  result: { ok: true; value: TranslationResult } | { ok: false; error: unknown }
): MeaningState {
  if (!result.ok) return { status: "error", message: errorMessage(result.error) };
  const back = result.value.translations[0]?.back.trim();
  return back
    ? { status: "ready", back }
    : { status: "error", message: { text: (t) => t.reading.noMeaning } };
}

/**
 * Reading passages tab backed by GET /api/reading, POST /api/reading, and POST /api/cards.
 * - Lists saved passages and lets the user add a new passage (title, optional level, body).
 * - Displays the selected passage in chunks via splitPassageForDisplay + tokenizeChunk.
 * - Clicking a word shows its meaning in that sentence (POST /api/vocab/translate) and lets the
 *   learner extend it to a phrase and save it as a flashcard (source: "reading").
 */
export function ReadingTab({ api, draftState }: ReadingTabProps) {
  const t = useT();
  const [passages, setPassages] = useState<ReadingPassage[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selection, setSelection] = useState<WordSelection | null>(null);
  // Both remember which selection they belong to, so late answers are not shown for another one.
  const [lookup, setLookup] = useState<{ key: number; meaning: MeaningState } | null>(null);
  const [knownKey, setKnownKey] = useState<number | null>(null);
  const lastKey = useRef(0);
  const translator = useRef<{ request(query: LookupQuery): void } | null>(null);
  const [error, setError] = useState<UiMessage | null>(null);
  const [adding, setAdding] = useState(false);
  const localDraftState = useState(EMPTY_READING_DRAFT);
  const [{ title, level, body }, setDraft] = draftState ?? localDraftState;

  useEffect(() => {
    let cancelled = false;
    api
      .listReadings(50)
      .then((loaded) => {
        if (cancelled) return;
        // Keep a passage that was added while the list was still loading.
        setPassages((previous) => [
          ...previous,
          ...loaded.filter((item) => !previous.some((known) => known.id === item.id)),
        ]);
        setSelectedId((current) => current ?? loaded[0]?.id ?? null);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  // Created in an effect, because cancel() is final and StrictMode runs effects twice.
  useEffect(() => {
    const runner = createLatestOnly(
      ({ word, context }: LookupQuery) => api.translateWords([{ word, context }]),
      (query, result) => setLookup({ key: query.key, meaning: toMeaning(result) })
    );
    translator.current = runner;
    return () => runner.cancel();
  }, [api]);

  const passage = passages.find((item) => item.id === selectedId);
  const chunks = useMemo(
    () => (passage ? splitPassageForDisplay(passage.body).map((chunk) => tokenizeChunk(chunk)) : []),
    [passage]
  );

  function selectPassage(id: number) {
    setSelectedId(id);
    setSelection(null);
  }

  function requestMeaning(key: number, tokens: TextToken[], range: TokenRange) {
    setLookup(null);
    translator.current?.request({
      key,
      word: phraseText(tokens, range),
      context: sentenceAround(tokens, range, MAX_CONTEXT_BYTES),
    });
  }

  function choose(chunkIndex: number, clicked: number, range: TokenRange) {
    const tokens = chunks[chunkIndex];
    if (!tokens) return;
    const key = ++lastKey.current;
    setSelection({ key, chunkIndex, clicked, range });
    requestMeaning(key, tokens, range);
    api
      .findKnownFronts([phraseText(tokens, range)])
      .then((known) => {
        if (key === lastKey.current && known.length > 0) setKnownKey(key);
      })
      // Only a hint: without it the card can still be saved.
      .catch(() => {});
  }

  function chooseWord(chunkIndex: number, tokenIndex: number) {
    // Choosing the same selection again would empty the card form and repeat the lookup.
    const alreadyChosen =
      selection?.chunkIndex === chunkIndex &&
      selection.range.first === tokenIndex &&
      selection.range.last === tokenIndex;
    if (!alreadyChosen) choose(chunkIndex, tokenIndex, { first: tokenIndex, last: tokenIndex });
  }

  /** The card panel for the current selection in this chunk. */
  function renderPanel({ key, chunkIndex, clicked, range }: WordSelection, tokens: TextToken[]) {
    const previous = extendRange(tokens, range, -1);
    const next = extendRange(tokens, range, 1);
    const extended = range.first !== clicked || range.last !== clicked;
    return (
      <WordCardPanel
        key={key}
        api={api}
        word={phraseText(tokens, range)}
        example={sentenceAround(tokens, range, MAX_EXAMPLE_BYTES)}
        meaning={lookup?.key === key ? lookup.meaning : { status: "loading" }}
        known={knownKey === key}
        onRetry={() => requestMeaning(key, tokens, range)}
        onAddPrevious={previous ? () => choose(chunkIndex, clicked, previous) : undefined}
        onAddNext={next ? () => choose(chunkIndex, clicked, next) : undefined}
        onReset={
          extended
            ? () => choose(chunkIndex, clicked, { first: clicked, last: clicked })
            : undefined
        }
      />
    );
  }

  function updateDraft(field: keyof ReadingDraft, value: string) {
    setDraft((draft) => ({ ...draft, [field]: value }));
  }

  async function addPassage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { title: title.trim(), level: level.trim(), body: body.trim() };
    if (!input.title || !input.body) {
      setError({ text: (t) => t.reading.titleBodyRequired });
      return;
    }
    setAdding(true);
    setError(null);
    try {
      const created = await api.createReading(input);
      setPassages((previous) => [created, ...previous.filter((item) => item.id !== created.id)]);
      selectPassage(created.id);
      setDraft(EMPTY_READING_DRAFT);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setAdding(false);
    }
  }

  return (
    <section className="panel stack">
      {error !== null && (
        <div className="error-banner" role="alert">
          {error.text(t)}
        </div>
      )}

      <div className="row">
        {passages.map((item) => (
          <button
            key={item.id}
            type="button"
            lang="en"
            className={item.id === selectedId ? "btn btn-primary" : "btn"}
            aria-pressed={item.id === selectedId}
            onClick={() => selectPassage(item.id)}
          >
            {item.level ? `${item.title} (${item.level})` : item.title}
          </button>
        ))}
      </div>

      {passage && (
        <article className="card-box stack">
          <h3 lang="en">{passage.title}</h3>
          <p className="muted">{t.reading.clickWordHint}</p>
          {chunks.map((tokens, chunkIndex) => (
            <div key={`${passage.id}-${chunkIndex}`} className="stack">
              <p lang="en" style={{ whiteSpace: "pre-wrap" }}>
                {tokens.map((token, tokenIndex) => {
                  const selected =
                    selection?.chunkIndex === chunkIndex &&
                    tokenIndex >= selection.range.first &&
                    tokenIndex <= selection.range.last;
                  return token.word === null ? (
                    <span key={tokenIndex}>{token.text}</span>
                  ) : (
                    <button
                      key={tokenIndex}
                      type="button"
                      className="word-token"
                      aria-pressed={selected || undefined}
                      onClick={() => chooseWord(chunkIndex, tokenIndex)}
                    >
                      {token.text}
                    </button>
                  );
                })}
              </p>
              {/* The panel opens under the clicked chunk, so it stays on screen on a phone. */}
              {selection?.chunkIndex === chunkIndex && renderPanel(selection, tokens)}
            </div>
          ))}
        </article>
      )}

      <form className="stack" onSubmit={(event) => void addPassage(event)}>
        <h3>{t.reading.newPassage}</h3>
        <label htmlFor="passage-title">{t.reading.passageTitle}</label>
        <input
          id="passage-title"
          className="input"
          lang="en"
          required
          value={title}
          onChange={(event) => updateDraft("title", event.target.value)}
        />
        <label htmlFor="passage-level">{t.reading.passageLevel}</label>
        <input
          id="passage-level"
          className="input"
          value={level}
          onChange={(event) => updateDraft("level", event.target.value)}
        />
        <label htmlFor="passage-body">{t.reading.passageText}</label>
        <textarea
          id="passage-body"
          className="textarea"
          lang="en"
          required
          value={body}
          onChange={(event) => updateDraft("body", event.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={adding}>
          {t.reading.addPassage}
        </button>
      </form>
    </section>
  );
}
