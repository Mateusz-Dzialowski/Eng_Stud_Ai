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
    fileTooLarge: "The PDF file is too large",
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
    likelyName: "(likely a name)",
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

/** Placeholder: the Polish texts come with the implementation. */
export const pl: Dictionary = en;

/**
 * Chooses the Polish plural form for a whole number, using Intl.PluralRules("pl"):
 * `one` for 1, `few` for numbers ending in 2-4 except 12-14, `many` for the rest (also 0).
 */
export function polishPlural(_count: number, _one: string, _few: string, _many: string): string {
  throw new Error("Not implemented: polishPlural");
}
