/** The interface language: the context, the stored choice and access to the texts. */
import { createContext } from "react";
import { en, pl, type Dictionary } from "./dictionary";

export type Language = "en" | "pl";

/** localStorage key of the chosen language. */
export const LANGUAGE_STORAGE_KEY = "engstud.language";

/** English by default, so a tab rendered without App is in English. */
export const LanguageContext = createContext<Language>("en");

export const dictionaries: Record<Language, Dictionary> = { en, pl };

/** The dictionary of the language from LanguageContext. */
export function useT(): Dictionary {
  throw new Error("Not implemented: useT");
}

/**
 * The language remembered in the browser and a setter that also stores it.
 * - A missing or unknown stored value means "en".
 * - Works when localStorage is missing or throws; the choice then lasts until a reload.
 */
export function useStoredLanguage(): [Language, (language: Language) => void] {
  throw new Error("Not implemented: useStoredLanguage");
}
