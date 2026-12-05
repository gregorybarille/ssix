import { act, fireEvent, screen, within } from "@testing-library/react";

/** Open a connection row's menu from its "More actions" button. */
export function openRowMenu(name: string, container: HTMLElement = document.body): HTMLElement {
  fireEvent.click(within(container).getByRole("button", { name: `More actions for ${name}` }));
  return screen.getByRole("menu", { name: `Actions for ${name}` });
}

/** Pick `item` in a connection row's menu; the menu runs it a microtask later. */
export async function chooseRowAction(name: string, item: string): Promise<void> {
  const menu = openRowMenu(name);
  fireEvent.click(within(menu).getByRole("menuitem", { name: item }));
  await act(() => Promise.resolve());
}
