/**
 * All texts of the user interface. English is the source: the English strings are exactly the
 * ones shown by the app today. A text with parameters is a plain function.
 * Model replies and data from the server are not translated here.
 */

/** Labels of the SM-2 grades; the array index is the quality value (0..5). */
type GradeLabels = [string, string, string, string, string, string];

export const en = {
  common: {
    front: "Front",
    exampleOptional: "Example (optional)",
    cancel: "Cancel",
  },
  app: {
    title: "EngStud",
    pageTitle: "EngStud — Local English Tutor",
    language: "Interface language",
    healthChecking: "Checking server and Gemma 4...",
    healthError: "Server error, Gemma 4 unavailable",
    healthReady: "Server online, Gemma 4 ready",
    healthLlmOffline: "Server online, Gemma 4 offline",
    refresh: "Refresh",
    tabsLabel: "Learning modes",
    tabs: {
      tutor: "Tutor",
      cards: "Cards",
      words: "Words",
      grammar: "Grammar",
      reading: "Reading",
      import: "Import",
    },
  },
  tutor: {
    intro: "Write a sentence in English to start the conversation.",
    conversationLabel: "Conversation",
    noCorrection: "No correction available for this reply.",
    corrected: "Corrected:",
    savedToCards: "Saved to flashcards",
    saveAsCard: "Save as flashcard",
    waiting: "Waiting for the tutor...",
    messageLabel: "Your message",
    messagePlaceholder: "Type a sentence in English",
    send: "Send",
    dictate: "Dictate",
    stopDictation: "Stop dictation",
  },
  cards: {
    dueNow: "Due now",
    allCards: "All cards",
    inQueue: (count: number) => `Cards in queue: ${count}`,
    loading: "Loading cards...",
    noCards: "No cards to review.",
    showAnswer: "Show answer",
    grades: ["Again", "Hard", "Difficult", "OK", "Good", "Easy"] as GradeLabels,
    newCard: "New card",
    back: "Back",
    addCard: "Add card",
    frontBackRequired: "Front and back are required.",
  },
  words: {
    total: (count: number) => `Words: ${count}`,
    loading: "Loading words...",
    empty: "No saved words yet.",
    word: "Word",
    meaning: "Meaning",
    example: "Example",
  },
  pager: {
    /** Accessible name of the bar. */
    label: "Pages",
    previous: "Previous",
    next: "Next",
    page: (page: number, count: number) => `Page ${page} of ${count}`,
  },
  grammar: {
    newQuestion: "New question",
    score: (correct: number, answered: number) => `Score: ${correct} / ${answered}`,
    generating: "Generating a question...",
    correct: "Correct!",
    incorrect: (answer: string) => `Incorrect. The right answer is: ${answer}`,
  },
  reading: {
    clickWordHint: "Click a word to see its meaning and save it as a flashcard.",
    newPassage: "New passage",
    passageTitle: "Title",
    passageLevel: "Level (optional, e.g. A2, B1, B2)",
    passageText: "Passage text",
    addPassage: "Add passage",
    titleBodyRequired: "Title and passage text are required.",
    noMeaning: "The model did not return a meaning.",
  },
  wordPanel: {
    addPreviousWord: "Add previous word",
    addNextWord: "Add next word",
    reset: "Reset",
    lookingUp: "Looking up the meaning...",
    tryAgain: "Try again",
    alreadyKnown: "Already in your flashcards.",
    saved: (word: string) => `Saved "${word}" as a flashcard.`,
    backMeaning: "Back / Meaning",
    backMeaningRequired: "Back / Meaning is required.",
    saveCard: "Save card",
  },
  import: {
    importFrom: "Import from",
    modes: { file: "File", text: "Text", list: "Word list" },
    chooseFile: "Choose file",
    pageCount: (name: string, count: number) =>
      `${name}: ${count} ${count === 1 ? "page" : "pages"}`,
    firstPage: "First page",
    lastPage: "Last page",
    findWords: "Find words",
    englishTextLabel: "English text",
    englishTextPlaceholder: "Paste an English text",
    wordListLabel: "Word list",
    wordListPlaceholder: "One word per line: apple - jabłko",
    reviewWords: "Review words",
    reading: "Reading...",
    uniqueWords: (total: number) => `Unique words: ${total}`,
    alreadyHaveCard: (count: number) => `already have a card: ${count}`,
    checkedFirst: (count: number) => `checked the first ${count}`,
    pageRange: (pageCount: number) => `Choose a page range between 1 and ${pageCount}`,
    pagesLimit: (first: number, last: number, max: number) =>
      `Read pages ${first}-${last} only (${max} pages at a time).`,
    skippedLines: (lines: string) => `Skipped lines: ${lines}`,
    tooLongTranslate: (words: string) => `Too long to translate: ${words}`,
    tooLongSave: (words: string) => `Too long to save: ${words}`,
    saved: (created: number, skipped: number) => `Saved ${created}, skipped ${skipped}`,
    select: (word: string) => `Select ${word}`,
    selectAll: (count: number) => `Select all (${count})`,
    likelyName: "(likely a name)",
    maybeForeign: "(maybe not English)",
    showForeign: (count: number) => `Show words that may not be English (${count})`,
    meaningOf: (word: string) => `Meaning of ${word}`,
    meaning: "Meaning",
    exampleFor: (word: string) => `Example for ${word}`,
    manySelected: (count: number) =>
      `${count} words selected. That is a lot to learn at once.`,
    withoutMeaning: (count: number) =>
      `Selected words without a meaning: ${count}. They will not be saved.`,
    translateNext: (max: number) => `Translate next ${max}`,
    translate: "Translate",
    save: "Save",
    translating: "Translating...",
    saving: "Saving...",
  },
  vocabGenerator: {
    heading: "Generate words",
    level: "Level",
    topicOptional: "Topic (optional)",
    wordCount: "Number of words",
    generateAndSave: "Generate and save",
    stop: "Stop",
    stopping: "Stopping...",
    topicTooLong: "The topic is too long. Use a shorter one.",
    progress: (saved: number, total: number) =>
      `Saved ${saved} of ${total} words... A batch can take about a minute. ` +
      "Leaving this tab ends the run after the current batch.",
    done: (saved: number) => `Saved ${saved} words.`,
    stopped: (saved: number, total: number) => `Stopped. Saved ${saved} of ${total} words.`,
    exhausted: (saved: number, total: number) =>
      `Saved ${saved} of ${total} words. The model found no more new words. ` +
      "Try another topic or level.",
  },
  deleteCard: {
    delete: "Delete card",
    confirm: "Delete this card?",
    yes: "Yes, delete",
  },
  // Each function gets the original English message, which is what English shows.
  errors: {
    busy: (original: string) => original,
    modelFailed: (original: string) => original,
    replyCutOff: (original: string) => original,
    wordsCutOff: (original: string) => original,
    serverFailed: (original: string) => original,
    offline: (original: string) => original,
    timeout: (original: string) => original,
    badResponse: (original: string) => original,
    httpError: (original: string, _status: number) => original,
    cardNotFound: (original: string) => original,
    pdfPassword: (original: string) => original,
    pdfInvalid: (original: string) => original,
    pdfNoText: (original: string) => original,
    pdfTooLarge: (original: string) => original,
    speechUnsupported: (original: string) => original,
    speechNotStarted: (original: string) => original,
    speechFailed: (original: string) => original,
    /** For a thrown value that is not an Error. */
    unknown: "Something went wrong",
  },
};

