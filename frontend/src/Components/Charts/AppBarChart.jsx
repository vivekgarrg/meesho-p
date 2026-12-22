import React, { useEffect, useMemo, useRef, useState } from "react";
import { C, axisLabel, inrShort } from "../../ui";
import { ResponsiveBar } from "@nivo/bar";
import { nivoTheme, ANIMATE, colorForKey, fillOf } from "./nivoTheme";

/**
 * The one bar chart every tab in the app renders through — vertical or
 * horizontal, grouped or stacked, and a `diverging` sign-colored mode
 * (green above zero, red below) for P&L-style charts. Takes the same
 * `dataset` (array of row objects) + `series` (`[{dataKey, label, color}]`)
 * shape every caller already had, so migrating a chart is a prop reshape,
 * not a rewrite.
 *
 * `onBarClick(indexValue, datum)` gets the clicked category's index value
 * first (e.g. a sku_id) since that's what every existing click-to-drill-down
 * caller actually needs — the full Nivo datum is there too for anything else.
 */
export function AppBarChart({
  dataset, indexKey, series, layout = "vertical", stacked = false,
  diverging = false, colorByIndex, colorful = false, onBarClick, height = 260, valueFormatter, margin,
  showLegend, maxTicks, indexFormatter = axisLabel,
  // A unit-suffixed valueFormatter ("1,200 units") reads well in a tooltip but
  // collides into mush when stamped on every tick of the value axis. These two
  // let a caller keep the verbose tooltip and give the axis a compact format
  // and a sane tick count. Money is shortened on the axis (₹62.7K) by itself.
  axisValueFormatter, valueTicks = 5,
}) {
  const onAxis = axisValueFormatter || (valueFormatter && /₹/.test(String(valueFormatter(1))) ? inrShort : valueFormatter);
  const keys = useMemo(() => series.map((s) => s.dataKey), [series]);
  // Thin the axis down to at most maxTicks labels (every Nth) instead of
  // rendering one per category — a day-by-day chart with 60+ points would
  // otherwise draw an unreadable wall of rotated text.
  const tickValues = useMemo(() => {
    if (!maxTicks || dataset.length <= maxTicks) return undefined;
    const every = Math.max(1, Math.ceil(dataset.length / maxTicks));
    return dataset.filter((_, i) => i % every === 0).map((row) => row[indexKey]);
  }, [dataset, indexKey, maxTicks]);
  // Money comes from the server as text; the scale needs numbers, or losses are drawn off the chart.
  const rows = useMemo(() => dataset.map((r) => ({ ...r, ...Object.fromEntries(keys.filter((k) => typeof r[k] === "string").map((k) => [k, Number(r[k]) || 0])) })), [dataset, keys]);
  const colorByKey = useMemo(
    () => Object.fromEntries(series.map((s) => [s.dataKey, fillOf(s.color) || colorForKey(s.dataKey)])),
    [series]);

  // Four coloring modes, in order of precedence: diverging (sign-based),
  // colorByIndex (one color per category — e.g. a status→color map, for a
  // single series whose bars each need their own color), colorful (a bar
  // per category, no semantic color to preserve — e.g. ranking a set of
  // SKUs — hashed off the category label so the same SKU keeps its color
  // across re-sorts/refetches instead of reshuffling), else one solid
  // color per series.
  const colors = diverging
    ? (bar) => (Number(bar.value) < 0 ? C.bad : C.good)
    : colorByIndex
    ? (bar) => (typeof colorByIndex === "function" ? colorByIndex(bar.indexValue, bar.data) : colorByIndex[bar.indexValue]) || C.lineStrong
    : colorful
    ? (bar) => colorForKey(bar.indexValue)
    : (bar) => colorByKey[bar.id] || C.brand;

  // Labels lie flat while they fit under their bars, tilt when they don't, and
  // are cut short either way rather than running into each other.
  const box = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return undefined;
    const watch = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const label = (v) => String(indexFormatter ? indexFormatter(v) : v);
  const shown = tickValues ? tickValues.length : dataset.length;
  const slot = width ? (width - 70) / Math.max(1, shown) : 0;
  const longest = Math.max(0, ...dataset.map((row) => label(row[indexKey]).length));
  const manyCategories = slot ? longest * 6.2 > slot : dataset.length > 8;
  const bottomLabel = (v) => { const t = label(v); return t.length > 16 && manyCategories ? `${t.slice(0, 15)}…` : t; };
  const defaultMargin = layout === "horizontal"
    ? { top: 10, right: 24, bottom: 32, left: 104 }
    : { top: 16, right: 16, bottom: manyCategories ? 64 : 34, left: 54 };

  const legendItems = showLegend !== false && series.length > 1 && !diverging
    ? series.map((s) => ({ id: s.dataKey, label: s.label, color: colorByKey[s.dataKey] })) : [];
  return (
    <div ref={box} style={{ height, width: "100%", display: "flex", flexDirection: "column" }}>
      <ChartLegend items={legendItems} />
      <div style={{ flex: 1, minHeight: 0 }}>
      <ResponsiveBar
        data={rows}
        keys={keys}
        indexBy={indexKey}
        layout={layout}
        valueScale={{ type: "linear", min: "auto", max: "auto", nice: true }}
        groupMode={stacked ? "stacked" : "grouped"}
        margin={margin || defaultMargin}
        padding={0.28}
        innerPadding={stacked ? 0 : 3}
        borderRadius={3}
        colors={colors}
        theme={nivoTheme}
        enableLabel={false}
        enableGridY={layout === "vertical"}
        enableGridX={layout === "horizontal"}
        markers={rows.some((r) => keys.some((k) => Number(r[k]) < 0)) ? [{ axis: layout === "vertical" ? "y" : "x", value: 0, lineStyle: { stroke: C.lineStrong, strokeWidth: 1 } }] : undefined}
        {...ANIMATE}
        valueFormat={valueFormatter}
        axisBottom={layout === "vertical" ? {
          tickSize: 0, tickPadding: 8,
          tickRotation: manyCategories ? -32 : 0,
          tickValues, format: bottomLabel,
        } : {
          tickSize: 0, tickPadding: 8,
          format: onAxis,
          ...(valueTicks ? { tickValues: valueTicks } : {}),
        }}
        axisLeft={layout === "vertical"
          ? {
              tickSize: 0, tickPadding: 8,
              format: onAxis,
              ...(valueTicks ? { tickValues: valueTicks } : {}),
            }
          : { tickSize: 0, tickPadding: 8, format: indexFormatter }}
        onClick={onBarClick ? (bar) => onBarClick(bar.indexValue, bar) : undefined}
        isInteractive
        tooltip={({ id, value, indexValue, color }) => (
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ fontWeight: 600, color: C.ink }}>{indexFormatter ? indexFormatter(indexValue) : indexValue}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: color, display: "inline-block" }} />
              <span style={{ color: C.muted }}>{series.find((s) => s.dataKey === id)?.label || id}:</span>
              <b>{valueFormatter ? valueFormatter(value) : value}</b>
            </div>
          </div>
        )}
        legends={[]}
 />
      </div>
    </div>
  );
}

// The legend as HTML above the chart: it wraps on a narrow screen, where nivo's
// one-row SVG legend ran off the edge and over the axis.
export function ChartLegend({ items }) {
  if (!items || items.length < 2) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", padding: "0 4px 6px", fontSize: 12, color: C.ink2, fontWeight: 500 }}>
      {items.map((i) => (
        <span key={i.id} style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
          <span aria-hidden style={{ width: 9, height: 9, borderRadius: "50%", background: i.color, flexShrink: 0 }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}
