import { useT } from "../i18n/language";

/** Words shown on one page of the "Words" tab and of the import review list. */
export const PAGE_SIZE = 25;

/**
 * Number of pages needed for total items, at least 1 (also for no items).
 * total is a whole number >= 0 and pageSize a whole number >= 1.
 */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export interface PagerProps {
  /** Shown page, from 1 to pageCount. */
  page: number;
  pageCount: number;
  /** Called with the new page number, from 1 to pageCount. */
  onChange: (page: number) => void;
  /** Disables both buttons. */
  disabled?: boolean;
}

/**
 * The bar "Previous" / "Page 2 of 5" / "Next" in the interface language. Previous is disabled
 * on the first page and Next on the last one. Renders nothing when there is only one page.
 */
export function Pager({ page, pageCount: pages, onChange, disabled = false }: PagerProps) {
  const t = useT();
  if (pages <= 1) return null;
  return (
    <nav className="pager" aria-label={t.pager.label}>
      <button
        type="button"
        className="btn"
        disabled={disabled || page <= 1}
        onClick={() => onChange(page - 1)}
      >
        {t.pager.previous}
      </button>
      <span>{t.pager.page(page, pages)}</span>
      <button
        type="button"
        className="btn"
        disabled={disabled || page >= pages}
        onClick={() => onChange(page + 1)}
      >
        {t.pager.next}
      </button>
    </nav>
  );
}
