/**
 * Rows of buttons on screen that break the one-line rule (AGENTS.md, Button
 * rows): an element showing two buttons or more side by side, as a flex row,
 * whose buttons sit on two lines, or reach past the box that clips them without
 * the row itself scrolling. Rows that may wrap (text, chips, fields) are listed
 * with their reason in `src/test/buttonRows.test.tsx` and skipped here.
 */
export async function brokenButtonRows(): Promise<string[]> {
  return browser.execute(() => {
    const shown = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    const nameOf = (button: HTMLElement) =>
      button.getAttribute("aria-label") || button.textContent?.trim() || button.dataset.testid || "?";
    const clips = (el: Element) => getComputedStyle(el).overflowX !== "visible";
    const broken: string[] = [];
    for (const row of document.querySelectorAll<HTMLElement>("body *")) {
      const buttons = [...row.children].filter(
        (child): child is HTMLButtonElement => child instanceof HTMLButtonElement && shown(child),
      );
      if (buttons.length < 2) continue;
      const style = getComputedStyle(row);
      if (!style.display.endsWith("flex") || style.flexDirection.startsWith("column") || style.flexWrap === "wrap") {
        continue;
      }
      // Tabs, menus and choices are not rows of actions.
      if (row.closest('[role="tablist"], [role="menu"], [role="radiogroup"], [role="listbox"], nav')) continue;
      const boxes = buttons.map((button) => button.getBoundingClientRect());
      const middle = (box: DOMRect) => box.top + box.height / 2;
      const oneLine = boxes.every((box) => Math.abs(middle(box) - middle(boxes[0])) <= 4);
      // A line that scrolls sideways (the row, or the toolbar it is a group of) is one line by design;
      // past any other clipping box a button is cut off.
      let clip: HTMLElement | null = row;
      while (clip && !clips(clip)) clip = clip.parentElement;
      const edge = clip ? clip.getBoundingClientRect() : { left: 0, right: window.innerWidth };
      const inside =
        ((clip === row || clip === row.parentElement) && !!clip && /auto|scroll/.test(getComputedStyle(clip).overflowX)) ||
        boxes.every((box) => box.left >= edge.left - 1 && box.right <= edge.right + 1);
      if (!oneLine || !inside) {
        const where = row.dataset.testid ?? row.closest("[data-testid]")?.getAttribute("data-testid") ?? row.tagName;
        broken.push(`${where}: ${buttons.map(nameOf).join(" | ")} ${oneLine ? "cut off" : "on two lines"}`);
      }
    }
    return broken;
  });
}
