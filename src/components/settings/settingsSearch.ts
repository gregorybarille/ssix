import { tokenize } from "@/lib/search";

/** One setting, or group of settings, found in the panels. */
export interface SettingMatch {
  tabId: string;
  /** Its label, as shown. */
  label: string;
  /** Where it is: "Appearance › Font". */
  where: string;
  element: HTMLElement;
}

const textOf = (element: Element | null | undefined): string =>
  (element?.textContent ?? "").replace(/\s+/g, " ").trim();

/** The help behind a "?", which its field or group points at. */
const helpOf = (element: Element | null | undefined): string =>
  (element?.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .map((id) => (id ? textOf(document.getElementById(id)) : ""))
    .join(" ");

/**
 * The settings matching every word of `query`, by label, section, tab or help
 * text. Read from the page, where every tab stays mounted: a setting added to a
 * section is found with nothing to register. `panels` are the tabs in order.
 */
export function findSettings(
  panels: { id: string; label: string; element: HTMLElement }[],
  query: string,
): SettingMatch[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  return panels.flatMap(({ id, label: tab, element: panel }) => {
    let section = "";
    return [...panel.querySelectorAll<HTMLElement>("h3, label, [data-testid='settings-shortcut']")].flatMap((element) => {
      const label = textOf(element);
      if (!label) return [];
      const heading = element.tagName === "H3";
      if (heading) section = label;
      const where = heading || section === tab || section === "" ? tab : `${tab} › ${section}`;
      const describes = heading
        ? element.closest("[role='group']")
        : element instanceof HTMLLabelElement
          ? element.control ?? document.getElementById(element.htmlFor)
          : null;
      const haystack = `${label} ${where} ${helpOf(describes)}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token)) ? [{ tabId: id, label, where, element }] : [];
    });
  });
}

/** Bring a setting on screen and give it the keyboard. Its tab has to show already. */
export function revealSetting({ element }: SettingMatch): void {
  element.scrollIntoView?.({ block: "center" });
  const control = element instanceof HTMLLabelElement ? (element.control ?? document.getElementById(element.htmlFor)) : null;
  if (!control) element.tabIndex = -1;
  (control ?? element).focus({ preventScroll: true });
}
