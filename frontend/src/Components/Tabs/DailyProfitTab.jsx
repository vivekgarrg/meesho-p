import React, { useEffect, useState } from "react";
import { Alert, C, Card, Loading, R, Stat, StatGrid, Table, Td, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { useBusiness } from "../../contexts/BusinessContext";
import { useCombinedView } from "../../contexts/CombinedViewContext";
import { mergeDailyProfitResponses } from "../../lib/combinedMerge";
import { AppBarChart } from "../Charts/AppBarChart";
import { AppLineChart } from "../Charts/AppLineChart";
import { DailyFlowPanel } from "./DailyFlow";

const BUCKET_META = [
  { key: "delivered_count", label: "Delivered", color: C.good },
  { key: "return_count",    label: "Return",    color: C.brand },
  { key: "rto_count",       label: "RTO",        color: C.bad },
  { key: "exchange_count",  label: "Exchange",  color: C.info },
  { key: "claim_count",     label: "Claim",      color: C.brand },
  { key: "unknown_count",   label: "Unresolved", color: C.faint },
  { key: "no_payment_count", label: "Awaiting Meesho data", color: C.line },
];

function fmtDay(iso) {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}

const pct = (n, of) => (of > 0 ? `${((n / of) * 100).toFixed(1)}%` : "—");

const SCOPE_KEY = "daily_profit_scope";        // "all" (every ticked business) | "one" (the business on screen)

export function DailyProfitTab() {
  const { range, label: periodLabel, mode } = useDateFilter();
  const { businesses } = useBusiness();
  const combined = useCombinedView();
  const [scope, setScopeState] = useState(() => { try { return localStorage.getItem(SCOPE_KEY) || "all"; } catch { return "all"; } });
  const setScope = (v) => { setScopeState(v); try { localStorage.setItem(SCOPE_KEY, v); } catch { /* fine */ } };
  const [data, setData] = useState(null);
  const [perBusiness, setPerBusiness] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Every ticked business (the Combined selection, shared with the rest of the app) — or just the one on screen.
  const many = businesses.length > 1;
  const ids = many && scope === "all" ? combined.selectedIds.filter((id) => businesses.some((b) => b.id === id)) : [];
  const combining = ids.length >= 2;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to)   params.set("date_to", range.date_to);
    const urls = combining ? ids.map((id) => `/api/business/${id}/profit/daily/?${params}`) : [`${API}/profit/daily/?${params}`];
    Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))))
      .then((list) => {
        if (cancelled) return;
        setData(combining ? mergeDailyProfitResponses(list) : list[0]);
        setPerBusiness(combining ? list.map((d, i) => ({ business: businesses.find((b) => b.id === ids[i]), totals: d.totals || {} })) : []);
      })
      .catch(() => { if (!cancelled) setError("Network error — could not load daily profit."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.date_from, range.date_to, combining, ids.join(",")]);

  // Backend returns days oldest → newest, which is what both the table and
  // the charts want (chronological reading order, left to right / top to bottom).
  const days = data?.days || [];
  const totals = data?.totals;

  const barSeries = BUCKET_META.map(({ key, label, color }) => ({ dataKey: key, label, color }));

  const netPos = (totals?.net_profit ?? 0) >= 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <h1 style={{ marginBottom: 4 }}>
          Daily Profit{combining ? <span style={{ fontSize: 13, fontWeight: 600, color: C.brand }}> · {ids.length} businesses combined</span> : null}
        </h1>
        <p style={{ fontSize: 12, color: C.faint, maxWidth: 720 }}>
          Profit attributed to the day an order shipped, not the day it settles. A day's numbers start mostly
          "awaiting Meesho data" and fill in as Delivered / RTO / Return outcomes and payments arrive over the
          following days — no fixed settlement delay is assumed, this is real settlement data as it lands. · {periodLabel}
        </p>
        {many && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
            <div role="tablist" aria-label="Businesses" style={{ display: "flex", background: C.sunken, borderRadius: R.md, padding: 3 }}>
              {[["all", "All businesses"], ["one", "This business only"]].map(([v, l]) => (
                <button key={v} role="tab" aria-selected={scope === v} onClick={() => setScope(v)}
                  style={{ border: "none", borderRadius: R.md, padding: "6px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer",
                    background: scope === v ? C.surface : "transparent", color: scope === v ? C.brand : C.ink2 }}>{l}</button>
              ))}
            </div>
            {scope === "all" && businesses.map((b) => {
              const on = combined.selected.has(b.id);
              return (
                <button key={b.id} onClick={() => combined.toggleBusiness(b.id)} aria-pressed={on}
                  style={{ borderRadius: R.full, padding: "5px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer",
                    border: `1px solid ${on ? C.brand : C.line}`, background: on ? C.brandSoft : C.surface, color: on ? C.brand : C.muted }}>
                  {on ? "" : ""}{b.name}
                </button>
              );
            })}
            {scope === "all" && !combining && (
              <span style={{ fontSize: 12, color: C.muted }}>Tick two or more businesses to combine them — showing the active business.</span>
            )}
          </div>
        )}
        {mode === "all" && !loading && data && (
          <p style={{ fontSize: 12, color: C.warn, marginTop: 6 }}>
            Showing the last 30 days (day-by-day view is capped at 92 days) — pick a month above for a specific period.
          </p>
        )}
      </div>

      <DailyFlowPanel />
      <h3 style={{ fontSize: 16, fontWeight: 600, color: C.ink, margin: "4px 0 -8px" }}>Settled profit, by the day orders shipped</h3>

      {error && (
        <Alert tone="bad">{error}</Alert>
      )}

      {loading ? (
        <Loading />
      ) : !totals || totals.shipped_count === 0 ? (
        <div style={{ textAlign: "center", padding: 60, color: C.faint }}>
          <p style={{ fontSize: 14 }}>No orders shipped in this period.</p>
        </div>
      ) : (
        <>
          {/* ── Summary row ── */}
          <StatGrid>
            <Stat label="Shipped" value={totals.shipped_count.toLocaleString()} sub={`across ${days.length} day(s)`} />
            <Stat label="Delivered" value={totals.delivered_count.toLocaleString()} sub={`${pct(totals.delivered_count, totals.shipped_count)} of shipped`} tone="good" />
            <Stat label="RTO" value={totals.rto_count.toLocaleString()} sub={`${pct(totals.rto_count, totals.shipped_count)} of shipped`} tone="bad" />
            <Stat label="Return" value={totals.return_count.toLocaleString()} sub={`${pct(totals.return_count, totals.shipped_count)} of shipped`} />
            <Stat label="Awaiting Meesho Data" value={totals.no_payment_count.toLocaleString()} sub={`${pct(totals.no_payment_count, totals.shipped_count)} of shipped — no sheet yet`} tone="warn" />
            <Stat label="Net Profit" value={fmt(totals.net_profit)} sub={`from ${totals.settled_count.toLocaleString()} settled order(s)`} tone={netPos ? "good" : "bad"} />
            <Stat label="Profit / Shipped Order" value={fmt(totals.shipped_count ? totals.net_profit / totals.shipped_count : 0)} sub="blended — includes orders still pending" tone={netPos ? "good" : "bad"} />
          </StatGrid>

          {/* ── Each business's share, when combined ── */}
          {combining && perBusiness.length > 0 && (
            <Card pad={false}>
              <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, padding: "12px 16px 4px" }}>
                By business
              </p>

                <Table>
                  <thead>
                    <tr>{["Business", "Shipped", "Delivered", "RTO", "Return", "Awaiting data", "Net profit"].map((h, i) => (
                      <th key={h}>{h}</th>))}</tr>
                  </thead>
                  <tbody>
                    {perBusiness.map(({ business, totals: t }, idx) => (
                      <tr key={business?.id ?? idx}>
                        <Td strong>{business?.name || "—"}</Td>
                        <Td num>{(t.shipped_count || 0).toLocaleString()}</Td>
                        <Td num tone="good">{(t.delivered_count || 0).toLocaleString()}</Td>
                        <Td num tone="bad">{(t.rto_count || 0).toLocaleString()}</Td>
                        <Td num style={{ color: C.brand }}>{(t.return_count || 0).toLocaleString()}</Td>
                        <Td num tone="warn">{(t.no_payment_count || 0).toLocaleString()}</Td>
                        <Td num strong tone={(t.net_profit || 0) >= 0 ? "good" : "bad"}>
                          {fmt(t.net_profit || 0)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>

            </Card>
          )}

          {/* ── Outcome mix per day ── */}
          <Card>
            <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginBottom: 4 }}>
              Shipped Orders — Outcome Mix by Ship Day
            </p>
            <p style={{ fontSize: 12, color: C.faint, marginBottom: 14 }}>
              Each bar is everything shipped that day; the "awaiting Meesho data" slice shrinks as sheets are uploaded.
            </p>
            <AppBarChart
              dataset={days}
              indexKey="date"
              series={barSeries}
              stacked
              indexFormatter={fmtDay}
              maxTicks={15}
              height={260}
 />
          </Card>

          {/* ── Net profit trend ── */}
          <Card>
            <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginBottom: 4 }}>
              Net Profit by Ship Day
            </p>
            <p style={{ fontSize: 12, color: C.faint, marginBottom: 14 }}>
              Settlement-based — a recent day's line will keep rising as its still-pending orders settle.
            </p>
            <AppLineChart
              dataset={days}
              indexKey="date"
              series={[{ dataKey: "net_profit", label: "Net Profit", color: C.brand }]}
              indexFormatter={fmtDay}
              valueFormatter={fmt}
              maxTicks={15}
              height={220}
 />
          </Card>

          {/* ── Day-by-day table ── */}
          <Card pad={false}>

              <Table>
                <thead>
                  <tr>
                    {["Date", "Shipped", "Delivered", "RTO", "Return", "Exchange", "Claim", "Unresolved", "Awaiting data", "Net profit"].map((h, i) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {days.map((d, idx) => {
                    const pos = d.net_profit >= 0;
                    return (
                      <tr key={d.date}>
                        <Td strong>{fmtDay(d.date)}</Td>
                        <Td num>{d.shipped_count}</Td>
                        <Td num tone="good">{d.delivered_count || "—"}</Td>
                        <Td num tone="bad">{d.rto_count || "—"}</Td>
                        <Td num style={{ color: C.brand }}>{d.return_count || "—"}</Td>
                        <Td num tone="info">{d.exchange_count || "—"}</Td>
                        <Td num style={{ color: C.brand }}>{d.claim_count || "—"}</Td>
                        <Td num muted>{d.unknown_count || "—"}</Td>
                        <Td num tone={d.no_payment_count ? "warn" : undefined}>
                          {d.no_payment_count || "—"}
                        </Td>
                        <Td num strong tone={pos ? "good" : "bad"}>
                          {fmt(d.net_profit)}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>

          </Card>
        </>
      )}
    </div>
  );
}
