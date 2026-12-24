import { useEffect, useState, type FormEvent } from "react";
import { useT } from "../i18n/language";
import { errorMessage, type UiMessage } from "../i18n/messages";
import type { ApiClient, Card } from "../types";
import { DeleteCardButton } from "./DeleteCardButton";
import { VocabGenerator } from "./VocabGenerator";

export interface CardsTabProps {
  api: ApiClient;
}

/**
 * SM-2 Flashcards tab backed by GET /api/cards, POST /api/cards, and POST /api/cards/review.
 * - Supports toggling between "Due now" (dueOnly: true) and "All cards" (dueOnly: false).
 * - Displays front, reveals back/example on demand, and submits quality grades 0..5.
 * - Includes a form to add a new flashcard (front, back, optional example).
 */
export function CardsTab({ api }: CardsTabProps) {
  const t = useT();
  // A new object on every toggle click, so clicking the active mode reloads the list.
  const [query, setQuery] = useState({ dueOnly: true });
  const [queue, setQueue] = useState<Card[]>([]);
  const [loading, setLoading] = useState(true);
  const [revealedId, setRevealedId] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<UiMessage | null>(null);
  const [front, setFront] = useState("");
  const [back, setBack] = useState("");
  const [example, setExample] = useState("");

  useEffect(() => {
    // Set by the cleanup so that a slow, outdated response is ignored.
    let cancelled = false;
    setLoading(true);
    setError(null);
    setQueue([]);
    setRevealedId(null);
    api
      .listCards({ dueOnly: query.dueOnly, limit: 200 })
      .then((cards) => {
        if (cancelled) return;
        // Keep the cards added while the list was loading, after the loaded ones.
        setQueue((previous) => [
          ...cards,
          ...previous.filter((item) => !cards.some((c) => c.id === item.id)),
        ]);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, query]);

  const card = queue[0];

  // Takes a graded or deleted card out of the queue.
  function removeCard(cardId: number) {
    setQueue((cards) => cards.filter((item) => item.id !== cardId));
    // A late response must not hide the answer of another card.
    setRevealedId((current) => (current === cardId ? null : current));
    // The due batch is finished: fetch the next one, unless the mode changed meanwhile.
    if (query.dueOnly && queue.every((item) => item.id === cardId)) {
      setQuery((current) => (current === query ? { dueOnly: true } : current));
    }
  }

  async function grade(cardId: number, quality: number) {
    setReviewing(true);
    setError(null);
    try {
      await api.reviewCard({ cardId, quality });
      removeCard(cardId);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setReviewing(false);
    }
  }

  async function addCard(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = {
      front: front.trim(),
      back: back.trim(),
      example: example.trim(),
      source: "manual",
    };
    if (!input.front || !input.back) {
      setError({ text: (t) => t.cards.frontBackRequired });
      return;
    }
    setAdding(true);
    setError(null);
    try {
      const created = await api.createCard(input);
      setQueue((cards) =>
        cards.some((item) => item.id === created.id) ? cards : [...cards, created]
      );
      setFront("");
      setBack("");
      setExample("");
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setAdding(false);
    }
  }

  return (
    <section className="panel stack">
      <div className="row">
        {[true, false].map((dueOnly) => (
          <button
            key={String(dueOnly)}
            type="button"
            className={query.dueOnly === dueOnly ? "btn btn-primary" : "btn"}
            aria-pressed={query.dueOnly === dueOnly}
            onClick={() => setQuery({ dueOnly })}
          >
            {dueOnly ? t.cards.dueNow : t.cards.allCards}
          </button>
        ))}
        {!loading && <span className="muted">{t.cards.inQueue(queue.length)}</span>}
      </div>

      {error !== null && (
        <div className="error-banner" role="alert">
          {error.text(t)}
        </div>
      )}

      {loading ? (
        <p className="muted">{t.cards.loading}</p>
      ) : card === undefined ? (
        // After a failed load the queue is unknown, not empty.
        error === null && <p className="muted">{t.cards.noCards}</p>
      ) : (
        <div className="card-box stack">
          <strong lang="en">{card.front}</strong>
          {revealedId === card.id ? (
            <>
              <div>{card.back}</div>
              {card.example && (
                <div className="muted" lang="en">
                  {card.example}
                </div>
              )}
              <div className="quality-grid">
                {t.cards.grades.map((label, quality) => (
                  // The array index is the SM-2 quality value sent to the server.
                  <button
                    key={quality}
                    type="button"
                    className="btn"
                    disabled={reviewing}
                    onClick={() => void grade(card.id, quality)}
                  >
                    {`${quality} - ${label}`}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => setRevealedId(card.id)}>
              {t.cards.showAnswer}
            </button>
          )}
          {/* The key gives every card its own button, so an open question never moves on. */}
          <DeleteCardButton
            key={card.id}
            api={api}
            cardId={card.id}
            disabled={reviewing}
            onDeleted={(cardId) => {
              // An older error may be about the card that is gone now.
              setError(null);
              removeCard(cardId);
            }}
          />
        </div>
      )}

      <form className="stack" onSubmit={(event) => void addCard(event)}>
        <h3>{t.cards.newCard}</h3>
        <label htmlFor="card-front">{t.common.front}</label>
        <input
          id="card-front"
          className="input"
          lang="en"
          required
          value={front}
          onChange={(event) => setFront(event.target.value)}
        />
        <label htmlFor="card-back">{t.cards.back}</label>
        <input
          id="card-back"
          className="input"
          required
          value={back}
          onChange={(event) => setBack(event.target.value)}
        />
        <label htmlFor="card-example">{t.common.exampleOptional}</label>
        <input
          id="card-example"
          className="input"
          lang="en"
          value={example}
          onChange={(event) => setExample(event.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={adding}>
          {t.cards.addCard}
        </button>
      </form>

      {/* A copy of the query is a new object, so the queue is loaded again. */}
      <VocabGenerator api={api} onSaved={() => setQuery((current) => ({ ...current }))} />
    </section>
  );
}