export type Dictionary = typeof en;

/** Error codes of the Web Speech API. A Map, so that "constructor" finds nothing. */
const polishSpeechErrors = new Map([
  ["not-allowed", "Brak zgody na użycie mikrofonu"],
  ["service-not-allowed", "Brak zgody na użycie mikrofonu"],
  ["no-speech", "Nic nie słychać, spróbuj ponownie"],
  ["audio-capture", "Nie znaleziono mikrofonu"],
  ["network", "Rozpoznawanie mowy nie ma połączenia z siecią"],
]);

export const pl: Dictionary = {
  common: {
    front: "Przód",
    exampleOptional: "Przykład (opcjonalnie)",
    cancel: "Anuluj",
  },
  app: {
    title: "EngStud",
    pageTitle: "EngStud — lokalny korepetytor angielskiego",
    language: "Język interfejsu",
    healthChecking: "Sprawdzam serwer i Gemmę 4...",
    healthError: "Błąd serwera, Gemma 4 niedostępna",
    healthReady: "Serwer działa, Gemma 4 gotowa",
    healthLlmOffline: "Serwer działa, Gemma 4 wyłączona",
    refresh: "Odśwież",
    tabsLabel: "Tryby nauki",
    tabs: {
      tutor: "Rozmowa",
      cards: "Fiszki",
      words: "Słówka",
      grammar: "Gramatyka",
      reading: "Czytanie",
      import: "Import",
    },
  },
  tutor: {
    intro: "Napisz zdanie po angielsku, żeby zacząć rozmowę.",
    conversationLabel: "Rozmowa",
    noCorrection: "Brak poprawki do tej odpowiedzi.",
    corrected: "Poprawnie:",
    savedToCards: "Zapisano w fiszkach",
    saveAsCard: "Zapisz jako fiszkę",
    waiting: "Czekam na odpowiedź...",
    messageLabel: "Twoja wiadomość",
    messagePlaceholder: "Wpisz zdanie po angielsku",
    send: "Wyślij",
    dictate: "Dyktuj",
    stopDictation: "Zakończ dyktowanie",
  },
  cards: {
    dueNow: "Do powtórki",
    allCards: "Wszystkie",
    inQueue: (count) => `Fiszki w kolejce: ${count}`,
    loading: "Wczytuję fiszki...",
    noCards: "Brak fiszek do powtórki.",
    showAnswer: "Pokaż odpowiedź",
    grades: ["Nie wiem", "Źle", "Prawie", "Z trudem", "Dobrze", "Łatwo"],
    newCard: "Nowa fiszka",
    back: "Tył",
    addCard: "Dodaj fiszkę",
    frontBackRequired: "Uzupełnij przód i tył.",
  },
  words: {
    total: (count) => `Słówka: ${count}`,
    loading: "Wczytuję słówka...",
    empty: "Nie masz jeszcze zapisanych słówek.",
    word: "Słówko",
    meaning: "Znaczenie",
    example: "Przykład",
  },
  pager: {
    label: "Strony",
    previous: "Poprzednia",
    next: "Następna",
    page: (page, count) => `Strona ${page} z ${count}`,
  },
  grammar: {
    newQuestion: "Nowe pytanie",
    score: (correct, answered) => `Wynik: ${correct} / ${answered}`,
    generating: "Układam pytanie...",
    correct: "Dobrze!",
    incorrect: (answer) => `Źle. Poprawna odpowiedź: ${answer}`,
  },
  reading: {
    clickWordHint: "Dotknij słówka, aby zobaczyć znaczenie i zapisać fiszkę.",
    newPassage: "Nowa czytanka",
    passageTitle: "Tytuł",
    passageLevel: "Poziom (opcjonalnie, np. A2, B1, B2)",
    passageText: "Treść czytanki",
    addPassage: "Dodaj czytankę",
    titleBodyRequired: "Uzupełnij tytuł i treść czytanki.",
    noMeaning: "Model nie podał znaczenia.",
  },
  wordPanel: {
    addPreviousWord: "+ poprzednie słówko",
    addNextWord: "+ następne słówko",
    reset: "Tylko to słówko",
    lookingUp: "Szukam znaczenia...",
    tryAgain: "Ponów",
    alreadyKnown: "Masz już tę fiszkę.",
    saved: (word) => `Zapisano fiszkę „${word}”.`,
    backMeaning: "Tył / znaczenie",
    backMeaningRequired: "Wpisz znaczenie.",
    saveCard: "Zapisz fiszkę",
  },
  import: {
    importFrom: "Źródło",
    modes: { file: "Plik", text: "Tekst", list: "Lista słówek" },
    chooseFile: "Wybierz plik",
    pageCount: (name, count) =>
      `${name}: ${count} ${polishPlural(count, "strona", "strony", "stron")}`,
    firstPage: "Od strony",
    lastPage: "Do strony",
    findWords: "Znajdź słówka",
    englishTextLabel: "Tekst po angielsku",
    englishTextPlaceholder: "Wklej tekst po angielsku",
    wordListLabel: "Lista słówek",
    wordListPlaceholder: "Jedno słówko w wierszu: apple - jabłko",
    reviewWords: "Sprawdź słówka",
    reading: "Czytam...",
    uniqueWords: (total) => `Różne słówka: ${total}`,
    alreadyHaveCard: (count) => `masz już w fiszkach: ${count}`,
    checkedFirst: (count) =>
      polishPlural(
        count,
        "sprawdzono pierwsze słówko",
        `sprawdzono pierwsze ${count} słówka`,
        `sprawdzono pierwszych ${count} słówek`
      ),
    pageRange: (pageCount) => `Wybierz zakres stron od 1 do ${pageCount}`,
    pagesLimit: (first, last, max) =>
      `Przeczytano tylko strony ${first}-${last} (naraz maks. ${max}).`,
    skippedLines: (lines) => `Pominięte wiersze: ${lines}`,
    tooLongTranslate: (words) => `Za długie do tłumaczenia: ${words}`,
    tooLongSave: (words) => `Za długie, aby zapisać: ${words}`,
    saved: (created, skipped) => `Zapisano: ${created}, pominięto: ${skipped}`,
    select: (word) => `Zaznacz: ${word}`,
    selectAll: (count) => `Zaznacz wszystkie (${count})`,
    likelyName: "(pewnie nazwa własna)",
    maybeForeign: "(może nie po angielsku)",
    showForeign: (count) => `Pokaż słowa, które mogą nie być angielskie (${count})`,
    meaningOf: (word) => `Znaczenie: ${word}`,
    meaning: "Znaczenie",
    exampleFor: (word) => `Przykład: ${word}`,
    manySelected: (count) =>
      `Zaznaczono ${count} ${polishPlural(count, "słówko", "słówka", "słówek")}. ` +
      "To dużo naraz.",
    withoutMeaning: (count) =>
      `Zaznaczone słówka bez znaczenia: ${count}. Nie zostaną zapisane.`,
    translateNext: (max) =>
      polishPlural(
        max,
        "Przetłumacz kolejne słówko",
        `Przetłumacz kolejne ${max}`,
        `Przetłumacz kolejnych ${max}`
      ),
    translate: "Przetłumacz",
    save: "Zapisz",
    translating: "Tłumaczę...",
    saving: "Zapisuję...",
  },
  vocabGenerator: {
    heading: "Generuj słówka",
    level: "Poziom",
    topicOptional: "Temat (opcjonalnie)",
    wordCount: "Liczba słówek",
    generateAndSave: "Generuj i zapisz",
    stop: "Zatrzymaj",
    stopping: "Zatrzymuję...",
    topicTooLong: "Temat jest za długi. Skróć go.",
    progress: (saved, total) =>
      `Zapisano ${saved} z ${ofWords(total)}... Jedna porcja może trwać około minuty. ` +
      "Wyjście z tej zakładki zakończy generowanie po bieżącej porcji.",
    done: (saved) =>
      `Zapisano ${saved} ${polishPlural(saved, "słówko", "słówka", "słówek")}.`,
    stopped: (saved, total) => `Zatrzymano. Zapisano ${saved} z ${ofWords(total)}.`,
    exhausted: (saved, total) =>
      `Zapisano ${saved} z ${ofWords(total)}. Model nie znalazł więcej nowych słówek. ` +
      "Spróbuj innego tematu lub poziomu.",
  },
  deleteCard: {
    delete: "Usuń fiszkę",
    confirm: "Usunąć tę fiszkę?",
    yes: "Tak, usuń",
  },
  errors: {
    busy: () => "Model jest zajęty, spróbuj za chwilę",
    modelFailed: () => "Model nie zdołał odpowiedzieć",
    replyCutOff: () => "Odpowiedź została urwana, napisz krótszą wiadomość",
    wordsCutOff: () => "Lista słówek została urwana, spróbuj ponownie",
    serverFailed: () => "Wewnętrzny błąd serwera",
    offline: () => "Brak połączenia z serwerem",
    timeout: () => "Serwer zbyt długo nie odpowiada",
    badResponse: () => "Serwer przysłał nieprawidłową odpowiedź",
    httpError: (_original, status) => `Błąd serwera (HTTP ${status})`,
    cardNotFound: () => "Nie znaleziono fiszki",
    pdfPassword: () => "Ten PDF jest zabezpieczony hasłem",
    pdfInvalid: () => "Nie można odczytać tego pliku jako PDF",
    pdfNoText: () => "Te strony nie mają tekstu (to mogą być skany)",
    pdfTooLarge: () => "Plik PDF ma więcej niż 50 MB",
    speechUnsupported: () => "Ta przeglądarka nie rozpoznaje mowy",
    speechNotStarted: () => "Nie udało się włączyć dyktowania",
    // speech.ts sends "...: <code>", optionally followed by " (<browser description>)".
    speechFailed: (original) => {
      const details = original.slice(original.indexOf(":") + 2);
      const known = polishSpeechErrors.get(details.split(" ")[0] ?? "");
      return known ?? `Błąd rozpoznawania mowy: ${details}`;
    },
    unknown: "Coś poszło nie tak",
  },
};

/** The genitive after "z": "z 1 słówka", otherwise "z 5 słówek". */
function ofWords(count: number): string {
  return `${count} ${polishPlural(count, "słówka", "słówek", "słówek")}`;
}

const polishPluralRules = new Intl.PluralRules("pl");

/**
 * Chooses the Polish plural form for a whole number, using Intl.PluralRules("pl"):
 * `one` for 1, `few` for numbers ending in 2-4 except 12-14, `many` for the rest (also 0).
 */
export function polishPlural(count: number, one: string, few: string, many: string): string {
  const category = polishPluralRules.select(count);
  if (category === "one") return one;
  return category === "few" ? few : many;
}
