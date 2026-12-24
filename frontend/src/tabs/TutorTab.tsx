import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";
import {
  createSpeechController,
  isSpeechRecognitionSupported,
  type SpeechController,
  type SpeechWindowLike,
} from "../speech";
import type { ApiClient, ChatHistoryItem, TutorReply } from "../types";

export interface TutorTabProps {
  api: ApiClient;
  speechWindow?: SpeechWindowLike;
  /** Conversation owned by the parent, so it survives tab switches. Local when omitted. */
  sessionState?: [TutorSession, Dispatch<SetStateAction<TutorSession>>];
}

/** One completed exchange: the learner's sentence and the tutor's answer to it. */
export interface ChatTurn {
  userSentence: string;
  reply: TutorReply;
  saveState: "unsaved" | "saving" | "saved";
}

export interface TutorSession {
  turns: ChatTurn[];
  /** Message waiting for the tutor's reply, or null when nothing is being sent. */
  pending: string | null;
  /** Unsent text of the message field. */
  draft: string;
  /** Last error shown to the learner, or null when there is none. */
  error: string | null;
}

export const EMPTY_TUTOR_SESSION: TutorSession = {
  turns: [],
  pending: null,
  draft: "",
  error: null,
};

/** Limits for the history sent with a request; the screen still shows every turn. */
const MAX_HISTORY_MESSAGES = 20;
const MAX_HISTORY_CHARS = 16000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function toHistory(turns: ChatTurn[]): ChatHistoryItem[] {
  const history: ChatHistoryItem[] = [];
  let chars = 0;
  // Walk from the newest turn and keep whole turns while both limits hold.
  for (let i = turns.length - 1; i >= 0; i--) {
    const { userSentence, reply } = turns[i]!;
    chars += userSentence.length + reply.reply_en.length;
    if (history.length + 2 > MAX_HISTORY_MESSAGES || chars > MAX_HISTORY_CHARS) break;
    history.unshift(
      { role: "user", content: userSentence },
      { role: "assistant", content: reply.reply_en }
    );
  }
  return history;
}

/**
 * Conversation & sentence correction tab backed by POST /api/tutor/chat.
 * - Always provides a text input fallback even when Web Speech API is unavailable.
 * - Shows a microphone dictation button when speech recognition is supported (lang = "en-US").
 * - Renders reply_en, correction_pl, and corrected_sentence strictly as plain text (no HTML).
 * - Allows saving a corrected sentence directly to flashcards via POST /api/cards.
 * - Displays a clear status message when the local model is busy (HTTP 503) or fails (HTTP 502).
 */
export function TutorTab({ api, speechWindow, sessionState }: TutorTabProps) {
  const localState = useState(EMPTY_TUTOR_SESSION);
  const [{ turns, pending, draft, error }, setSession] = sessionState ?? localState;
  const [listening, setListening] = useState(false);
  const speechRef = useRef<SpeechController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Release the microphone when the tab is closed.
  useEffect(() => () => speechRef.current?.abort(), []);

  // Keep the newest message visible.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [turns.length, pending]);

  function setDraft(text: string) {
    setSession((s) => ({ ...s, draft: text }));
  }

  function setError(message: string | null) {
    setSession((s) => ({ ...s, error: message }));
  }

  function toggleDictation() {
    if (speechRef.current) {
      speechRef.current.stop();
      return;
    }
    setError(null);
    const typedText = draft.trim();
    const controller: SpeechController = createSpeechController(
      {
        onTranscript: (text) => setDraft(typedText ? `${typedText} ${text}` : text),
        onError: setError,
        onEnd: () => {
          // A late event from an aborted session must not affect a newer one.
          if (speechRef.current !== controller) return;
          speechRef.current = null;
          setListening(false);
        },
      },
      { lang: "en-US", win: speechWindow }
    );
    speechRef.current = controller;
    setListening(true);
    controller.start();
  }

  function cancelDictation() {
    speechRef.current?.abort();
    speechRef.current = null;
    setListening(false);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || pending !== null) return;

    cancelDictation();
    setSession((s) => ({ ...s, pending: message, draft: "", error: null }));
    try {
      const reply = await api.sendTutorMessage(message, toHistory(turns));
      setSession((s) => ({
        ...s,
        turns: [...s.turns, { userSentence: message, reply, saveState: "unsaved" }],
        pending: null,
      }));
    } catch (reason) {
      setSession((s) => ({
        ...s,
        pending: null,
        error: errorText(reason),
        // Give the message back so it can be retried, unless something new was typed.
        draft: s.draft || message,
      }));
    }
  }

  function setSaveState(index: number, saveState: ChatTurn["saveState"]) {
    setSession((s) => ({
      ...s,
      turns: s.turns.map((turn, i) => (i === index ? { ...turn, saveState } : turn)),
    }));
  }

  async function saveFlashcard(index: number, { userSentence, reply }: ChatTurn) {
    setError(null);
    setSaveState(index, "saving");
    try {
      await api.createCard({
        front: reply.corrected_sentence,
        back: reply.correction_pl.trim() || reply.reply_en,
        example: userSentence,
        source: "tutor",
      });
      setSaveState(index, "saved");
    } catch (reason) {
      setError(errorText(reason));
      setSaveState(index, "unsaved");
    }
  }

  return (
    <section className="panel stack">
      {turns.length === 0 && pending === null && (
        <p className="muted">Write a sentence in English to start the conversation.</p>
      )}

      <div className="message-list" role="log" aria-label="Conversation" ref={listRef}>
        {turns.map((turn, index) => (
          // Turns are only ever appended, so the index is a stable key.
          <div className="stack" key={index}>
            <div className="message message-user">{turn.userSentence}</div>
            <div className="message message-assistant">
              <div>{turn.reply.reply_en}</div>
              {!turn.reply.parsed_structured && (
                <div className="muted">No correction available for this reply.</div>
              )}
              {turn.reply.correction_pl.trim() && (
                <div className="correction-box">{turn.reply.correction_pl}</div>
              )}
              {turn.reply.corrected_sentence.trim() && (
                <div className="correction-box stack">
                  <div>
                    <strong>Corrected:</strong> {turn.reply.corrected_sentence}
                  </div>
                  <div className="row">
                    {turn.saveState === "saved" ? (
                      <span className="status-ok" role="status">
                        Saved to flashcards
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        disabled={turn.saveState === "saving"}
                        onClick={() => void saveFlashcard(index, turn)}
                      >
                        Save as flashcard
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}
        {pending !== null && (
          <>
            <div className="message message-user">{pending}</div>
            <div className="muted">Waiting for the tutor...</div>
          </>
        )}
      </div>

      {error !== null && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <form className="stack" onSubmit={(event) => void handleSubmit(event)}>
        <input
          type="text"
          className="input"
          aria-label="Your message"
          placeholder="Type a sentence in English"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={1000}
          value={draft}
          onChange={(event) => {
            // Otherwise a late transcript would overwrite what the learner just typed.
            cancelDictation();
            setDraft(event.target.value);
          }}
        />
        <div className="row">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={pending !== null || draft.trim().length === 0}
          >
            Send
          </button>
          {isSpeechRecognitionSupported(speechWindow) && (
            <button
              type="button"
              className="btn"
              disabled={pending !== null}
              onClick={toggleDictation}
            >
              {listening ? "Stop dictation" : "Dictate"}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
