import { useEffect, useRef, useState, type FormEvent } from "react";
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
  const [level, setLevel] = useState<CefrLevel>("B1");
  const [topic, setTopic] = useState("");
  const [total, setTotal] = useState(10);
  const [running, setRunning] = useState(false);
  // Only for the button: the loop reads stopRequested.
  const [stopping, setStopping] = useState(false);
  const [cards, setCards] = useState<GeneratedCard[]>([]);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      setError("The topic is too long. Use a shorter one.");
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
      if (outcome === "done") {
        setSummary(`Saved ${saved} words.`);
      } else if (outcome === "stopped") {
        setSummary(`Stopped. Saved ${saved} of ${total} words.`);
      } else {
        setSummary(
          `Saved ${saved} of ${total} words. The model found no more new words. ` +
            "Try another topic or level."
        );
      }
    } catch (reason) {
      failed = true;
      setError(reason instanceof Error ? reason.message : String(reason));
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
    ? `Saved ${cards.length} of ${total} words... A batch can take about a minute. ` +
      "Leaving this tab ends the run after the current batch."
    : summary;

  return (
    <form className="stack" onSubmit={(event) => void generate(event)}>
      <h3>Generate words</h3>
      <label htmlFor="generate-level">Level</label>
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
      <label htmlFor="generate-topic">Topic (optional)</label>
      <input
        id="generate-topic"
        className="input"
        value={topic}
        disabled={running}
        onChange={(event) => setTopic(event.target.value)}
      />
      <label htmlFor="generate-count">Number of words</label>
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
          Generate and save
        </button>
        {running && (
          <button type="button" className="btn" disabled={stopping} onClick={stop}>
            {stopping ? "Stopping..." : "Stop"}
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
          {error}
        </div>
      )}

      {cards.length > 0 && (
        <ul>
          {cards.map((card) => (
            <li key={card.front}>
              <strong>{card.front}</strong> - <span>{card.back}</span>
              <div className="muted">{card.example}</div>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
