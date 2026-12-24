import { useCallback, useEffect, useRef, useState } from "react";
import { defaultApiClient } from "./api";
import type { Dictionary } from "./i18n/dictionary";
import { dictionaries, LanguageContext, useStoredLanguage, type Language } from "./i18n/language";
import { CardsTab } from "./tabs/CardsTab";
import { EMPTY_GRAMMAR_SESSION, GrammarTab } from "./tabs/GrammarTab";
import { EMPTY_IMPORT_SESSION, ImportTab } from "./tabs/ImportTab";
import { EMPTY_READING_DRAFT, ReadingTab } from "./tabs/ReadingTab";
import { EMPTY_TUTOR_SESSION, TutorTab } from "./tabs/TutorTab";
import { WordsTab } from "./tabs/WordsTab";
import type { ApiClient, HealthStatus, TabId } from "./types";

export interface AppProps {
  api?: ApiClient;
  initialTab?: TabId;
}

const TABS: TabId[] = ["tutor", "cards", "words", "grammar", "reading", "import"];

const LANGUAGES: { id: Language; label: string }[] = [
  { id: "en", label: "EN" },
  { id: "pl", label: "PL" },
];

function describeHealth(health: HealthStatus | "loading" | "error", t: Dictionary) {
  if (health === "loading") {
    return { className: "muted", text: t.app.healthChecking };
  }
  if (health === "error" || !health.ok) {
    return { className: "status-err", text: t.app.healthError };
  }
  return health.llm_available
    ? { className: "status-ok", text: t.app.healthReady }
    : { className: "status-warn", text: t.app.healthLlmOffline };
}

/**
 * Top-level EngStud application shell.
 * - Fetches GET /api/health on mount and displays server + Gemma 4 availability.
 * - Checks again when the page becomes visible or the learner clicks Refresh.
 * - Provides 6 accessible tabs: Tutor, Cards, Words, Grammar, Reading, Import.
 * - Switches the interface between English and Polish (EN/PL), remembers the choice and
 *   provides it to all tabs through LanguageContext.
 * - Allows quick navigation and shares the ApiClient across all tabs.
 */
export function App(props: AppProps = {}) {
  const api = props.api ?? defaultApiClient;
  const [activeTab, setActiveTab] = useState<TabId>(props.initialTab ?? "tutor");
  const [health, setHealth] = useState<HealthStatus | "loading" | "error">("loading");
  const [checking, setChecking] = useState(true);
  const [language, setLanguage] = useStoredLanguage();
  // Not useT(): App is the provider of the context, so it cannot read it.
  const t = dictionaries[language];
  // Number of the newest health check; responses to older ones are ignored.
  const latestCheck = useRef(0);
  // Held here because inactive tabs are unmounted.
  const tutorState = useState(EMPTY_TUTOR_SESSION);
  const grammarState = useState(EMPTY_GRAMMAR_SESSION);
  const readingDraftState = useState(EMPTY_READING_DRAFT);
  const importState = useState(EMPTY_IMPORT_SESSION);

  const checkHealth = useCallback(async () => {
    const check = ++latestCheck.current;
    setChecking(true);
    const result = await api.getHealth().catch(() => "error" as const);
    if (check !== latestCheck.current) return;
    setHealth(result);
    setChecking(false);
  }, [api]);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") void checkHealth();
    }
    void checkHealth();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      // Makes the response to a check still in flight outdated.
      latestCheck.current++;
    };
  }, [checkHealth]);

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = t.app.pageTitle;
  }, [language, t]);

  const badge = describeHealth(health, t);
  const ready = typeof health === "object" && health.ok && health.llm_available;

  return (
    <LanguageContext.Provider value={language}>
      <div className="app-shell">
        <header className="app-header">
          <div className="row">
            <h1 className="app-title">{t.app.title}</h1>
            <div className="lang-switch" role="group" aria-label={t.app.language}>
              {LANGUAGES.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  className="btn lang-btn"
                  aria-pressed={language === id}
                  onClick={() => setLanguage(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="row">
            <span className={`status-badge ${badge.className}`} role="status">
              {badge.text}
            </span>
            {!ready && (
              <button
                type="button"
                className="btn"
                disabled={checking}
                onClick={() => void checkHealth()}
              >
                {t.app.refresh}
              </button>
            )}
          </div>
        </header>

        <div className="tab-nav" role="tablist" aria-label={t.app.tabsLabel}>
          {TABS.map((id) => (
            <button
              key={id}
              id={`tab-${id}`}
              type="button"
              role="tab"
              className="tab-btn"
              aria-selected={activeTab === id}
              aria-controls="active-panel"
              onClick={() => setActiveTab(id)}
            >
              {t.app.tabs[id]}
            </button>
          ))}
        </div>

        <main id="active-panel" role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
          {activeTab === "tutor" && <TutorTab api={api} sessionState={tutorState} />}
          {activeTab === "cards" && <CardsTab api={api} />}
          {activeTab === "words" && <WordsTab api={api} />}
          {activeTab === "grammar" && <GrammarTab api={api} sessionState={grammarState} />}
          {activeTab === "reading" && <ReadingTab api={api} draftState={readingDraftState} />}
          {activeTab === "import" && <ImportTab api={api} sessionState={importState} />}
        </main>
      </div>
    </LanguageContext.Provider>
  );
}
