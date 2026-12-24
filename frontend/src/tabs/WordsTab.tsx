import { useEffect, useState } from "react";
import { useT } from "../i18n/language";
import { errorMessage, type UiMessage } from "../i18n/messages";
import type { ApiClient, WordsPage } from "../types";
import { PAGE_SIZE, pageCount, Pager } from "./Pager";

export interface WordsTabProps {
  api: ApiClient;
}

/**
 * All saved flashcards as a table with the columns word, meaning and example, PAGE_SIZE rows
 * per page (api.listWords), starting at page 1.
 * - Above the table: the number of all cards ("Words: 120").
 * - No cards: a message instead of the table.
 * - A failed request shows the error in an element with role "alert".
 * - The Pager stays usable while a page is loading; a late answer (or error) of an older
 *   request is ignored.
 * - A page that turns out to be empty while total > 0 (cards were deleted) is replaced by the
 *   last existing page.
 * - The English word and example are marked with lang="en". Card texts are plain text.
 */
export function WordsTab({ api }: WordsTabProps) {
  const t = useT();
  // A new object on every page click, so that a failed page can be asked for again.
  const [query, setQuery] = useState({ page: 1 });
  // The last loaded page; it stays on the screen while another one is loading.
  const [shown, setShown] = useState<(WordsPage & { page: number }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<UiMessage | null>(null);

  useEffect(() => {
    // Set by the cleanup so that a slow, outdated response is ignored.
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .listWords({ offset: (query.page - 1) * PAGE_SIZE, limit: PAGE_SIZE })
      .then((result) => {
        if (cancelled) return;
        const last = pageCount(result.total, PAGE_SIZE);
        if (result.cards.length === 0 && last < query.page) {
          setQuery({ page: last });
          return;
        }
        setShown({ ...result, page: query.page });
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, query]);

  // After a failed load the page bar goes back to the page of the table that is still shown.
  const page = error !== null && shown !== null ? shown.page : query.page;

  return (
    <section className="panel stack">
      {error !== null && (
        <div className="error-banner" role="alert">
          {error.text(t)}
        </div>
      )}

      {shown === null ? (
        loading && <p className="muted">{t.words.loading}</p>
      ) : shown.total === 0 ? (
        <p className="muted">{t.words.empty}</p>
      ) : (
        <>
          <div className="row">
            <strong>{t.words.total(shown.total)}</strong>
            {loading && <span className="muted">{t.words.loading}</span>}
          </div>
          <table className="words-table">
            <thead>
              <tr>
                <th scope="col">{t.words.word}</th>
                <th scope="col">{t.words.meaning}</th>
                <th scope="col">{t.words.example}</th>
              </tr>
            </thead>
            <tbody>
              {shown.cards.map((card) => (
                <tr key={card.id}>
                  <td lang="en">{card.front}</td>
                  <td>{card.back}</td>
                  <td lang="en">{card.example}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager
            page={page}
            pageCount={pageCount(shown.total, PAGE_SIZE)}
            onChange={(next) => setQuery({ page: next })}
          />
        </>
      )}
    </section>
  );
}
