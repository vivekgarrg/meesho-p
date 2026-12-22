import React, { useEffect, useState } from "react";
import {
  Alert, C, Card, Chip, EmptyState, Grid, Money, PageHeader, PageSkeleton, SectionTitle, Segmented, Stack, Stat, StatGrid, Table, Td, Th,
  Toolbar, fmt, num,
} from "../../ui";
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
  { key: "return_count", label: "Returned", color: C.bad },
  { key: "rto_count", label: "RTO", color: C.warn },
  { key: "exchange_count", label: "Exchanged", color: C.info },
  { key: "claim_count", label: "Claim", color: C.brand },
  { key: "unknown_count", label: "Unresolved", color: C.faint },
  { key: "no_payment_count", label: "Awaiting data", color: C.line },
];

function fmtDay(iso) {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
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
      .catch(() => { if (!cancelled) setError("Couldn't load daily profit. Check your connection."); })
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

  const some = totals && totals.shipped_count > 0;
  return (
    <Stack gap={16}>
      <PageHeader title="Daily profit" desc="Orders in and returns back each day, and what they came to." />
      {many && (
        <Toolbar>
          <Segmented label="Businesses" value={scope} onChange={setScope} options={[{ value: "all", label: "All businesses" }, { value: "one", label: "This business only" }]} />
          {scope === "all" && businesses.map((b) => <Chip key={b.id} active={combined.selected.has(b.id)} onClick={() => combined.toggleBusiness(b.id)}>{b.name}</Chip>)}
          {scope === "all" && !combining && <span className="ui-muted ui-small">Tick two or more to add them together. Showing the open business.</span>}
        </Toolbar>
      )}

      <DailyFlowPanel />

      <SectionTitle desc={`A day here is the day an order shipped, not the day it was paid. Recent days start mostly as “awaiting data” and fill in as outcomes and payments arrive. ${mode === "all" ? "Showing the last 30 days; pick a month at the top for another period." : periodLabel}`}>
        Settled profit by ship day{combining ? `, ${ids.length} businesses` : ""}
      </SectionTitle>

      {error && <Alert tone="bad">{error}</Alert>}

      {loading ? <PageSkeleton /> : !some ? (!error && (
        <Card><EmptyState icon="calendar" title="No orders shipped in this period">Pick another month, or All time, at the top.</EmptyState></Card>
      )) : (
        <>
          <StatGrid min={140}>
            <Stat label="Net profit" value={fmt(totals.net_profit)} sub={`From ${num(totals.settled_count)} settled orders`} tone={netPos ? "good" : "bad"} />
            <Stat label="Profit an order" value={fmt(totals.shipped_count ? totals.net_profit / totals.shipped_count : 0)} sub="Counting those still pending" tone={netPos ? "good" : "bad"} />
            <Stat label="Shipped" value={num(totals.shipped_count)} sub={`Over ${days.length} day${days.length === 1 ? "" : "s"}`} />
            <Stat label="Delivered" value={num(totals.delivered_count)} sub={`${pct(totals.delivered_count, totals.shipped_count)} of shipped`} />
            <Stat label="RTO" value={num(totals.rto_count)} sub={`${pct(totals.rto_count, totals.shipped_count)} of shipped`} />
            <Stat label="Returned" value={num(totals.return_count)} sub={`${pct(totals.return_count, totals.shipped_count)} of shipped`} />
            <Stat label="Awaiting data" value={num(totals.no_payment_count)} sub={`${pct(totals.no_payment_count, totals.shipped_count)} not in a sheet yet`} tone={totals.no_payment_count ? "warn" : undefined} />
          </StatGrid>

          {combining && perBusiness.length > 0 && (
            <Card pad={false} title="By business">
              <Table>
                <thead><tr><Th>Business</Th><Th num>Shipped</Th><Th num>Delivered</Th><Th num>RTO</Th><Th num>Returned</Th><Th num>Awaiting data</Th><Th num>Net profit</Th></tr></thead>
                <tbody>
                  {perBusiness.map(({ business, totals: t }, idx) => (
                    <tr key={business?.id ?? idx}>
                      <Td strong>{business?.name || "—"}</Td>
                      <Td num>{num(t.shipped_count || 0)}</Td>
                      <Td num>{num(t.delivered_count || 0)}</Td>
                      <Td num>{num(t.rto_count || 0)}</Td>
                      <Td num>{num(t.return_count || 0)}</Td>
                      <Td num muted>{num(t.no_payment_count || 0)}</Td>
                      <Td num><Money value={t.net_profit || 0} /></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}

          <Grid min={440}>
            <Card title="How each day's orders ended" desc="Each bar is everything shipped that day. “Awaiting data” shrinks as sheets are uploaded.">
              <AppBarChart dataset={days} indexKey="date" series={barSeries} stacked indexFormatter={fmtDay} maxTicks={15} height={260} />
            </Card>
            <Card title="Net profit by ship day" desc="Recent days keep rising as their pending orders settle.">
              <AppLineChart dataset={days} indexKey="date" series={[{ dataKey: "net_profit", label: "Net profit", color: C.good }]}
                indexFormatter={fmtDay} valueFormatter={fmt} maxTicks={15} height={260} />
            </Card>
          </Grid>

          <Card pad={false} title="Every day">
            <Table minWidth={860} maxHeight={560}>
              <thead>
                <tr><Th>Date</Th><Th num>Shipped</Th><Th num>Delivered</Th><Th num>RTO</Th><Th num>Returned</Th><Th num>Exchanged</Th><Th num>Claim</Th><Th num>Unresolved</Th><Th num>Awaiting data</Th><Th num>Net profit</Th></tr>
              </thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d.date}>
                    <Td strong nowrap>{fmtDay(d.date)}</Td>
                    <Td num>{d.shipped_count}</Td>
                    <Td num>{d.delivered_count || "—"}</Td>
                    <Td num>{d.rto_count || "—"}</Td>
                    <Td num>{d.return_count || "—"}</Td>
                    <Td num>{d.exchange_count || "—"}</Td>
                    <Td num>{d.claim_count || "—"}</Td>
                    <Td num muted>{d.unknown_count || "—"}</Td>
                    <Td num muted>{d.no_payment_count || "—"}</Td>
                    <Td num><Money value={d.net_profit} /></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </>
      )}
    </Stack>
  );
}
