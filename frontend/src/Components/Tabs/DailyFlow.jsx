import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { API, C, S, useIsMobile } from "../../App";
import { useBusiness } from "../../contexts/BusinessContext";
import { useCombinedView } from "../../contexts/CombinedViewContext";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { AppBarChart } from "../Charts/AppBarChart";

/*
 * Day by day — orders coming in and returns coming back, Meesho and Flipkart, with the profit
 * the day's orders should make and what the day's returns cost (server: daily_flow.py).
 *   TodayFlowStrip   today at a glance — on Overview and Returns
 *   DailyFlowPanel   the last days, one row each, with a chart — on Daily Profit
 * Every business ticked in the combined view is added together, as Daily Profit does.
 */

const SUM_KEYS = ["orders", "meesho_orders", "flipkart_orders", "units", "cancelled", "payout", "cost", "profit", "priced", "unpriced",
  "estimated", "returns", "customer_returns", "rto", "flipkart_returns", "return_units", "return_loss", "loss_estimated", "loss_unknown", "net"];

const inr = (v) => (v === null || v === undefined ? "—"
  : `${v < 0 ? "−" : ""}₹${Math.abs(Math.round(v)).toLocaleString("en-IN")}`);
const dayName = (iso, today) => {
  if (iso === today) return "Today";
  const d = new Date(`${iso}T00:00:00`);
  const t = new Date(`${today}T00:00:00`);
  if ((t - d) / 86400000 === 1) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
};

function merge(list) {
  if (list.length === 1) return list[0];
  const byDay = new Map();
  const add = (into, row) => { SUM_KEYS.forEach((k) => { into[k] = (into[k] || 0) + (row[k] || 0); }); };
  list.forEach((r) => r.days.forEach((d) => { if (!byDay.has(d.day)) byDay.set(d.day, { day: d.day }); add(byDay.get(d.day), d); }));
  const totals = {};
  list.forEach((r) => add(totals, r.totals));
  const back = { meesho: 0, flipkart: 0, total: 0, by_day: {} };
  list.forEach((r) => {
    ["meesho", "flipkart", "total"].forEach((k) => { back[k] += r.coming_back[k] || 0; });
    Object.entries(r.coming_back.by_day || {}).forEach(([d, n]) => { back.by_day[d] = (back.by_day[d] || 0) + n; });
  });
  return { ...list[0], days: [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)), totals, coming_back: back };
}

/** The flow for the businesses on screen (every ticked one when combining). */
function useFlow(days, period = null) {
  const { businesses } = useBusiness();
  const combined = useCombinedView();
  const ids = businesses.length > 1 ? combined.selectedIds.filter((id) => businesses.some((b) => b.id === id)) : [];
  const combining = ids.length >= 2;
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const key = `${combining ? ids.join(",") : "one"}|${period ? `${period.from}~${period.to}` : days}|${API}`;
  useEffect(() => {
    let cancelled = false;
    const to = new Date();
    const from = new Date(to.getTime() - (days - 1) * 86400000);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const q = period ? `date_from=${period.from}&date_to=${period.to}` : `date_from=${iso(from)}&date_to=${iso(to)}`;
    const urls = combining ? ids.map((id) => `/api/business/${id}/profit/daily-flow/?${q}`) : [`${API}/profit/daily-flow/?${q}`];
    const load = () => Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))))
      .then((list) => { if (!cancelled) setState({ data: merge(list), error: null, loading: false }); })
      .catch(() => { if (!cancelled) setState((s) => ({ ...s, error: "Couldn't load the day's orders and returns.", loading: false })); });
    load();
    const t = setInterval(load, 5 * 60 * 1000);                     // orders arrive every 5 minutes
    return () => { cancelled = true; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { ...state, combining, count: combining ? ids.length : 1 };
}

