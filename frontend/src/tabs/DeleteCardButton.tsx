import { useRef, useState, type ReactElement } from "react";
import { ApiClientError } from "../api";
import { useT } from "../i18n/language";
import { errorMessage, type UiMessage } from "../i18n/messages";
import type { ApiClient } from "../types";

export interface DeleteCardButtonProps {
  api: Pick<ApiClient, "deleteCard">;
  cardId: number;
  disabled?: boolean;
  /** Called when the card no longer exists on the server. */
  onDeleted: (cardId: number) => void;
}

/**
 * "Delete card" button with an inline confirmation (no window.confirm).
 * - "Delete card" shows "Delete this card?" with "Yes, delete" and "Cancel".
 * - "Yes, delete" calls api.deleteCard(cardId) once, then onDeleted(cardId).
 * - A 404 counts as deleted. Other errors are shown with role="alert" and can be retried.
 * - Unmounting during the request causes no error.
 * The parent should give it key={cardId}, so that its state never moves to another card.
 */
export function DeleteCardButton({
  api,
  cardId,
  disabled,
  onDeleted,
}: DeleteCardButtonProps): ReactElement {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<UiMessage | null>(null);
  // A ref changes immediately, state only at the next render: this stops a fast double click.
  const busy = useRef(false);

  // If the component is unmounted meanwhile, React ignores the state updates below,
  // but onDeleted is still called, so the parent can drop the card.
  async function deleteCard() {
    if (busy.current) return;
    busy.current = true;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteCard(cardId);
    } catch (reason) {
      // 404: the card is already gone, which is what the user wanted.
      if (!(reason instanceof ApiClientError && reason.status === 404)) {
        setError(errorMessage(reason));
        setDeleting(false);
        busy.current = false;
        return;
      }
    }
    onDeleted(cardId);
  }

  return (
    <div className="row delete-card">
      {error !== null && (
        <div className="error-banner" role="alert">
          {error.text(t)}
        </div>
      )}
      {confirming ? (
        <>
          <span>{t.deleteCard.confirm}</span>
          <button
            type="button"
            className="btn btn-danger"
            disabled={disabled || deleting}
            onClick={() => void deleteCard()}
          >
            {t.deleteCard.yes}
          </button>
          {/* Last, where "Delete card" was: a double tap cancels instead of deleting. */}
          <button
            type="button"
            className="btn"
            disabled={deleting}
            onClick={() => {
              setConfirming(false);
              setError(null);
            }}
          >
            {t.common.cancel}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn-quiet"
          disabled={disabled}
          onClick={() => setConfirming(true)}
        >
          {t.deleteCard.delete}
        </button>
      )}
    </div>
  );
}
