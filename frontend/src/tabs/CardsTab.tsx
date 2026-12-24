import { useEffect, useState, type FormEvent } from "react";
import type { ApiClient, Card } from "../types";
import { DeleteCardButton } from "./DeleteCardButton";
import { VocabGenerator } from "./VocabGenerator";

export interface CardsTabProps {
  api: ApiClient;
}

/** SM-2 grades; the array index is the quality value sent to the server. */
const GRADE_LABELS = ["Again", "Hard", "Difficult", "OK", "Good", "Easy"] as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * SM-2 Flashcards tab backed by GET /api/cards, POST /api/cards, and POST /api/cards/review.
 * - Supports toggling between "Due now" (dueOnly: true) and "All cards" (dueOnly: false).
 * - Displays front, reveals back/example on demand, and submits quality grades 0..5.
 * - Includes a form to add a new flashcard (front, back, optional example).
 */
export function CardsTab({ api }: CardsTabProps) {
  // A new object on every toggle click, so clicking the active mode reloads the list.
  const [query, setQuery] = useState({ dueOnly: true });
  const [queue, setQueue] = useState<Card[]>([]);
  const [loading, setLoading] = useState(true);
  const [revealedId, setRevealedId] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      setError("Front and back are required.");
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
            {dueOnly ? "Due now" : "All cards"}
          </button>
        ))}
        {!loading && <span className="muted">Cards in queue: {queue.length}</span>}
      </div>

      {error !== null && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p className="muted">Loading cards...</p>
      ) : card === undefined ? (
        // After a failed load the queue is unknown, not empty.
        error === null && <p className="muted">No cards to review.</p>
      ) : (
        <div className="card-box stack">
          <strong>{card.front}</strong>
          {revealedId === card.id ? (
            <>
              <div>{card.back}</div>
              {card.example && <div className="muted">{card.example}</div>}
              <div className="quality-grid">
                {GRADE_LABELS.map((label, quality) => (
                  <button
                    key={label}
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
              Show answer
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
        <h3>New card</h3>
        <label htmlFor="card-front">Front</label>
        <input
          id="card-front"
          className="input"
          required
          value={front}
          onChange={(event) => setFront(event.target.value)}
        />
        <label htmlFor="card-back">Back</label>
        <input
          id="card-back"
          className="input"
          required
          value={back}
          onChange={(event) => setBack(event.target.value)}
        />
        <label htmlFor="card-example">Example (optional)</label>
        <input
          id="card-example"
          className="input"
          value={example}
          onChange={(event) => setExample(event.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={adding}>
          Add card
        </button>
      </form>

      {/* A copy of the query is a new object, so the queue is loaded again. */}
      <VocabGenerator api={api} onSaved={() => setQuery((current) => ({ ...current }))} />
    </section>
  );
}