function Tile({ label, value, sub, tone = C.gray900, accent }) {
  return (
    <div style={{ background: C.white, border: `1px solid ${C.border}`, borderTop: `3px solid ${accent || tone}`, borderRadius: 12,
      padding: "10px 12px", minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
      <div style={{ fontSize: 11, fontWeight: 800, color: C.gray500, letterSpacing: "0.05em", textTransform: "uppercase", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
      <div style={{ fontSize: 21, fontWeight: 900, color: tone, lineHeight: 1.15, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: C.gray500 }}>{sub}</div>}
    </div>
  );
}

function tilesFor(d, back) {
  const est = d.estimated + d.loss_estimated > 0;
  return [
    { label: "Orders in", value: d.orders.toLocaleString("en-IN"), accent: C.blue,
      sub: `${d.units} unit${d.units === 1 ? "" : "s"}${d.flipkart_orders ? ` · ${d.flipkart_orders} Flipkart` : ""}${d.cancelled ? ` · ${d.cancelled} cancelled` : ""}` },
    { label: "Profit from orders", value: inr(d.profit), tone: d.profit >= 0 ? C.green : C.red,
      sub: d.unpriced ? `${d.unpriced} not priced yet` : est ? "estimated until paid" : "as paid" },
    { label: "Returns back", value: d.returns.toLocaleString("en-IN"), accent: C.amber,
      sub: `${d.customer_returns} customer · ${d.rto} RTO${d.flipkart_returns ? ` · ${d.flipkart_returns} Flipkart` : ""}` },
    { label: "Loss from returns", value: inr(d.return_loss ? -d.return_loss : 0), tone: d.return_loss > 0 ? C.red : C.gray700, accent: C.red,
      sub: d.loss_unknown ? `${d.loss_unknown} not known yet` : d.loss_estimated ? "estimated until paid" : "as paid" },
    { label: "Net", value: inr(d.net), tone: d.net >= 0 ? C.green : C.red, sub: "profit less returns" },
    ...(back ? [{ label: "Returns coming", value: back.total.toLocaleString("en-IN"), accent: C.gray400,
      sub: back.flipkart ? `${back.meesho} Meesho · ${back.flipkart} Flipkart` : "on their way back" }] : []),
  ];
}

/** Today at a glance. */
export function TodayFlowStrip({ style }) {
  const mobile = useIsMobile();
  const { data, error, combining, count } = useFlow(2);
  if (error && !data) return null;
  const today = data?.days?.[0];
  return (
    <div style={{ ...S.card, padding: mobile ? 12 : 14, display: "flex", flexDirection: "column", gap: 10, ...style }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <b style={{ fontSize: 14, color: C.gray900 }}>Today</b>
        <span style={{ fontSize: 12, color: C.gray500 }}>
          orders in and returns back{combining ? ` · ${count} businesses` : ""} · Meesho & Flipkart · updates every 5 min
        </span>
        <Link to="/daily-profit" style={{ marginLeft: "auto", fontSize: 12.5, fontWeight: 700, color: C.orange, textDecoration: "none" }}>Day by day →</Link>
      </div>
      {!today ? <div style={{ color: C.gray400, fontSize: 13, padding: 8 }}>Loading…</div> : (
        <div style={{ display: "grid", gap: 8, gridTemplateColumns: `repeat(auto-fit, minmax(${mobile ? 140 : 150}px, 1fr))` }}>
          {tilesFor(today, data.coming_back).map((t) => <Tile key={t.label} {...t} />)}
        </div>
      )}
    </div>
  );
}

/** The last days, one row each. */
export function DailyFlowPanel() {
  const mobile = useIsMobile();
  const { range, label: periodLabel } = useDateFilter();
  const hasPeriod = Boolean(range.date_from && range.date_to);
  const [days, setDays] = useState(14);                            // 0: the period chosen at the top of the page
  const usePeriod = days === 0 && hasPeriod;
  const { data, error, loading, combining, count } = useFlow(days || 14, usePeriod ? { from: range.date_from, to: range.date_to } : null);
  const span = usePeriod ? periodLabel : `${days}d`;
  const rows = data?.days || [];
  const chart = [...rows].reverse().map((d) => ({ day: dayName(d.day, data.today), profit: Math.round(d.profit), loss: Math.round(d.return_loss) }));
  const compact = (v) => (Math.abs(v) >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${Math.round(v)}`);
  return (
    <div style={{ ...S.card, padding: mobile ? 12 : 18, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: C.gray900 }}>Day by day — orders in, returns back{combining ? ` · ${count} businesses` : ""}</div>
          <div style={{ fontSize: 12, color: C.gray500, maxWidth: 760 }}>
            Each day's orders (the day they were placed) with the profit they should make, and the returns delivered back that day with what
            they cost. Until the payments come in, profit uses each SKU's price on Meesho now and returns the average of the last 90 days.
          </div>
        </div>
        <div role="tablist" aria-label="Days" style={{ display: "flex", background: C.gray100, borderRadius: 10, padding: 3, marginLeft: mobile ? 0 : "auto", maxWidth: "100%", overflowX: "auto" }}>
          {[[7, "7 days"], [14, "14 days"], [30, "30 days"], ...(hasPeriod ? [[0, periodLabel]] : [])].map(([n, l]) => (
            <button key={n} role="tab" aria-selected={days === n} onClick={() => setDays(n)}
              style={{ border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 12.5, fontWeight: 800, cursor: "pointer", fontFamily: "inherit",
                whiteSpace: "nowrap", background: days === n ? C.white : "transparent", color: days === n ? C.orange : C.gray600 }}>{l}</button>
          ))}
        </div>
      </div>
      {error && <div role="alert" style={{ color: C.red, fontSize: 13, fontWeight: 600 }}>✕ {error}</div>}
      {!data ? <div style={{ color: C.gray400, fontSize: 13, padding: 20, textAlign: "center" }}>{loading ? "Loading…" : ""}</div> : (
        <>
          <div style={{ fontSize: 12, fontWeight: 800, color: C.gray500, letterSpacing: "0.05em", textTransform: "uppercase", marginBottom: -4 }}>
            Totals · {usePeriod ? span : `last ${days} days`}</div>
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: `repeat(auto-fit, minmax(${mobile ? 140 : 160}px, 1fr))` }}>
            {tilesFor(data.totals, null).map((t) => <Tile key={t.label} {...t} />)}
          </div>
          {chart.length > 1 && (
            <AppBarChart dataset={chart} indexKey="day" layout="vertical" height={mobile ? 200 : 240} maxTicks={mobile ? 5 : 10}
              series={[{ dataKey: "profit", label: "Profit from orders", color: C.green }, { dataKey: "loss", label: "Loss from returns", color: C.red }]}
              valueFormatter={(v) => inr(v)} axisValueFormatter={compact} valueTicks={5} showLegend />
          )}
          <div className="scroll-x" style={{ border: `1px solid ${C.border}`, borderRadius: 10 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 680 }}>
              <thead>
                <tr>{["Day", "Orders", "Units", "Profit", "Returns", "Customer / RTO", "Return loss", "Net"].map((h, i) => (
                  <th key={h} style={{ ...S.th, padding: "9px 12px", textAlign: i ? "right" : "left" }}>{h}</th>))}</tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.day}>
                    <td style={{ ...S.td, padding: "9px 12px", fontWeight: 700, whiteSpace: "nowrap" }}>{dayName(d.day, data.today)}</td>
                    <td style={{ ...S.td, padding: "9px 12px", textAlign: "right" }}>{d.orders}{d.flipkart_orders ? <span style={{ color: C.gray400, fontSize: 11.5 }}> ({d.flipkart_orders} FK)</span> : null}</td>
                    <td style={{ ...S.td, padding: "9px 12px", textAlign: "right" }}>{d.units}</td>
                    <td style={{ ...S.td, padding: "9px 12px", textAlign: "right", color: d.profit >= 0 ? C.green : C.red, fontWeight: 700 }}
                        title={d.unpriced ? `${d.unpriced} order(s) not priced yet` : undefined}>{inr(d.profit)}{d.estimated ? "*" : ""}</td>
                    <td style={{ ...S.td, padding: "9px 12px", textAlign: "right" }}>{d.returns}</td>
                    <td style={{ ...S.td, padding: "9px 12px", textAlign: "right", color: C.gray500 }}>{d.customer_returns} / {d.rto}</td>
                    <td style={{ ...S.td, padding: "9px 12px", textAlign: "right", color: d.return_loss > 0 ? C.red : C.gray500 }}>{inr(d.return_loss ? -d.return_loss : 0)}{d.loss_estimated ? "*" : ""}</td>
                    <td style={{ ...S.td, padding: "9px 12px", textAlign: "right", fontWeight: 800, color: d.net >= 0 ? C.green : C.red }}>{inr(d.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize: 11.5, color: C.gray500 }}>* estimated until Meesho / Flipkart pay it.
            {data.coming_back.total ? ` ${data.coming_back.total} return${data.coming_back.total === 1 ? " is" : "s are"} on the way back.` : ""}</div>
        </>
      )}
    </div>
  );
}
