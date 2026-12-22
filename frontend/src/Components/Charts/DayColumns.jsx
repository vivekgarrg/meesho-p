import React, { useEffect, useRef, useState } from "react";
import { C, num } from "../../ui";
import { ChartLegend } from "./AppBarChart";

/*
 * Columns by day, stacked by state (or one series): today is marked, a day can be
 * picked to filter a list below it, and each column explains itself on hover or focus.
 * For anything else — more than one measure, money, losses — use AppBarChart.
 *   data    [{ date: "2026-12-01", ...values }]      series  [{ k, label, color }] bottom to top
 *   labelOf (row, isToday, tight) => text under it   tip     (row, total) => what the hover says
 */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** A clean axis top: 5, 10, 20, 25, 50, 100… at or above the largest value. */
function niceMax(v) {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v);
}
const compact = (v) => (v >= 10000 ? `${Math.round(v / 1000)}K` : num(v));

/** "3 Oct", or the day's number alone when the columns are narrow. */
const shortDate = (d, isToday, tight) => (tight ? String(Number(d.date.slice(8))) : new Date(`${d.date}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" }));

export function DayColumns({ data, series, height = 230, today, picked, onPick, tip, labelOf = shortDate, format = num, ariaLabel }) {
  const [hover, setHover] = useState(null);
  const box = useRef(null);
  const [W, setW] = useState(600);
  useEffect(() => {
    if (!box.current) return undefined;
    const watch = new ResizeObserver(([e]) => setW(Math.max(260, Math.floor(e.contentRect.width))));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const pad = { l: 34, r: 4, t: 22, b: 28 };
  const iw = W - pad.l - pad.r, ih = height - pad.t - pad.b;
  const totals = data.map((d) => series.reduce((n, s) => n + (d[s.k] || 0), 0));
  const top = niceMax(Math.max(1, ...totals));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(top * f)).filter((v, i, a) => a.indexOf(v) === i);
  const band = iw / Math.max(1, data.length);
  const bw = clamp(band * 0.62, 5, 34);
  const y = (v) => pad.t + ih - (v / top) * ih;
  const GAP = 2;
  const tight = band < 48;                        // narrow: the day number alone
  const showEvery = Math.max(1, Math.ceil((tight ? 20 : 48) / band));
  const todayIdx = data.findIndex((x) => x.date === today);
  const labelAt = (i) => i === todayIdx || (i % showEvery === 0 && (todayIdx < 0 || Math.abs(i - todayIdx) >= Math.max(showEvery, tight ? 2 : 1)));
  const h = hover != null ? data[hover] : null;
  const tipLeft = hover != null ? clamp(pad.l + band * hover + band / 2 - 95, 0, W - 190) : 0;

  return (
    <div>
      <ChartLegend items={[...series].reverse().map((s) => ({ id: s.k, label: s.label, color: s.color }))} />
      <div ref={box} style={{ position: "relative" }} onMouseLeave={() => setHover(null)}>
        <svg width={W} height={height} role="img" aria-label={ariaLabel} style={{ display: "block", maxWidth: "100%" }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={t ? C.line : C.lineStrong} strokeWidth={1} />
              <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill={C.muted}>{compact(t)}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const x = pad.l + band * i + (band - bw) / 2;
            const isToday = d.date === today;
            let acc = 0;
            const parts = series.filter((s) => d[s.k] > 0);
            return (
              <g key={d.date} opacity={picked && picked !== d.date ? 0.35 : 1}>
                {isToday && <rect x={pad.l + band * i + 1} y={pad.t - 14} width={Math.max(0, band - 2)} height={ih + 14} fill={C.sunken} rx={4} />}
                {parts.map((s, j) => {
                  const y0 = y(acc);
                  acc += d[s.k];
                  const last = j === parts.length - 1;
                  const hgt = Math.max(1, y0 - y(acc) - (last ? 0 : GAP));
                  const r = last ? Math.min(4, hgt / 2, bw / 2) : 0;
                  const t = y0 - hgt;
                  // Rounded on top, square on the baseline.
                  const path = r ? `M${x},${y0} V${t + r} Q${x},${t} ${x + r},${t} H${x + bw - r} Q${x + bw},${t} ${x + bw},${t + r} V${y0} Z`
                    : `M${x},${y0} V${t} H${x + bw} V${y0} Z`;
                  return <path key={s.k} d={path} fill={s.color} />;
                })}
                {totals[i] > 0 && (hover === i || isToday || picked === d.date) && (
                  <text x={x + bw / 2} y={y(totals[i]) - 5} textAnchor="middle" fontSize={12} fontWeight={600} fill={C.ink}>{format(totals[i])}</text>
                )}
                {labelAt(i) && (
                  <text x={pad.l + band * i + band / 2} y={height - 10} textAnchor="middle" fontSize={11} fontWeight={isToday ? 600 : 400}
                    fill={isToday ? C.ink : C.muted}>{labelOf(d, isToday, tight)}</text>
                )}
                {/* Hit target: the whole band, taller than the mark. */}
                <rect x={pad.l + band * i} y={pad.t - 14} width={band} height={ih + 14 + pad.b} fill="transparent"
                  style={{ cursor: onPick ? "pointer" : "default" }} tabIndex={0} role={onPick ? "button" : undefined}
                  aria-label={`${labelOf(d, isToday)}: ${format(totals[i])}`}
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                  onClick={onPick ? () => onPick(d) : undefined} onKeyDown={onPick ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(d); } } : undefined} />
              </g>
            );
          })}
        </svg>
        {h && <div className="ui-tip" style={{ left: tipLeft, top: 0 }}>{tip(h, totals[hover])}</div>}
      </div>
    </div>
  );
}
