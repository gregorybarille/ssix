import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { OPEN_COLORS } from "@/types";
import { DONE_TINT } from "@/lib/colors";
import { APP_BACKGROUND } from "@/lib/terminalTheme";
import { LEVEL_CLASSES } from "@/components/views/LogsView";

/**
 * WCAG 2.1 contrast of the theme tokens, read from `src/styles/globals.css`
 * itself: a change to a color there is checked here, with nothing to keep in
 * step by hand.
 */

type Rgb = [number, number, number];

function hslToRgb(h: number, s: number, l: number): Rgb {
  s /= 100;
  l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0,
    g = 0,
    b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blend(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [0, 1, 2].map((i) => fg[i] * alpha + bg[i] * (1 - alpha)) as Rgb;
}

const css = readFileSync(resolve(__dirname, "../styles/globals.css"), "utf8");

/** The custom properties of the block that opens with `selector {`. */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`No ${selector} block in globals.css`);
  const body = css.slice(start, css.indexOf("\n  }", start));
  const props: Record<string, string> = {};
  for (const match of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) props[match[1]] = match[2].trim();
  return props;
}

const THEMES = { dark: block(".dark"), light: block(".light") } as const;
type Theme = keyof typeof THEMES;

/** A token of `theme` as RGB: an HSL triplet, or `var(--other)`. */
function token(theme: Theme, name: string): Rgb {
  const value = THEMES[theme][name];
  if (value === undefined) throw new Error(`--${name} is not set in the ${theme} theme`);
  const ref = /^var\(--([\w-]+)\)$/.exec(value);
  if (ref) return token(theme, ref[1]);
  const parts = value.replace(/%/g, "").split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) throw new Error(`Bad HSL triplet: ${value}`);
  return hslToRgb(parts[0], parts[1], parts[2]);
}

function lightness(theme: Theme, name: string): number {
  return Number(THEMES[theme][name].split(/\s+/)[2].replace("%", ""));
}

function hex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

const WHITE: Rgb = [255, 255, 255];
const BOTH: Theme[] = ["dark", "light"];
/** Where text sits: the page, a row on hover, a menu, a card. */
const SURFACES = ["background", "accent", "popover", "card"];

