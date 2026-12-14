import { act, fireEvent, screen } from "@testing-library/react";

/** Open a saved item's row menu from its ⋯ and pick the item with `testId`; it runs a microtask later. */
export async function chooseFromItemMenu(more: HTMLElement, testId: string): Promise<void> {
  fireEvent.click(more);
  fireEvent.click(await screen.findByTestId(testId));
  await act(() => Promise.resolve());
}
