import { useState, type Dispatch, type SetStateAction } from "react";
import type { ApiClient, GrammarQuestion } from "../types";

export interface GrammarTabProps {
  api: ApiClient;
  /** Quiz progress owned by the parent, so it survives tab switches. Local when omitted. */
  sessionState?: [GrammarSession, Dispatch<SetStateAction<GrammarSession>>];
}

export interface GrammarSession {
  question: GrammarQuestion | null;
  selected: number | null;
  score: { correct: number; answered: number };
  loading: boolean;
  /** Last error shown to the learner, or null when there is none. */
  error: string | null;
}

export const EMPTY_GRAMMAR_SESSION: GrammarSession = {
  question: null,
  selected: null,
  score: { correct: 0, answered: 0 },
  loading: false,
  error: null,
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Grammar quiz tab backed by POST /api/quiz/grammar.
 * - Generates a multiple-choice question on demand.
 * - Checks the selected option against question.correct_index and displays explanation_pl as plain text.
 * - Tracks correct/total answered count for the current session.
 */
export function GrammarTab({ api, sessionState }: GrammarTabProps) {
  const localState = useState(EMPTY_GRAMMAR_SESSION);
  const [{ question, selected, score, loading, error }, setSession] = sessionState ?? localState;

  async function generate() {
    // Drop the old question so it cannot be answered (and counted) a second time.
    setSession((s) => ({ ...s, question: null, selected: null, loading: true, error: null }));
    try {
      const next = await api.generateGrammarQuiz();
      setSession((s) => ({ ...s, question: next, loading: false }));
    } catch (reason) {
      setSession((s) => ({ ...s, loading: false, error: errorMessage(reason) }));
    }
  }

  function answer(index: number) {
    if (question === null || selected !== null) return;
    const gained = index === question.correct_index ? 1 : 0;
    setSession((s) => ({
      ...s,
      selected: index,
      score: { correct: s.score.correct + gained, answered: s.score.answered + 1 },
    }));
  }

  function optionClass(index: number): string {
    if (question === null || selected === null) return "quiz-option";
    if (index === question.correct_index) return "quiz-option quiz-option-correct";
    if (index === selected) return "quiz-option quiz-option-wrong";
    return "quiz-option";
  }

  return (
    <section className="panel stack">
      <div className="row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={loading}
          onClick={() => void generate()}
        >
          New question
        </button>
        <span className="muted">{`Score: ${score.correct} / ${score.answered}`}</span>
      </div>

      {error !== null && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      {loading && <p className="muted">Generating a question...</p>}

      {question !== null && (
        <div className="card-box stack">
          <strong>{question.prompt}</strong>
          <div className="quiz-options">
            {question.options.map((option, index) => (
              <button
                key={index}
                type="button"
                className={optionClass(index)}
                disabled={selected !== null}
                onClick={() => answer(index)}
              >
                {option}
              </button>
            ))}
          </div>
          {selected !== null && (
            <div className="correction-box" role="status">
              <strong>
                {selected === question.correct_index
                  ? "Correct!"
                  : `Incorrect. The right answer is: ${question.options[question.correct_index] ?? ""}`}
              </strong>
              <div>{question.explanation_pl}</div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
