import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import { useT } from "../i18n/language";
import { errorMessage, type UiMessage } from "../i18n/messages";
import type { ApiClient } from "../types";

/** Progress of looking up the meaning of the selected word or phrase. */
export type MeaningState =
  | { status: "loading" }
  | { status: "ready"; back: string }
  | { status: "error"; message: UiMessage };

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
  const t = useT();
  // null means "not typed yet", so the meaning from the model can be shown.
  const [typedBack, setTypedBack] = useState<string | null>(null);
  const [exampleText, setExampleText] = useState(example);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<UiMessage | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const back = typedBack ?? (meaning.status === "ready" ? meaning.back : "");

  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!back.trim()) {
      setError({ text: (t) => t.wordPanel.backMeaningRequired });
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
      setError(errorMessage(reason));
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
            {t.wordPanel.addPreviousWord}
          </button>
        )}
        {onAddNext && (
          <button type="button" className="btn" onClick={onAddNext}>
            {t.wordPanel.addNextWord}
          </button>
        )}
        {onReset && (
          <button type="button" className="btn" onClick={onReset}>
            {t.wordPanel.reset}
          </button>
        )}
      </div>

      {meaning.status === "loading" && (
        <p className="muted" role="status">
          {t.wordPanel.lookingUp}
        </p>
      )}
      {meaning.status === "error" && (
        <div className="error-banner" role="alert">
          {meaning.message.text(t)}{" "}
          <button type="button" className="btn" onClick={onRetry}>
            {t.wordPanel.tryAgain}
          </button>
        </div>
      )}
      {known && <p className="muted">{t.wordPanel.alreadyKnown}</p>}

      {saved ? (
        <p className="correction-box" role="status">
          {t.wordPanel.saved(word)}
        </p>
      ) : (
        <form className="stack" onSubmit={(event) => void save(event)}>
          <label htmlFor="word-front">{t.common.front}</label>
          <input id="word-front" className="input" lang="en" value={word} readOnly />
          <label htmlFor="word-back">{t.wordPanel.backMeaning}</label>
          <input
            id="word-back"
            className="input"
            lang="pl"
            required
            value={back}
            onChange={(event) => setTypedBack(event.target.value)}
          />
          <label htmlFor="word-example">{t.common.exampleOptional}</label>
          <input
            id="word-example"
            className="input"
            lang="en"
            value={exampleText}
            onChange={(event) => setExampleText(event.target.value)}
          />
          {error !== null && (
            <div className="error-banner" role="alert">
              {error.text(t)}
            </div>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving || known}>
            {t.wordPanel.saveCard}
          </button>
        </form>
      )}
    </div>
  );
}
