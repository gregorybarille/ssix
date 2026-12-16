import { useEffect } from "react";
import { appFontStack } from "@/lib/bundledFont";
import { OPEN_COLORS, type AppSettings } from "@/types";

export function useApplySettings(settings: AppSettings) {
  useEffect(() => {
    const root = document.documentElement;

    // Theme: toggle .dark / .light on <html>
    if (settings.theme === "light") {
      root.classList.remove("dark");
      root.classList.add("light");
    } else {
      root.classList.remove("light");
      root.classList.add("dark");
    }

    // Accent: the chosen color, as the theme on screen draws it (`--oc-*` in
    // globals.css). Its fill always takes a white label, as the red buttons do.
    if ((OPEN_COLORS as readonly string[]).includes(settings.color_scheme)) {
      root.style.setProperty("--primary", `var(--oc-${settings.color_scheme}-fill)`);
      root.style.setProperty("--primary-text", `var(--oc-${settings.color_scheme})`);
      root.style.setProperty("--primary-foreground", "0 0% 100%");
      root.style.setProperty("--ring", `var(--oc-${settings.color_scheme})`);
    }

    // Sizes in the app are in rem, so the size goes on the root: at 14px, the
    // default, one rem is the browser's 16px, and everything scales from there.
    root.style.fontSize = `${(settings.font_size / 14) * 16}px`;
    // The rows and tiles alone: `--item-*` in globals.css.
    root.dataset.itemSize = settings.item_size;
    document.body.style.fontFamily = appFontStack(settings.font_family);
    document.body.style.fontSize = `${settings.font_size}px`;
  }, [settings]);
}
