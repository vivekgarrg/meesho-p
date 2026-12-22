import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, C, Card, Code, Columns, ErrorState, Money, PageSkeleton, SearchInput, Stack, Stat, StatGrid, Toolbar, fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { AppBarChart } from "../Charts/AppBarChart";
import { useDateFilter } from "../../contexts/DateFilterContext";

/*
 * Ads → SKU ads analysis: the orders that came through Meesho Ads, SKU by SKU,
 * beside the same SKU's orders without ads. Meesho gives no ad spend per SKU, so
 * the spend is only ever the total.
 */

function fmtMonth(m) {
  if (!m || m === "Unknown") return "Unknown";
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleString("en-IN", { month: "short", year: "2-digit" });
}

// What to do about a SKU's ads: a simple rule of thumb over the same figures the row shows.
const ADVICE = {
  pause: ["bad", "Losing money, pause its ads"], scale: ["good", "Beats organic, scale it up"], review: ["warn", "Earns less than organic, review targeting"], healthy: ["good", "Healthy"],
};
function advice(r) {
  if (r.order_count < 3) return null; // not enough signal yet
  if (r.net_profit < 0) return "pause";
  const hasOrganic = r.organic_avg_profit_per_piece != null && r.avg_profit_per_piece != null && r.organic_delivered_count >= 3;
  if (hasOrganic && r.avg_profit_per_piece >= r.organic_avg_profit_per_piece && r.net_profit > 0) return "scale";
  if (hasOrganic && r.avg_profit_per_piece < r.organic_avg_profit_per_piece * 0.5) return "review";
  return r.net_profit > 0 ? "healthy" : null;
}

