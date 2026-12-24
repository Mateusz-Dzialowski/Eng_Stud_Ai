import type { ReactElement } from "react";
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
export function DeleteCardButton(_props: DeleteCardButtonProps): ReactElement {
  throw new Error("Not implemented: DeleteCardButton");
}
