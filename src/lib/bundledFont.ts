/**
 * The font SSIX ships (`@font-face` in `globals.css`): the default, and behind
 * every other font, so a font that is not installed falls back to a readable one
 * and a prompt's icons (oh my zsh, Powerlevel10k) always have a glyph.
 */
export const BUNDLED_FONT = "MesloLGS Nerd Font Mono";

/** The choice of the app's font that is the system's own, not a family's name. */
export const SYSTEM_FONT = "System";

/** The app's font list. A terminal never takes the system's font: its letters differ in width. */
export function appFontStack(family: string | null | undefined): string {
  return family === SYSTEM_FONT ? `system-ui, sans-serif, '${BUNDLED_FONT}'` : fontStack(family);
}

/** A CSS font list: `family` when it names one, then the bundled font. */
export function fontStack(family: string | null | undefined): string {
  const safe = family?.replace(/['"\\]/g, "").trim();
  return `${safe && safe !== BUNDLED_FONT && safe !== SYSTEM_FONT ? `'${safe}', ` : ""}'${BUNDLED_FONT}', monospace`;
}

let loaded = false;

/** Whether a terminal opened now measures and draws with the bundled font. */
export const isBundledFontLoaded = () => loaded;

/**
 * Loads it ahead of its first use: xterm draws on a canvas and keeps what it
 * drew, so a glyph drawn before its font came would stay a box. A font that
 * cannot load leaves the system's.
 */
export const bundledFontReady: Promise<void> = (async () => {
  // Not in every test page.
  if (typeof document !== "undefined" && document.fonts) {
    await Promise.allSettled(
      ["400", "700"].map((weight) => document.fonts.load(`${weight} 14px '${BUNDLED_FONT}'`)),
    );
  }
  loaded = true;
})();
