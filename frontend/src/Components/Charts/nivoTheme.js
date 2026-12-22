import { C, CHART_COLORS, FONT, SHADOW, toneOf } from "../../ui/tokens";

/*
 * One theme object shared by every chart wrapper in this folder, so a chart
 * on the Overview tab and a chart on Inventory look like the same product
 * instead of each carrying its own ad-hoc styling.
 */
export const nivoTheme = {
  fontFamily: FONT,
  fontSize: 11,
  textColor: C.ink2,
  axis: {
    domain: { line: { stroke: C.line, strokeWidth: 1 } },
    ticks: { line: { stroke: C.line, strokeWidth: 1 }, text: { fill: C.muted, fontSize: 11 } },
    legend: { text: { fill: C.muted, fontSize: 11, fontWeight: 600 } },
  },
  grid: { line: { stroke: C.line, strokeWidth: 1 } },
  legends: { text: { fill: C.ink2, fontSize: 12, fontWeight: 600 } },
  tooltip: {
    container: {
      background: C.surface, color: C.ink, fontSize: 13,
      borderRadius: 8, boxShadow: SHADOW.pop,
      border: `1px solid ${C.line}`, padding: "8px 12px",
    },
  },
  labels: { text: { fill: C.ink2, fontSize: 11, fontWeight: 600 } },
};

export { CHART_COLORS };
// "stiff" settles quickly with almost no overshoot — bars/lines move straight
// to their new value instead of springing past it and wobbling back, which
// reads as jittery on a chart that redraws often (a filter change, a period
// switch). "gentle" (react-spring's default-ish preset) looks lively on a
// single one-off animation but wobbly on a dashboard that redraws a lot.
export const ANIMATE = { animate: true, motionConfig: "stiff" };

/**
 * A color for a category that doesn't carry semantic meaning (a SKU, a
 * date, an arbitrary label) — same string always maps to the same color,
 * regardless of that category's position in the array. Assigning by array
 * index instead (`CHART_COLORS[i % n]`) looks fine once, but reshuffles
 * every color the moment the data re-sorts or a zero-value row drops out
 * in one render and comes back in the next — the same category visibly
 * changes color for no reason a viewer can see. Hashing the label sidesteps
 * that entirely.
 */
export function colorForKey(key) {
  let hash = 0;
  const str = String(key ?? "");
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return CHART_COLORS[hash % CHART_COLORS.length];
}

/** Amber text is too dark to fill a bar or a slice with; its solid shade is used there. */
export const fillOf = (color) => (color === C.warn ? toneOf("warn").solid : color);

/** One colour a row: its own, or a hashed one that no other row of this chart already has. */
export function distinctColors(rows, keyOf) {
  const used = new Set(rows.map((r) => fillOf(r.color)).filter(Boolean));
  return rows.map((r) => {
    if (r.color) return fillOf(r.color);
    const first = CHART_COLORS.indexOf(colorForKey(keyOf(r)));
    const pick = CHART_COLORS.map((_, i) => CHART_COLORS[(first + i) % CHART_COLORS.length]).find((c) => !used.has(c)) || CHART_COLORS[first];
    used.add(pick);
    return pick;
  });
}
