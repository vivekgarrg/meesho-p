import React from "react";
import { C, toneOf } from "./tokens";
import { fmt } from "./format";
import { Meter } from "./Feedback";

/**
 * An amount that is a gain or a loss: signed, and green or red.
 *   sign={false}  no + in front       format  another formatter (inr, inrShort)
 */
export function Money({ value, sign = true, format = fmt, strong = true, style }) {
  if (value === null || value === undefined || value === "") return <span className="ui-faint">—</span>;
  const n = Number(value);
  return (
    <span className="ui-num" style={{ fontWeight: strong ? 600 : undefined, color: n < 0 ? C.bad : n > 0 ? C.good : C.muted, whiteSpace: "nowrap", ...style }}>
      {n > 0 && sign ? "+" : n < 0 ? "−" : ""}{format(Math.abs(n))}
    </span>
  );
}

/** Shares of a whole, side by side, each with its bar: rows [{ label, pct, count?, tone }] */
export function Rates({ rows, min = 170 }) {
  return (
    <div className="ui-grid" style={{ "--grid-min": `${min}px`, gap: "16px 28px" }}>
      {rows.map((r) => (
        <div key={r.label}>
          <div className="ui-rate">
            <span>{r.label}</span>
            <span><b style={{ color: toneOf(r.tone).fg }}>{r.pct}%</b>{r.count != null && <small>{Number(r.count).toLocaleString("en-IN")}</small>}</span>
          </div>
          <Meter value={r.pct} tone={r.tone} label={r.label} />
        </div>
      ))}
    </div>
  );
}

/**
 * Label on the left, value on the right, one per line — how a sum is made up.
 *   rows [{ label, value, sign?, note?, tone?, total?, muted? }]   sign: + − =
 */
export function Lines({ rows, style }) {
  return (
    <dl className="ui-lines" style={style}>
      {rows.filter(Boolean).map((r, i) => (
        <div key={r.key ?? i} className={r.total ? "is-total" : r.muted ? "is-muted" : undefined}>
          {r.sign !== undefined && <span className="ui-lines__sign" aria-hidden>{r.sign}</span>}
          <dt>{r.label}{r.note && <small>{r.note}</small>}</dt>
          <dd style={r.tone ? { color: toneOf(r.tone).fg } : undefined}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
