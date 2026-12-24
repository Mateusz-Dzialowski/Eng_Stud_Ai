/** The interface language: the context, the stored choice and access to the texts. */
import { createContext, useContext, useState } from "react";
import { en, pl, type Dictionary } from "./dictionary";

export type Language = "en" | "pl";

/** localStorage key of the chosen language. */
export const LANGUAGE_STORAGE_KEY = "engstud.language";

/** English by default, so a tab rendered without App is in English. */
export const LanguageContext = createContext<Language>("en");

export const dictionaries: Record<Language, Dictionary> = { en, pl };

/** The dictionary of the language from LanguageContext. */
export function useT(): Dictionary {
  return dictionaries[useContext(LanguageContext)];
}

// Reading the localStorage property itself can throw, so every access is inside try.
function readStoredLanguage(): Language {
  try {
    return localStorage.getItem(LANGUAGE_STORAGE_KEY) === "pl" ? "pl" : "en";
  } catch {
    return "en";
  }
}

/**
 * The language remembered in the browser and a setter that also stores it.
 * - A missing or unknown stored value means "en".
 * - Works when localStorage is missing or throws; the choice then lasts until a reload.
 */
export function useStoredLanguage(): [Language, (language: Language) => void] {
  const [language, setLanguage] = useState(readStoredLanguage);

  function chooseLanguage(next: Language) {
    setLanguage(next);
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
    } catch {
      // Storage is unavailable or full: the choice lasts until a reload.
    }
  }

  return [language, chooseLanguage];
}