export function AdsAnalysisTab() {
  const { range } = useDateFilter();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState("net_profit");
  const [sortDir, setSortDir] = useState("asc");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (range.date_from) params.set("date_from", range.date_from);
      if (range.date_to) params.set("date_to", range.date_to);
      const r = await fetch(`${API}/ads/sku-analysis/?${params}`);
      setData(await r.json());
    } catch {
      setData(null);
    }
    setLoading(false);
  }, [range]);

  useEffect(() => { load(); }, [load]);

  const s = data?.summary || {};

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir(d => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir(key === "net_profit" ? "asc" : "desc"); }
  };

  const results = useMemo(() => {
    const filtered = (data?.results || []).filter(
      r => !search || r.sku_id.toLowerCase().includes(search.toLowerCase()) || (r.parent_sku || "").toLowerCase().includes(search.toLowerCase())
    );
    const dir = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = a[sortKey] ?? -Infinity, bv = b[sortKey] ?? -Infinity;
      return (av - bv) * dir;
    });
  }, [data, search, sortKey, sortDir]);

  if (loading && !data) return <PageSkeleton />;
  if (!data) return <ErrorState title="Couldn't load the ads analysis" onRetry={load} />;

  const net = Number(s.net_benefit ?? 0);
  const hasSpend = s.total_ads_spend > 0;
  const count = (k) => (data.results || []).filter((r) => advice(r) === k).length;
  const pause = count("pause"), scale = count("scale");
  const plural = (n) => `${num(n)} ${n === 1 ? "SKU" : "SKUs"}`;
  const todo = [pause > 0 && `${plural(pause)} losing money through ads`, scale > 0 && `${plural(scale)} worth scaling`].filter(Boolean).join(", ");
  const monthly = (data.monthly_trend || []).map((m) => ({ month: fmtMonth(m.month), "Ad profit": m.ad_profit, "Ad spend": -Math.abs(m.ads_spend), Net: m.net_benefit }));
  const campaigns = data.campaigns || [];

  return (
    <Stack style={{ opacity: loading ? 0.6 : 1 }}>
      <Alert tone={!hasSpend ? "info" : net >= 0 ? "good" : "bad"} title={!hasSpend ? "No ad spend recorded in this period" : net >= 0 ? `Ads paid for themselves, with ${fmt(net)} left over` : `Ads cost ${fmt(-net)} more than their orders earned`}>{todo && `${todo}.`}</Alert>

      <StatGrid>
        <Stat label="Ad orders" value={num(s.total_ad_orders || 0)} />
        <Stat label="Delivered" value={s.ad_delivery_rate_pct != null ? `${s.ad_delivery_rate_pct}%` : "—"} sub={s.organic_delivery_rate_pct != null ? `${s.organic_delivery_rate_pct}% without ads` : undefined}
          tone={s.ad_delivery_rate_pct != null && s.organic_delivery_rate_pct != null && s.ad_delivery_rate_pct < s.organic_delivery_rate_pct ? "warn" : undefined} />
        <Stat label="Returned" value={num(s.total_ad_return || 0)} />
        <Stat label="RTO" value={num(s.total_ad_rto || 0)} />
        <Stat label="Claims" value={num(s.total_ad_claim || 0)} />
        <Stat label="Profit from ad orders" value={fmt(s.total_ad_net_profit)} tone={s.total_ad_net_profit >= 0 ? "good" : "bad"} />
        <Stat label="Ad spend" value={fmt(s.total_ads_spend)} sub={s.roi_pct != null ? `ROI ${s.roi_pct}%` : "None recorded"} />
      </StatGrid>

      {monthly.length > 1 && (
        <Card title="Profit and spend by month" desc="What ad orders earned, what the ads cost, and what was left.">
          <AppBarChart dataset={monthly} indexKey="month" valueFormatter={fmt} height={260}
            series={[{ dataKey: "Ad profit", label: "Ad profit", color: C.good }, { dataKey: "Ad spend", label: "Ad spend", color: C.bad }, { dataKey: "Net", label: "Net", color: C.info }]} />
        </Card>
      )}

      <Card pad={false} title="Orders from ads, by SKU" desc="Profit is worked out as in SKU analysis, before the ad spend: Meesho doesn't say which SKU the spend was for.">
        <Toolbar inCard right={<span className="ui-small ui-muted">{num(results.length)} of {plural(s.sku_count || 0)}</span>}><SearchInput value={search} onChange={setSearch} placeholder="Search SKU or parent" /></Toolbar>
        <Columns rows={results} rowKey={(r) => r.sku_id} maxHeight={640} minWidth={940} empty={search ? "No SKU matches." : "No orders came from ads in this period."} sort={{ by: sortKey, dir: sortDir }} onSort={toggleSort} cols={[
          { label: "SKU id", render: (r) => <><Code wrap>{r.sku_id}</Code>{r.parent_sku && <div className="ui-small ui-muted">{r.parent_sku}</div>}</> },
          { label: "Ad orders", num: true, strong: true, sort: "order_count", render: (r) => <>{num(r.order_count)}{(r.return_count || r.rto_count || r.claim_count) > 0 && <div className="ui-small ui-muted" style={{ fontWeight: 400 }}>{[r.return_count > 0 && `${r.return_count} returned`, r.rto_count > 0 && `${r.rto_count} RTO`, r.claim_count > 0 && `${r.claim_count} claimed`].filter(Boolean).join(", ")}</div>}</> },
          { label: "Delivered", num: true, sort: "delivered_count", render: (r) => num(r.delivered_count) },
          { label: "Net profit", num: true, sort: "net_profit", render: (r) => <Money value={r.net_profit} /> },
          { label: "Per piece, ads", num: true, sort: "avg_profit_per_piece", render: (r) => <Money value={r.avg_profit_per_piece} strong={false} /> },
          { label: "Per piece, organic", num: true, render: (r) => <span title={r.organic_delivered_count ? `${r.organic_delivered_count} delivered without ads` : "No sales without ads"}><Money value={r.organic_avg_profit_per_piece} strong={false} /></span> },
          { label: "What to do", render: (r) => { const a = ADVICE[advice(r)]; return a ? <Badge tone={a[0]}>{a[1]}</Badge> : <span className="ui-muted">{r.order_count < 3 ? "Too few orders" : "—"}</span>; } },
        ]} />
      </Card>

      {campaigns.length > 0 && (
        <Card pad={false} title="Spend by campaign" desc="From the Ads Cost sheet of your payment files">
          <Columns dense rows={campaigns} rowKey={(c) => c.campaign_id} maxHeight={300} cols={[
            { label: "Campaign id", render: (c) => <Code>{String(c.campaign_id).replace(/\.0$/, "")}</Code> }, { label: "Entries", num: true, muted: true, render: (c) => num(c.entries) }, { label: "Total cost", num: true, strong: true, render: (c) => fmt(c.total_cost) },
          ]} />
        </Card>
      )}
    </Stack>
  );
}
