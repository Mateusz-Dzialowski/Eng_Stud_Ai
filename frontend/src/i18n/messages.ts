/** Messages kept in state and translated only when shown. */
import { ApiClientError } from "../api";
import { PdfImportError, type PdfImportErrorCode } from "../pdfText";
import type { Dictionary } from "./dictionary";

type ErrorKey = Exclude<keyof Dictionary["errors"], "unknown" | "httpError">;

const PDF_KEYS: Record<PdfImportErrorCode, ErrorKey> = {
  password: "pdfPassword",
  invalid: "pdfInvalid",
  "no-text": "pdfNoText",
  "too-large": "pdfTooLarge",
};

/** ApiClientError messages recognized exactly, together with their status. */
const API_MESSAGES: { status: number; message: string; key: ErrorKey }[] = [
  { status: 404, message: "card not found", key: "cardNotFound" },
  { status: 502, message: "the reply was cut off, try a shorter message", key: "replyCutOff" },
  { status: 502, message: "the list of words was cut off, try again", key: "wordsCutOff" },
  { status: 0, message: "Cannot reach the server", key: "offline" },
  { status: 0, message: "The server took too long to respond", key: "timeout" },
  { status: 0, message: "The server returned an invalid response", key: "badResponse" },
];

/** Any other message with one of these statuses. */
const API_STATUSES: Partial<Record<number, ErrorKey>> = {
  500: "serverFailed",
  502: "modelFailed",
  503: "busy",
};

function apiErrorKey({ status, message }: ApiClientError): ErrorKey | undefined {
  const exact = API_MESSAGES.find(
    (entry) => entry.status === status && entry.message === message
  );
  return exact?.key ?? API_STATUSES[status];
}

function speechErrorKey(message: string): ErrorKey | undefined {
  if (message === "Speech recognition is not supported in this browser") {
    return "speechUnsupported";
  }
  if (message === "Speech recognition could not be started") return "speechNotStarted";
  if (message.startsWith("Speech recognition failed: ")) return "speechFailed";
  return undefined;
}

/** Stored instead of a string, so that it follows a language change. */
export interface UiMessage {
  text: (t: Dictionary) => string;
}

/**
 * The text of an error in the language of t. Recognized:
 * - PdfImportError by its code,
 * - ApiClientError 503, 502 and 500 by status, 404 only with the message "card not found",
 * - the two 502 messages about a cut off answer by the exact message, before the general 502,
 * - status 0 (unreachable, timeout, invalid response) by the exact message,
 * - "The server returned an error (HTTP n)" by its beginning,
 * - the errors of speech.ts by their message.
 * Any other Error keeps its message; a value that is not an Error gives t.errors.unknown.
 */
export function describeError(error: unknown, t: Dictionary): string {
  if (!(error instanceof Error)) return t.errors.unknown;
  const { message } = error;

  let key: ErrorKey | undefined;
  if (error instanceof PdfImportError) {
    key = PDF_KEYS[error.code];
  } else if (error instanceof ApiClientError) {
    key = apiErrorKey(error);
    if (!key && message.startsWith("The server returned an error (HTTP ")) {
      return t.errors.httpError(message, error.status);
    }
  } else {
    key = speechErrorKey(message);
  }
  return key ? t.errors[key](message) : message;
}

/** Wraps an error as a message that describeError translates when it is shown. */
export function errorMessage(error: unknown): UiMessage {
  return { text: (t) => describeError(error, t) };
}
