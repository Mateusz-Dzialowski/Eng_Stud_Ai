import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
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
export function WordCardPanel({
  api,
  word,
  example,
  meaning,
  known,
  onRetry,
  onAddPrevious,
  onAddNext,
  onReset,
}: WordCardPanelProps): ReactElement {
  // null means "not typed yet", so the meaning from the model can be shown.
  const [typedBack, setTypedBack] = useState<string | null>(null);
  const [exampleText, setExampleText] = useState(example);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const back = typedBack ?? (meaning.status === "ready" ? meaning.back : "");

  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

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
        example: exampleText.trim(),
        source: "reading",
      });
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div ref={panel} className="card-box stack">
      {/* Outside the form, so these buttons never save the card. */}
      <div className="row">
        {onAddPrevious && (
          <button type="button" className="btn" onClick={onAddPrevious}>
            Add previous word
          </button>
        )}
        {onAddNext && (
          <button type="button" className="btn" onClick={onAddNext}>
            Add next word
          </button>
        )}
        {onReset && (
          <button type="button" className="btn" onClick={onReset}>
            Reset
          </button>
        )}
      </div>

      {meaning.status === "loading" && (
        <p className="muted" role="status">
          Looking up the meaning...
        </p>
      )}
      {meaning.status === "error" && (
        <div className="error-banner" role="alert">
          {meaning.message}{" "}
          <button type="button" className="btn" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      {known && <p className="muted">Already in your flashcards.</p>}

      {saved ? (
        <p className="correction-box" role="status">
          {`Saved "${word}" as a flashcard.`}
        </p>
      ) : (
        <form className="stack" onSubmit={(event) => void save(event)}>
          <label htmlFor="word-front">Front</label>
          <input id="word-front" className="input" value={word} readOnly />
          <label htmlFor="word-back">Back / Meaning</label>
          <input
            id="word-back"
            className="input"
            required
            value={back}
            onChange={(event) => setTypedBack(event.target.value)}
          />
          <label htmlFor="word-example">Example (optional)</label>
          <input
            id="word-example"
            className="input"
            value={exampleText}
            onChange={(event) => setExampleText(event.target.value)}
          />
          {error !== null && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving || known}>
            Save card
          </button>
        </form>
      )}
    </div>
  );
}
