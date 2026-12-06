import { describe, it, expect, afterEach } from "vitest";
import { preventReloadKey } from "@/lib/noReload";

describe("preventReloadKey", () => {
  let remove = () => {};
  afterEach(() => remove());

  const press = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("cancels a plain F5 anywhere, even where a handler stops it", () => {
    remove = preventReloadKey();
    expect(press({ key: "F5" })).toBe(true);
    const stopper = document.createElement("div");
    stopper.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(stopper);
    expect(press({ key: "F5" }, stopper)).toBe(true);
    stopper.remove();
  });

  it("leaves Ctrl or Shift+F5 and other keys alone", () => {
    remove = preventReloadKey();
    expect(press({ key: "F5", ctrlKey: true })).toBe(false);
    expect(press({ key: "F5", shiftKey: true })).toBe(false);
    expect(press({ key: "F6" })).toBe(false);
  });
});
