/** Messages kept in state and translated only when shown. */
import type { Dictionary } from "./dictionary";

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
export function describeError(_error: unknown, _t: Dictionary): string {
  throw new Error("Not implemented: describeError");
}

/** Wraps an error as a message that describeError translates when it is shown. */
export function errorMessage(_error: unknown): UiMessage {
  throw new Error("Not implemented: errorMessage");
}
