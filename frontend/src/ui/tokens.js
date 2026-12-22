/*
 * The design tokens — the one place a colour, text size, corner or shadow is
 * defined. Everything else reads them:
 *   · components and screens   import { C, T, R } from "ui"
 *   · ui.css                   var(--c-…), var(--r-…) (written by cssVars below)
 *   · MUI (dialogs, data grid) theme.js, built from the same values
 *
 * Names say what a colour is for, never what it looks like. If a screen needs a
 * colour that isn't here, the screen is probably using colour for decoration.
 */

export const C = {
  // Brand violet: the main action on a page, and where you are. Nothing else.
  brand: "#6D28D9",
  brandStrong: "#5820B4",
  brandSoft: "#F4F0FD",
  brandLine: "#D5C6F6",

  // What a number or a state means.
  good: "#0B7A4B",
  goodSoft: "#E9F6EF",
  goodLine: "#B7E0CB",
  bad: "#C4203B",
  badSoft: "#FDEEF0",
  badLine: "#F5C4CC",
  warn: "#9A5B00",
  warnSoft: "#FEF5E3",
  warnLine: "#F3D9A0",
  info: "#1F5FCC",
  infoSoft: "#EBF2FD",
  infoLine: "#BFD5F7",

  // Text, strongest to quietest. All pass 4.5:1 on white and on the canvas.
  ink: "#191B22",
  ink2: "#3B3F4B",
  muted: "#5A606E",
  faint: "#6E7482",
  onBrand: "#FFFFFF",

  // Surfaces and lines.
  canvas: "#F6F6F9",
  surface: "#FFFFFF",
  subtle: "#FAFAFC",
  sunken: "#F0F1F5",
  line: "#E5E6EC",
  lineStrong: "#CDD0DA",

  // Marketplace identity — only for the marketplace switch and its dot.
  meesho: "#9F2089",
  flipkart: "#2468D8",
  meeshoSoft: "#FAEFF8",
  flipkartSoft: "#EBF2FD",
};

/** A meaning → its text, background and border. `tone` props take these names. */
export const TONES = {
  neutral: { fg: C.muted, soft: C.sunken, line: C.line, solid: C.faint },
  brand: { fg: C.brand, soft: C.brandSoft, line: C.brandLine, solid: C.brand },
  good: { fg: C.good, soft: C.goodSoft, line: C.goodLine, solid: C.good },
  bad: { fg: C.bad, soft: C.badSoft, line: C.badLine, solid: C.bad },
  warn: { fg: C.warn, soft: C.warnSoft, line: C.warnLine, solid: "#D98A00" },
  info: { fg: C.info, soft: C.infoSoft, line: C.infoLine, solid: C.info },
  meesho: { fg: C.meesho, soft: C.meeshoSoft, line: "#E8C3E1", solid: C.meesho },
  flipkart: { fg: C.flipkart, soft: C.flipkartSoft, line: C.infoLine, solid: C.flipkart },
};
export const toneOf = (tone) => TONES[tone] || TONES.neutral;

export const FONT = "'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif";
export const MONO = "'DM Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

/** Text sizes (seven) and weights (four). */
export const T = {
  micro: 11, small: 12, body: 13, base: 14, title: 16, heading: 20, figure: 24,
  regular: 400, medium: 500, semibold: 600, bold: 700,
  mono: MONO,
};

/** Corners: small (badges, code), control (buttons, fields), card. */
export const R = { sm: 6, md: 8, lg: 12, full: 999 };

/** Only things that sit above the page cast a shadow. */
export const SHADOW = {
  pop: "0 1px 2px rgba(25,27,34,.06), 0 8px 24px rgba(25,27,34,.12)",
  modal: "0 2px 6px rgba(25,27,34,.08), 0 24px 64px rgba(25,27,34,.22)",
};

/** Charts: distinct on white, in this order; C.good / C.bad for profit and loss. */
export const CHART_COLORS = [
  "#6D28D9", "#0E8F6E", "#2468D8", "#D98A00", "#C2417C", "#0E8CA8", "#7A8B1F", "#9B6BE8",
  "#C4203B", "#4A90D9", "#B8901A", "#23A08E", "#D66A1F", "#A24BC4", "#5E9A2E", "#2F6F8F",
];

const kebab = (k) => k.replace(/[A-Z0-9]+/g, (m) => `-${m.toLowerCase()}`);

/** Every token as a CSS variable, for ui.css. Applied to :root by theme.js. */
export const cssVars = {
  ...Object.fromEntries(Object.entries(C).map(([k, v]) => [`--c-${kebab(k)}`, v])),
  "--r-sm": `${R.sm}px`,
  "--r-md": `${R.md}px`,
  "--r-lg": `${R.lg}px`,
  "--font": FONT,
  "--mono": MONO,
  "--shadow-pop": SHADOW.pop,
  "--shadow-modal": SHADOW.modal,
};
