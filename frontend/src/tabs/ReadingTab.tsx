import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";
import { splitPassageForDisplay, tokenizeChunk } from "../readingChunks";
import type { ApiClient, ReadingPassage } from "../types";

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

/** The clicked word; `key` changes on every click so the form starts empty again. */
interface WordSelection {
  key: number;
  word: string;
  chunkIndex: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Quick inline form that saves one word from the passage as a flashcard. */
function WordCardForm({ api, word }: { api: ApiClient; word: string }) {
  const [back, setBack] = useState("");
  const [example, setExample] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!back.trim()) {
      setError("Back / Meaning is required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.createCard({
        front: word,
        back: back.trim(),
        example: example.trim(),
        source: "reading",
      });
      setSaved(true);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  if (saved) {
    return (
      <p className="correction-box" role="status">
        {`Saved "${word}" as a flashcard.`}
      </p>
    );
  }

  return (
    <form className="card-box stack" onSubmit={(event) => void save(event)}>
      <label htmlFor="word-front">Front</label>
      <input id="word-front" className="input" value={word} readOnly />
      <label htmlFor="word-back">Back / Meaning</label>
      <input
        id="word-back"
        className="input"
        required
        value={back}
        onChange={(event) => setBack(event.target.value)}
      />
      <label htmlFor="word-example">Example (optional)</label>
      <input
        id="word-example"
        className="input"
        value={example}
        onChange={(event) => setExample(event.target.value)}
      />
      {error !== null && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <button type="submit" className="btn btn-primary" disabled={saving}>
        Save card
      </button>
    </form>
  );
}

/**
 * Reading passages tab backed by GET /api/reading, POST /api/reading, and POST /api/cards.
 * - Lists saved passages and lets the user add a new passage (title, optional level, body).
 * - Displays the selected passage in chunks via splitPassageForDisplay + tokenizeChunk.
 * - Clicking a vocabulary word opens a quick inline form to save it as a flashcard (source: "reading").
 */
export function ReadingTab({ api, draftState }: ReadingTabProps) {
  const [passages, setPassages] = useState<ReadingPassage[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selection, setSelection] = useState<WordSelection | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  const passage = passages.find((item) => item.id === selectedId);
  const chunks = useMemo(
    () => (passage ? splitPassageForDisplay(passage.body).map((chunk) => tokenizeChunk(chunk)) : []),
    [passage]
  );

  function selectPassage(id: number) {
    setSelectedId(id);
    setSelection(null);
  }

  function selectWord(word: string, chunkIndex: number) {
    setSelection((previous) => ({ key: (previous?.key ?? 0) + 1, word, chunkIndex }));
  }

  function updateDraft(field: keyof ReadingDraft, value: string) {
    setDraft((draft) => ({ ...draft, [field]: value }));
  }

  async function addPassage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { title: title.trim(), level: level.trim(), body: body.trim() };
    if (!input.title || !input.body) {
      setError("Title and passage text are required.");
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
          {error}
        </div>
      )}

      <div className="row">
        {passages.map((item) => (
          <button
            key={item.id}
            type="button"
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
          <h3>{passage.title}</h3>
          <p className="muted">Click a word to save it as a flashcard.</p>
          {chunks.map((tokens, chunkIndex) => (
            <div key={`${passage.id}-${chunkIndex}`} className="stack">
              <p style={{ whiteSpace: "pre-wrap" }}>
                {tokens.map((token, tokenIndex) => {
                  const { word } = token;
                  return word === null ? (
                    <span key={tokenIndex}>{token.text}</span>
                  ) : (
                    <button
                      key={tokenIndex}
                      type="button"
                      className="word-token"
                      onClick={() => selectWord(word, chunkIndex)}
                    >
                      {token.text}
                    </button>
                  );
                })}
              </p>
              {/* The form opens under the clicked chunk, so it stays on screen on a phone. */}
              {selection?.chunkIndex === chunkIndex && (
                <WordCardForm key={selection.key} api={api} word={selection.word} />
              )}
            </div>
          ))}
        </article>
      )}

      <form className="stack" onSubmit={(event) => void addPassage(event)}>
        <h3>New passage</h3>
        <label htmlFor="passage-title">Title</label>
        <input
          id="passage-title"
          className="input"
          required
          value={title}
          onChange={(event) => updateDraft("title", event.target.value)}
        />
        <label htmlFor="passage-level">Level (optional, e.g. A2, B1, B2)</label>
        <input
          id="passage-level"
          className="input"
          value={level}
          onChange={(event) => updateDraft("level", event.target.value)}
        />
        <label htmlFor="passage-body">Passage text</label>
        <textarea
          id="passage-body"
          className="textarea"
          required
          value={body}
          onChange={(event) => updateDraft("body", event.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={adding}>
          Add passage
        </button>
      </form>
    </section>
  );
}
