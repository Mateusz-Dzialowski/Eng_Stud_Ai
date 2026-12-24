import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LanguageContext } from "../i18n/language";
import { PAGE_SIZE, pageCount, Pager } from "../tabs/Pager";

afterEach(() => {
  cleanup();
});

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

// Skipped until the implementation commit.
describe.skip("pageCount", () => {
  it("shows 25 words on a page", () => {
    expect(PAGE_SIZE).toBe(25);
  });

  it.each([
    [0, 1],
    [1, 1],
    [25, 1],
    [26, 2],
    [50, 2],
    [51, 3],
    [120, 5],
  ])("needs for %i words %i pages", (total, pages) => {
    expect(pageCount(total, 25)).toBe(pages);
  });
});

describe.skip("Pager", () => {
  it("shows the page and moves to the neighbouring ones", () => {
    const onChange = vi.fn();
    render(<Pager page={2} pageCount={5} onChange={onChange} />);

    expect(screen.getByText("Page 2 of 5")).toBeTruthy();
    fireEvent.click(button("Next"));
    fireEvent.click(button("Previous"));

    expect(onChange.mock.calls).toEqual([[3], [1]]);
  });

  it("disables Previous on the first page", () => {
    render(<Pager page={1} pageCount={2} onChange={() => {}} />);

    expect(button("Previous").disabled).toBe(true);
    expect(button("Next").disabled).toBe(false);
  });

  it("disables Next on the last page", () => {
    render(<Pager page={2} pageCount={2} onChange={() => {}} />);

    expect(button("Previous").disabled).toBe(false);
    expect(button("Next").disabled).toBe(true);
  });

  it("disables both buttons when disabled", () => {
    render(<Pager page={2} pageCount={3} onChange={() => {}} disabled />);

    expect(button("Previous").disabled).toBe(true);
    expect(button("Next").disabled).toBe(true);
  });

  it("renders nothing for one page", () => {
    const { container } = render(<Pager page={1} pageCount={1} onChange={() => {}} />);

    expect(container.innerHTML).toBe("");
  });

  it("speaks Polish", () => {
    render(
      <LanguageContext.Provider value="pl">
        <Pager page={2} pageCount={5} onChange={() => {}} />
      </LanguageContext.Provider>
    );

    expect(screen.getByText("Strona 2 z 5")).toBeTruthy();
    expect(button("Poprzednia")).toBeTruthy();
    expect(button("Następna")).toBeTruthy();
  });
});
