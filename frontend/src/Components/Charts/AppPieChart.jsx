import React, { useMemo } from "react";
import { C, axisLabel, num } from "../../ui";
import { ResponsivePie } from "@nivo/pie";
import { nivoTheme, ANIMATE, distinctColors } from "./nivoTheme";

/**
 * A donut. `showLegend` lists each slice beside it with its figure and share
 * (under it where the card is narrow).
 */
export function AppPieChart({ data, height = 200, innerRadius = 0.6, showLegend = false, valueFormatter }) {
  const rows = useMemo(() => { const colors = distinctColors(data, (d) => d.label ?? d.name ?? d.id); return data.map((d, i) => {
    const label = axisLabel(d.label ?? d.name ?? d.id);
    // Hashed off the label, not the array index (often just 0/1/2/... anyway)
    // or `id` — a slice's color shouldn't change just because a zero-value
    // slice elsewhere dropped out and shifted everyone's position.
    return { id: d.id ?? label, label, value: d.value, color: colors[i] };
  }); }, [data]);
  const colorMap = useMemo(() => Object.fromEntries(rows.map((r) => [r.id, r.color])), [rows]);

  const total = rows.reduce((a, r) => a + Math.max(0, Number(r.value) || 0), 0);
  return (
    <div className="ui-pie" style={{ minHeight: height }}>
      <div className="ui-pie__ring" style={{ height }}>
      <ResponsivePie
        data={rows}
        margin={{ top: 10, right: 10, bottom: 10, left: 10 }}
        innerRadius={innerRadius}
        padAngle={1.2}
        cornerRadius={3}
        activeOuterRadiusOffset={6}
        colors={(d) => colorMap[d.id] || C.brand}
        theme={nivoTheme}
        borderWidth={0}
        enableArcLinkLabels={false}
        enableArcLabels={false}
        {...ANIMATE}
        tooltip={({ datum }) => (
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: datum.color, display: "inline-block" }} />
            <span style={{ color: C.muted }}>{datum.label}:</span>
            <b>{valueFormatter ? valueFormatter(datum.value) : datum.value}</b>
          </div>
        )}
        legends={[]}
 />
      </div>
      {showLegend && (
        <ul className="ui-pie__legend">
          {rows.map((r) => (
            <li key={r.id}>
              <i className="ui-dot" style={{ background: r.color }} aria-hidden />
              <span>{r.label}</span>
              <b>{valueFormatter ? valueFormatter(r.value) : num(r.value)}</b>
              <small>{total ? `${((100 * r.value) / total).toFixed(1)}%` : ""}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
