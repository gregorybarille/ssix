import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { TerminalExtensionContext } from "@/components/terminal/extensions";
import { paneFocus } from "@/components/terminal/paneFocus";
import { registerTerminal, unregisterTerminal } from "@/services/terminalRegistry";

// a | b over a wide c, in one tab; d alone in another tab.
const BOXES: Record<string, [number, number, number, number]> = {
  a: [0, 0, 50, 50],
  b: [50, 0, 100, 50],
  c: [0, 50, 100, 100],
  d: [0, 0, 100, 100],
};
const focus: Record<string, ReturnType<typeof vi.fn>> = {};

function pane(tab: HTMLElement, id: string) {
  const el = tab.appendChild(document.createElement("div"));
  el.dataset.testid = "terminal-pane";
  el.dataset.sessionId = id;
  const [left, top, right, bottom] = BOXES[id];
  el.getBoundingClientRect = () => ({ left, top, right, bottom, width: right - left, height: bottom - top }) as DOMRect;
  focus[id] = vi.fn();
  registerTerminal(id, { focus: focus[id], textarea: null } as unknown as XTerm);
  return el;
}

beforeEach(() => {
  const one = document.body.appendChild(document.createElement("div"));
  one.setAttribute("role", "tabpanel");
  ["a", "b", "c"].forEach((id) => pane(one, id));
  const two = document.body.appendChild(document.createElement("div"));
  two.setAttribute("role", "tabpanel");
  pane(two, "d");
});

afterEach(() => {
  Object.keys(BOXES).forEach(unregisterTerminal);
  document.body.replaceChildren();
});

const press = (from: string, key: string, init: KeyboardEventInit = { ctrlKey: true, altKey: true }) => {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, ...init });
  const kept = paneFocus.onKey?.({ sessionId: from } as TerminalExtensionContext, event);
  return { kept, event };
};

describe("Mod+Alt+Arrow", () => {
  it.each([
    ["a", "ArrowRight", "b"],
    ["b", "ArrowLeft", "a"],
    ["b", "ArrowDown", "c"],
    ["c", "ArrowUp", "a"],
  ])("from %s, %s goes to %s and keeps the key from the program", (from, key, to) => {
    const { kept, event } = press(from, key);
    expect(focus[to]).toHaveBeenCalledOnce();
    expect(kept).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves the key to the program behind a maximized pane", () => {
    document.querySelector<HTMLElement>('[data-session-id="b"]')!.dataset.covered = "true";
    document.querySelector<HTMLElement>('[data-session-id="c"]')!.dataset.covered = "true";
    expect(press("a", "ArrowRight").kept).toBeUndefined();
    expect(focus.b).not.toHaveBeenCalled();
  });

  it("leaves the key to the program with no pane that way, even in another tab", () => {
    const { kept } = press("a", "ArrowLeft");
    expect(kept).toBeUndefined();
    expect(press("d", "ArrowRight").kept).toBeUndefined();
    Object.values(focus).forEach((f) => expect(f).not.toHaveBeenCalled());
  });

  it("is only that combination", () => {
    expect(press("a", "ArrowRight", { ctrlKey: true }).kept).toBeUndefined();
    expect(press("a", "ArrowRight", { altKey: true }).kept).toBeUndefined();
    expect(focus.b).not.toHaveBeenCalled();
  });

  it("gives a login prompt the keyboard, not the inert terminal under it", () => {
    const b = document.querySelector('[data-session-id="b"]')!;
    const under = b.appendChild(document.createElement("div"));
    under.setAttribute("inert", "");
    under.appendChild(document.createElement("textarea"));
    const answer = b.appendChild(document.createElement("input"));
    press("a", "ArrowRight");
    expect(document.activeElement).toBe(answer);
  });

  it("gives a pane with no terminal the keyboard on its first control", () => {
    unregisterTerminal("b");
    const retry = document.querySelector('[data-session-id="b"]')!.appendChild(document.createElement("button"));
    press("a", "ArrowRight");
    expect(document.activeElement).toBe(retry);
  });

  it("gives a failed pane the keyboard on its main action, past its ? and Dismiss", () => {
    unregisterTerminal("b");
    const b = document.querySelector('[data-session-id="b"]')!;
    b.appendChild(document.createElement("button")); // the ? of the title
    b.appendChild(document.createElement("button")); // Dismiss
    const retry = b.appendChild(document.createElement("button"));
    retry.setAttribute("data-main-action", "");
    press("a", "ArrowRight");
    expect(document.activeElement).toBe(retry);
  });

  it("passes over the close button of that pane's header", () => {
    unregisterTerminal("b");
    const b = document.querySelector('[data-session-id="b"]')!;
    const header = b.appendChild(document.createElement("div"));
    header.dataset.testid = "terminal-pane-header";
    header.appendChild(document.createElement("button"));
    const retry = b.appendChild(document.createElement("button"));
    press("a", "ArrowRight");
    expect(document.activeElement).toBe(retry);
  });
});
