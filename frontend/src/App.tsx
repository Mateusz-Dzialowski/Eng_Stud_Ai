import { useCallback, useEffect, useRef, useState } from "react";
import { defaultApiClient } from "./api";
import { CardsTab } from "./tabs/CardsTab";
import { EMPTY_GRAMMAR_SESSION, GrammarTab } from "./tabs/GrammarTab";
import { EMPTY_IMPORT_SESSION, ImportTab } from "./tabs/ImportTab";
import { EMPTY_READING_DRAFT, ReadingTab } from "./tabs/ReadingTab";
import { EMPTY_TUTOR_SESSION, TutorTab } from "./tabs/TutorTab";
import type { ApiClient, HealthStatus, TabId } from "./types";

export interface AppProps {
  api?: ApiClient;
  initialTab?: TabId;
}

const TABS: { id: TabId; label: string }[] = [
  { id: "tutor", label: "Tutor" },
  { id: "cards", label: "Cards" },
  { id: "grammar", label: "Grammar" },
  { id: "reading", label: "Reading" },
  { id: "import", label: "Import" },
];

function describeHealth(health: HealthStatus | "loading" | "error") {
  if (health === "loading") {
    return { className: "muted", text: "Checking server and Gemma 4..." };
  }
  if (health === "error" || !health.ok) {
    return { className: "status-err", text: "Server error, Gemma 4 unavailable" };
  }
  return health.llm_available
    ? { className: "status-ok", text: "Server online, Gemma 4 ready" }
    : { className: "status-warn", text: "Server online, Gemma 4 offline" };
}

/**
 * Top-level EngStud application shell.
 * - Fetches GET /api/health on mount and displays server + Gemma 4 availability.
 * - Checks again when the page becomes visible or the learner clicks Refresh.
 * - Provides 5 accessible tabs: Tutor, Cards, Grammar, Reading, Import.
 * - Allows quick navigation and shares the ApiClient across all tabs.
 */
export function App(props: AppProps = {}) {
  const api = props.api ?? defaultApiClient;
  const [activeTab, setActiveTab] = useState<TabId>(props.initialTab ?? "tutor");
  const [health, setHealth] = useState<HealthStatus | "loading" | "error">("loading");
  const [checking, setChecking] = useState(true);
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

  const badge = describeHealth(health);
  const ready = typeof health === "object" && health.ok && health.llm_available;

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1 className="app-title">EngStud</h1>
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
              Refresh
            </button>
          )}
        </div>
      </header>

      <div className="tab-nav" role="tablist" aria-label="Learning modes">
        {TABS.map(({ id, label }) => (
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
            {label}
          </button>
        ))}
      </div>

      <main id="active-panel" role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
        {activeTab === "tutor" && <TutorTab api={api} sessionState={tutorState} />}
        {activeTab === "cards" && <CardsTab api={api} />}
        {activeTab === "grammar" && <GrammarTab api={api} sessionState={grammarState} />}
        {activeTab === "reading" && <ReadingTab api={api} draftState={readingDraftState} />}
        {activeTab === "import" && <ImportTab api={api} sessionState={importState} />}
      </main>
    </div>
  );
}
