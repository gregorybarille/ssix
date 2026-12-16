import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useApplySettings } from "@/hooks/useApplySettings";
import type { AppSettings } from "@/types";

describe("useApplySettings", () => {
  it("gives accent buttons a white label in both themes, as the red ones have", () => {
    const style = document.documentElement.style;
    for (const theme of ["dark", "light"]) {
      renderHook(() => useApplySettings({ theme, color_scheme: "blue", font_family: "Hack", font_size: 14 } as AppSettings));
      expect(style.getPropertyValue("--primary")).toBe("var(--oc-blue-fill)");
      expect(style.getPropertyValue("--primary-foreground")).toBe("0 0% 100%");
      expect(style.getPropertyValue("--primary-text")).toBe("var(--oc-blue)");
    }
  });

  it("says the size of the lists' items on the root, where their styles read it", () => {
    for (const item_size of ["compact", "large", "normal"]) {
      renderHook(() => useApplySettings({ theme: "dark", color_scheme: "blue", font_family: "Hack", font_size: 14, item_size } as AppSettings));
      expect(document.documentElement.dataset.itemSize).toBe(item_size);
    }
  });

  it("scales the whole app with the font size, as it is laid out in rem", () => {
    const rootSizeAt = (font_size: number) => {
      renderHook(() => useApplySettings({ theme: "dark", color_scheme: "blue", font_family: "Hack", font_size } as AppSettings));
      return parseFloat(document.documentElement.style.fontSize);
    };
    expect(rootSizeAt(14)).toBe(16);
    expect(rootSizeAt(20)).toBeCloseTo(22.86, 2);
    expect(rootSizeAt(10)).toBeCloseTo(11.43, 2);
  });
});
