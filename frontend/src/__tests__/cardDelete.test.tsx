import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiClientError, createApiClient, type FetchLike } from "../api";
import { CardsTab } from "../tabs/CardsTab";
import { DeleteCardButton } from "../tabs/DeleteCardButton";
import type { ApiClient, Card } from "../types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeCard(id: number, front: string): Card {
  return {
    id,
    front,
    back: `back of ${front}`,
    example: "",
    source: "manual",
    repetitions: 0,
    interval_days: 0,
    ease_factor: 2.5,
    next_review_utc_sec: 0,
  };
}

const apple = makeCard(7, "apple");
const pear = makeCard(8, "pear");

/** A promise settled by the test, to look at the state during a request. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const queryButton = (name: string) => screen.queryByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));

/** Clicks "Delete card" and then confirms. */
function confirmDelete() {
  click("Delete card");
  click("Yes, delete");
}

// Skipped until the implementation is added in the next commit.
describe.skip("DeleteCardButton", () => {
  function renderButton(disabled?: boolean) {
    const deleteCard = vi.fn<ApiClient["deleteCard"]>(async () => undefined);
    const onDeleted = vi.fn<(cardId: number) => void>();
    const view = render(
      <DeleteCardButton
        api={{ deleteCard }}
        cardId={7}
        disabled={disabled}
        onDeleted={onDeleted}
      />
    );
    return { deleteCard, onDeleted, view };
  }

  it("asks before deleting, without window.confirm", () => {
    const confirm = vi.spyOn(window, "confirm");
    const { deleteCard } = renderButton();
    expect(screen.queryByText("Delete this card?")).toBeNull();

    click("Delete card");

    expect(screen.getByText("Delete this card?")).toBeTruthy();
    expect(button("Yes, delete")).toBeTruthy();
    expect(button("Cancel")).toBeTruthy();
    expect(deleteCard).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does nothing after Cancel", () => {
    const { deleteCard, onDeleted } = renderButton();
    click("Delete card");

    click("Cancel");

    expect(screen.queryByText("Delete this card?")).toBeNull();
    expect(button("Delete card")).toBeTruthy();
    expect(deleteCard).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("deletes the card after the confirmation", async () => {
    const { deleteCard, onDeleted } = renderButton();

    confirmDelete();

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(7));
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(deleteCard.mock.calls).toEqual([[7]]);
  });

  it("cannot be opened while disabled", () => {
    renderButton(true);

    expect(button("Delete card").disabled).toBe(true);
  });

  it("treats 404 as already deleted", async () => {
    const { deleteCard, onDeleted } = renderButton();
    deleteCard.mockRejectedValue(new ApiClientError(404, "card not found"));

    confirmDelete();

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(7));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows an error and lets the user try again", async () => {
    const { deleteCard, onDeleted } = renderButton();
    deleteCard.mockRejectedValueOnce(new ApiClientError(500, "internal server error"));

    confirmDelete();

    expect((await screen.findByRole("alert")).textContent).toContain("internal server error");
    expect(onDeleted).not.toHaveBeenCalled();

    // The retry may start from the question or from the first button.
    if (!queryButton("Yes, delete")) click("Delete card");
    click("Yes, delete");

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(7));
    expect(deleteCard).toHaveBeenCalledTimes(2);
  });

  it("does not send the request twice", async () => {
    const { deleteCard, onDeleted } = renderButton();
    const pending = deferred<void>();
    deleteCard.mockReturnValue(pending.promise);
    click("Delete card");
    const yes = button("Yes, delete");

    // Two clicks before React renders again, then one more after it.
    act(() => {
      yes.click();
      yes.click();
    });
    fireEvent.click(yes);

    expect(deleteCard).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve());
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("reports no error when unmounted during the request", async () => {
    const consoleError = vi.spyOn(console, "error");
    const { deleteCard, onDeleted, view } = renderButton();
    const pending = deferred<void>();
    deleteCard.mockReturnValue(pending.promise);
    confirmDelete();

    view.unmount();
    await act(async () => pending.reject(new ApiClientError(500, "internal server error")));

    expect(onDeleted).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });
});