describe("Theme color contrast", () => {
  describe.each(BOTH)("%s", (theme) => {
    it("secondary text is readable on every surface (>= 4.5:1)", () => {
      for (const text of ["foreground", "muted-foreground", "muted-foreground-soft", "destructive-text", "success-text", "warning-text"]) {
        for (const surface of SURFACES) {
          expect(contrast(token(theme, text), token(theme, surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(contrast(token(theme, "placeholder"), token(theme, "background"))).toBeGreaterThanOrEqual(4.5);
    });

    it("its three steps of secondary text get fainter in order: muted, soft, placeholder", () => {
      const bg = token(theme, "background");
      const muted = contrast(token(theme, "muted-foreground"), bg);
      const soft = contrast(token(theme, "muted-foreground-soft"), bg);
      const placeholder = contrast(token(theme, "placeholder"), bg);
      expect(muted).toBeGreaterThan(soft);
      expect(soft).toBeGreaterThan(placeholder);
    });

    it("a status text stays readable on its own tint, and a status fill shows (>= 3:1)", () => {
      const bg = token(theme, "background");
      for (const status of ["success", "warning", "destructive"]) {
        const tint = blend(token(theme, status), 0.1, bg);
        expect(contrast(token(theme, `${status}-text`), tint), status).toBeGreaterThanOrEqual(4.5);
      }
      // A dot on a row, hovered or picked (accent) or not.
      for (const status of ["success", "warning"]) {
        for (const surface of ["background", "accent"]) {
          expect(contrast(token(theme, status), token(theme, surface)), `${status} on ${surface}`).toBeGreaterThanOrEqual(3);
        }
      }
      expect(contrast(token("dark", "destructive"), token("dark", "background"))).toBeGreaterThanOrEqual(3);
    });

    it("each log level's name is readable on its badge, on a row and on a hovered one (>= 4.5:1)", () => {
      // `text-destructive` and the other status colors read their `-text` twin (globals.css).
      const textToken = (cls: string) => {
        const name = cls.replace(/^text-/, "");
        return ["destructive", "success", "warning"].includes(name) ? `${name}-text` : name;
      };
      const card = token(theme, "card");
      const rows = { row: card, hovered: blend(token(theme, "accent"), 0.3, card) };
      for (const [level, classes] of Object.entries(LEVEL_CLASSES)) {
        const text = classes.split(" ").find((c) => c.startsWith("text-"))!;
        const [, bgName, alpha] = /\bbg-([\w-]+)(?:\/(\d+))?/.exec(classes)!;
        for (const [where, under] of Object.entries(rows)) {
          const badge = blend(token(theme, bgName), alpha ? Number(alpha) / 100 : 1, under);
          expect(contrast(token(theme, textToken(text)), badge), `${level} on a ${where}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it("a warning button's label is readable on its fill, hovered too (>= 4.5:1)", () => {
      const label = token(theme, "warning-foreground");
      const fill = token(theme, "warning");
      expect(contrast(label, fill)).toBeGreaterThanOrEqual(4.5);
      for (const surface of SURFACES) {
        expect(contrast(label, blend(fill, 0.9, token(theme, surface))), `hovered on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("a destructive button's white label is readable (>= 4.5:1)", () => {
      expect(contrast(WHITE, token(theme, "destructive"))).toBeGreaterThanOrEqual(4.5);
    });

    it("each of the twelve colors has a button fill that carries a white label, and shows as a ring or a stripe", () => {
      for (const color of OPEN_COLORS) {
        const button = token(theme, `oc-${color}-fill`);
        expect(contrast(WHITE, button), `white on ${color}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(button, token(theme, "card")), `${color} button on a card`).toBeGreaterThanOrEqual(3);
        const fill = token(theme, `oc-${color}`);
        for (const surface of SURFACES) {
          expect(contrast(fill, token(theme, surface)), `${color} on ${surface}`).toBeGreaterThanOrEqual(3);
        }
      }
    });

    it("an item's icon shows on its own tint (>= 3:1)", () => {
      for (const name of [...OPEN_COLORS.map((color) => `oc-${color}`), "muted-foreground"]) {
        const icon = token(theme, name);
        expect(contrast(icon, blend(icon, 0.14, token(theme, "card"))), name).toBeGreaterThanOrEqual(3);
      }
    });

    it("text stays readable on the tint of a finished command (>= 4.5:1)", () => {
      for (const color of OPEN_COLORS) {
        const tint = blend(token(theme, `oc-${color}`), DONE_TINT / 100, token(theme, "card"));
        for (const text of ["foreground", "muted-foreground"]) {
          expect(contrast(token(theme, text), tint), `${text} on ${color}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it("draws borders about as strongly as the other theme (>= 1.4:1)", () => {
      expect(contrast(token(theme, "border"), token(theme, "background"))).toBeGreaterThanOrEqual(1.4);
    });

    it("gives a terminal with no scheme of its own the app's background", () => {
      expect(hex(token(theme, "background"))).toBe(APP_BACKGROUND[theme]);
    });
  });

  it("opens a window in the background its page will have", () => {
    const rust = readFileSync(resolve(__dirname, "../../src-tauri/src/window.rs"), "utf8");
    const colors = [...rust.matchAll(/Color\((\d+), (\d+), (\d+), 255\)/g)].map((m) => hex(m.slice(1).map(Number) as Rgb));
    expect(colors).toEqual([APP_BACKGROUND.light, APP_BACKGROUND.dark]);
  });

  it("dark: a menu lifts off the card it opens over", () => {
    expect(lightness("dark", "popover") - lightness("dark", "card")).toBeGreaterThanOrEqual(3);
  });

  it("light: the slate is the dark theme's hue", () => {
    const hue = (theme: Theme, name: string) => THEMES[theme][name].split(/\s+/)[0];
    for (const name of ["muted-foreground", "accent", "border"]) {
      expect(hue("light", name), name).toBe(hue("dark", name));
    }
  });

  it("regression: `--destructive` (a button fill) used as text fails AA on the dark background", () => {
    // Why `text-destructive` reads `--destructive-text` instead.
    expect(contrast(token("dark", "destructive"), token("dark", "background"))).toBeLessThan(4.5);
  });
});
