import { act, fireEvent, screen, within } from "@testing-library/react";

/** Open a saved item's row menu from its ⋯ and pick the item with `testId`; it runs a microtask later. */
export async function chooseFromItemMenu(more: HTMLElement, testId: string): Promise<void> {
  fireEvent.click(more);
  // The menu just opened is the last one mounted.
  const menus = await screen.findAllByRole("menu");
  fireEvent.click(within(menus[menus.length - 1]).getByTestId(testId));
  await act(() => Promise.resolve());
}