// Skipped until the implementation is added in the next commit.
describe.skip("CardsTab card deletion", () => {
  function createMockApi(cards: Card[]) {
    const listCards = vi.fn<ApiClient["listCards"]>(async () => cards);
    const deleteCard = vi.fn<ApiClient["deleteCard"]>(async () => undefined);
    const reviewCard = vi.fn<ApiClient["reviewCard"]>(async () => apple);
    const partial: Partial<ApiClient> = { listCards, deleteCard, reviewCard };
    return { listCards, deleteCard, reviewCard, api: partial as ApiClient };
  }

  it("offers deletion before and after the answer is shown", async () => {
    const { api } = createMockApi([apple]);
    render(<CardsTab api={api} />);
    await screen.findByText("apple");
    expect(button("Delete card")).toBeTruthy();

    click("Show answer");

    expect(button("Delete card")).toBeTruthy();
  });

  it("removes the deleted card and shows the next one", async () => {
    const { api, deleteCard, listCards } = createMockApi([apple, pear]);
    render(<CardsTab api={api} />);
    await screen.findByText("apple");
    click("Show answer");

    confirmDelete();

    expect(await screen.findByText("pear")).toBeTruthy();
    expect(screen.queryByText("apple")).toBeNull();
    expect(screen.queryByText("back of pear")).toBeNull();
    expect(screen.queryByText("Delete this card?")).toBeNull();
    expect(screen.getByText("Cards in queue: 1")).toBeTruthy();
    expect(deleteCard.mock.calls).toEqual([[7]]);
    expect(listCards).toHaveBeenCalledTimes(1);
  });

  it("does not move an open question to the next card", async () => {
    const { api, deleteCard } = createMockApi([apple, pear]);
    render(<CardsTab api={api} />);
    await screen.findByText("apple");
    click("Show answer");
    click("Delete card");

    click("4 - Good");

    expect(await screen.findByText("pear")).toBeTruthy();
    expect(screen.queryByText("Delete this card?")).toBeNull();
    expect(deleteCard).not.toHaveBeenCalled();
  });

  it("loads the due queue again after the last card", async () => {
    const { api, listCards } = createMockApi([]);
    listCards.mockResolvedValueOnce([apple]).mockResolvedValueOnce([pear]);
    render(<CardsTab api={api} />);
    await screen.findByText("apple");

    confirmDelete();

    expect(await screen.findByText("pear")).toBeTruthy();
    expect(listCards).toHaveBeenCalledTimes(2);
    expect(listCards.mock.calls[1]![0]).toMatchObject({ dueOnly: true });
  });

  it("does not reload after the last card in All cards mode", async () => {
    const { api, listCards } = createMockApi([apple]);
    render(<CardsTab api={api} />);
    await screen.findByText("apple");
    click("All cards");
    await screen.findByText("apple");

    confirmDelete();

    expect(await screen.findByText("No cards to review.")).toBeTruthy();
    expect(listCards).toHaveBeenCalledTimes(2);
  });
});

// Skipped until the implementation is added in the next commit.
describe.skip("ApiClient.deleteCard", () => {
  function fetchReturning(body: unknown, status = 200) {
    return vi.fn<FetchLike>(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        })
    );
  }

  it("sends the id to POST /api/cards/delete", async () => {
    const fetchMock = fetchReturning({ deleted: true });

    await expect(createApiClient(fetchMock).deleteCard(7)).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/cards/delete");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ cardId: 7 });
  });

  it("rejects with status 404 for a missing card", async () => {
    const fetchMock = fetchReturning({ error: "card not found" }, 404);

    await expect(createApiClient(fetchMock).deleteCard(7)).rejects.toMatchObject({
      status: 404,
      message: "card not found",
    });
  });
});
