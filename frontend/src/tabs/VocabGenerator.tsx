import { useEffect, useRef, useState, type FormEvent } from "react";
import { useT } from "../i18n/language";
import { errorMessage, type UiMessage } from "../i18n/messages";
import type { ApiClient, CefrLevel, GeneratedCard } from "../types";
import { generateVocabulary } from "../vocabGeneration";
import { utf8Length } from "../wordContext";

export interface VocabGeneratorProps {
  api: ApiClient;
  /**
   * Called after a run that saved at least one card (also a stopped one), and after every failed
   * run, because the server may have saved cards although the answer never arrived.
   * Not called after unmounting.
   */
  onSaved: () => void;
}

const LEVELS: CefrLevel[] = ["A1", "A2", "B1", "B2", "C1"];
const WORD_COUNTS = [5, 10, 20];
/** Server limit, in UTF-8 bytes (not string length). */
const MAX_TOPIC_BYTES = 80;

/**
 * Form that asks the local model for new words and saves them as flashcards.
 * - Fields: "Level" (A1-C1, default B1), "Topic (optional)", "Number of words" (5, 10, 20;
 *   default 10). "Generate and save" starts a run, "Stop" ends it after the current batch
 *   and shows "Stopping..." (disabled) until then.
 * - Shows the progress in role="status" and the list of saved cards (word, meaning, example).
 * - Shows an error in role="alert" and keeps the cards saved by earlier batches.
 * - Unmounting ends the run after the current batch and reports no errors.
 * - All model text is rendered as plain text.
 */
export function VocabGenerator({ api, onSaved }: VocabGeneratorProps) {
  const t = useT();
  const [level, setLevel] = useState<CefrLevel>("B1");
  const [topic, setTopic] = useState("");
  const [total, setTotal] = useState(10);
  const [running, setRunning] = useState(false);
  // Only for the button: the loop reads stopRequested.
  const [stopping, setStopping] = useState(false);
  const [cards, setCards] = useState<GeneratedCard[]>([]);
  const [summary, setSummary] = useState<UiMessage | null>(null);
  const [error, setError] = useState<UiMessage | null>(null);
  // Refs, not state: the running loop must see the newest value.
  const stopRequested = useRef(false);
  const unmounted = useRef(false);

  useEffect(() => {
    // Reset here, because StrictMode runs the effect, its cleanup and the effect again.
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (utf8Length(topic.trim()) > MAX_TOPIC_BYTES) {
      setSummary(null);
      setError({ text: (t) => t.vocabGenerator.topicTooLong });
      return;
    }
    stopRequested.current = false;
    setStopping(false);
    setRunning(true);
    setCards([]);
    setSummary(null);
    setError(null);
    let saved = 0;
    let failed = false;
    try {
      const outcome = await generateVocabulary(
        api,
        { level, topic, total },
        (created) => {
          saved += created.length;
          setCards((previous) => [...previous, ...created]);
        },
        () => stopRequested.current || unmounted.current
      );
      const count = saved;
      if (outcome === "done") {
        setSummary({ text: (t) => t.vocabGenerator.done(count) });
      } else if (outcome === "stopped") {
        setSummary({ text: (t) => t.vocabGenerator.stopped(count, total) });
      } else {
        setSummary({ text: (t) => t.vocabGenerator.exhausted(count, total) });
      }
    } catch (reason) {
      failed = true;
      setError(errorMessage(reason));
    }
    if (unmounted.current) return;
    setRunning(false);
    if (saved > 0 || failed) onSaved();
  }

  function stop() {
    stopRequested.current = true;
    setStopping(true);
  }

  const status = running
    ? t.vocabGenerator.progress(cards.length, total)
    : (summary?.text(t) ?? null);

  return (
    <form className="stack" onSubmit={(event) => void generate(event)}>
      <h3>{t.vocabGenerator.heading}</h3>
      <label htmlFor="generate-level">{t.vocabGenerator.level}</label>
      <select
        id="generate-level"
        className="select"
        value={level}
        disabled={running}
        onChange={(event) => setLevel(event.target.value as CefrLevel)}
      >
        {LEVELS.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <label htmlFor="generate-topic">{t.vocabGenerator.topicOptional}</label>
      <input
        id="generate-topic"
        className="input"
        value={topic}
        disabled={running}
        onChange={(event) => setTopic(event.target.value)}
      />
      <label htmlFor="generate-count">{t.vocabGenerator.wordCount}</label>
      <select
        id="generate-count"
        className="select"
        value={total}
        disabled={running}
        onChange={(event) => setTotal(Number(event.target.value))}
      >
        {WORD_COUNTS.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={running}>
          {t.vocabGenerator.generateAndSave}
        </button>
        {running && (
          <button type="button" className="btn" disabled={stopping} onClick={stop}>
            {stopping ? t.vocabGenerator.stopping : t.vocabGenerator.stop}
          </button>
        )}
      </div>

      {status !== null && (
        <div className="muted" role="status">
          {status}
        </div>
      )}
      {error !== null && (
        <div className="error-banner" role="alert">
          {error.text(t)}
        </div>
      )}

      {cards.length > 0 && (
        <ul>
          {cards.map((card) => (
            <li key={card.front}>
              <strong lang="en">{card.front}</strong> - <span lang="pl">{card.back}</span>
              <div className="muted" lang="en">
                {card.example}
              </div>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
