import { useEffect } from "react";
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
    // globals.css), with the label that reads on it in that theme.
    if ((OPEN_COLORS as readonly string[]).includes(settings.color_scheme)) {
      root.style.setProperty("--primary", `var(--oc-${settings.color_scheme})`);
      root.style.setProperty("--primary-foreground", "var(--on-accent)");
      root.style.setProperty("--ring", `var(--oc-${settings.color_scheme})`);
    }

    // Font family and size applied to body
    document.body.style.fontFamily = `${settings.font_family}, monospace`;
    document.body.style.fontSize = `${settings.font_size}px`;
  }, [settings]);
}
