/**
 * Minimal browser SpeechRecognition interface covering both standard
 * SpeechRecognition and WebKit's webkitSpeechRecognition (iOS Safari / Chrome).
 */
export interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionResultEventLike {
  results: ArrayLike<{
    isFinal?: boolean;
    0?: { transcript?: string };
  }>;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

export interface SpeechWindowLike {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

export interface SpeechSessionCallbacks {
  onTranscript: (text: string, isFinal: boolean) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}

export interface SpeechController {
  start(): void;
  stop(): void;
  abort(): void;
}

/**
 * Returns the browser's SpeechRecognition constructor (preferring standard
 * SpeechRecognition over webkitSpeechRecognition), or null if unavailable.
 */
export function getSpeechRecognitionConstructor(
  win: SpeechWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as SpeechWindowLike)
    : undefined
): SpeechRecognitionConstructor | null {
  return win?.SpeechRecognition ?? win?.webkitSpeechRecognition ?? null;
}

/**
 * Returns true if the current browser exposes SpeechRecognition or webkitSpeechRecognition.
 */
export function isSpeechRecognitionSupported(win?: SpeechWindowLike): boolean {
  return getSpeechRecognitionConstructor(win) !== null;
}

/**
 * Creates a single-utterance dictation controller configured for English (default "en-US").
 * - Throws Error if Web Speech API is not supported on the given window object.
 * - Sets lang = options.lang ?? "en-US", continuous = false, interimResults = true, maxAlternatives = 1.
 * - Extracts the combined transcript on result events and forwards clean error messages.
 * - Safe to call stop() or abort() repeatedly without throwing.
 */
export function createSpeechController(
  callbacks: SpeechSessionCallbacks,
  options?: { lang?: string; win?: SpeechWindowLike }
): SpeechController {
  const Recognition = getSpeechRecognitionConstructor(options?.win);
  if (!Recognition) {
    throw new Error("Speech recognition is not supported in this browser");
  }

  // "stopping" still delivers the final transcript, "aborting" discards everything.
  let state: "idle" | "listening" | "stopping" | "aborting" = "idle";

  const recognition = new Recognition();
  recognition.lang = options?.lang ?? "en-US";
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event) => {
    if (state === "aborting") return;
    const results = Array.from(event.results);
    const text = results
      .map((result) => result[0]?.transcript?.trim() ?? "")
      .filter((part) => part.length > 0)
      .join(" ");
    const isFinal = results.length > 0 && results.every((result) => result.isFinal === true);
    callbacks.onTranscript(text, isFinal);
  };

  recognition.onerror = (event) => {
    // Browsers report our own abort() call as an "aborted" error.
    if (state === "aborting") return;
    const details = event.message ? ` (${event.message})` : "";
    callbacks.onError(`Speech recognition failed: ${event.error}${details}`);
  };

  recognition.onend = () => {
    state = "idle";
    callbacks.onEnd();
  };

  return {
    start() {
      if (state !== "idle") return;
      state = "listening";
      try {
        recognition.start();
      } catch {
        state = "idle";
        callbacks.onError("Speech recognition could not be started");
        callbacks.onEnd();
      }
    },
    stop() {
      if (state !== "listening") return;
      state = "stopping";
      try {
        recognition.stop();
      } catch {
        // InvalidStateError: the browser has already ended the session.
      }
    },
    abort() {
      if (state === "idle" || state === "aborting") return;
      state = "aborting";
      try {
        recognition.abort();
      } catch {
        // InvalidStateError: the browser has already ended the session.
      }
    },
  };
}
