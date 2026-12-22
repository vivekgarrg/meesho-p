import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, C, Card, Code, Input, MONO, R, Row, Spinner, Stat, StatGrid, Table, Td, Th, Tooltip, fmt, num } from "../../ui";
import { API } from "../../lib/apiBase";
import { AppBarChart } from "../Charts/AppBarChart";
import { Stack } from "@mui/material";
import { useDateFilter } from "../../contexts/DateFilterContext";

function SectionLoader() {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", paddingBlock: 64 }}>
      <Spinner size={36} />
    </div>
  );
}

function OrderBadge({ icon, count, color, bg, border }) {
  if (!count) return null;
  return (
    <span style={{
      fontSize: 11, fontWeight: 500, color, background: bg,
      padding: "1px 6px", borderRadius: R.full, border: `1px solid ${border}`,
    }}>{icon} {count}</span>
  );
}

function ProfitCell({ value, sub }) {
  if (value == null) return <div style={{ color: C.lineStrong, fontFamily: MONO, fontSize: 12 }}>—</div>;
  const pos = value >= 0;
  return (
    <div style={{ textAlign: "right" }}>
      <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: pos ? C.good : C.bad }}>
        {pos ? "+" : ""}{fmt(value)}
      </div>
      {sub && <div style={{ fontSize: 11, color: C.faint }}>{sub}</div>}
    </div>
  );
}

function fmtMonth(m) {
  if (!m || m === "Unknown") return "Unknown";
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleString("en-IN", { month: "short", year: "2-digit" });
}

// ── Per-SKU recommendation — cheap heuristic, not a backend concern ───────────
function recommendation(r) {
  if (r.order_count < 3) return null; // not enough signal yet
  if (r.net_profit < 0) {
    return { label: "Pause — losing money via ads", color: C.bad, bg: C.badSoft, border: C.badLine };
  }
  const hasOrganic = r.organic_avg_profit_per_piece != null && r.avg_profit_per_piece != null && r.organic_delivered_count >= 3;
  if (hasOrganic && r.avg_profit_per_piece >= r.organic_avg_profit_per_piece && r.net_profit > 0) {
    return { label: "Scale up — beats organic", color: C.good, bg: C.goodSoft, border: C.goodLine };
  }
  if (hasOrganic && r.avg_profit_per_piece < r.organic_avg_profit_per_piece * 0.5) {
    return { label: "Review targeting — underperforms organic", color: C.warn, bg: C.warnSoft, border: C.warnLine };
  }
  if (r.net_profit > 0) {
    return { label: "Healthy", color: C.good, bg: C.goodSoft, border: C.goodLine };
  }
  return null;
}

const SORT_OPTIONS = [
  { key: "order_count",             label: "Ad Orders" },
  { key: "avg_profit_per_piece",    label: "Avg Profit/pc via Ads" },
  { key: "delivered_count",         label: "Delivered" },
  { key: "net_profit",              label: "Net P&L" },
];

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

  const netBenefit = Number(s.net_benefit ?? 0);
  const hasSpend = s.total_ads_spend > 0;
  const benefitVerdict = !hasSpend
    ? { label: "No ads spend recorded for this period", color: C.muted, bg: C.subtle, border: C.line }
    : netBenefit >= 0
      ? { label: "Ads are paying off — profit from ad orders covers ad spend", color: C.good, bg: C.goodSoft, border: C.goodLine }
      : { label: "Ads are running at a net loss this period", color: C.bad, bg: C.badSoft, border: C.badLine };

  const pauseCount = (data?.results || []).filter(r => recommendation(r)?.label.startsWith("⏸")).length;
  const scaleCount = (data?.results || []).filter(r => recommendation(r)?.label.startsWith("📈")).length;

  const monthly = data?.monthly_trend || [];
  const chartDataset = monthly.map(m => ({
    month: fmtMonth(m.month),
    "Ad Profit": m.ad_profit,
    "Ads Spend": -Math.abs(m.ads_spend),
    "Net Benefit": m.net_benefit,
  }));

  const campaigns = data?.campaigns || [];

  return (
    <div style={{ padding: 24, maxWidth: 1400, marginInline: "auto" }}>
      <div style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 20, fontWeight: 600, fontWeight: 800, color: C.ink }}>Ads Analysis</div>
        <div style={{ fontSize: 12, color: C.muted }}>
          Per-SKU performance of orders that came through Meesho Ads (order_source = "Ad order") — use the period filter above to change the range
        </div>
      </div>

      {loading ? <SectionLoader /> : !data ? (
        <div style={{ textAlign: "center", paddingBlock: 64, color: C.muted }}>Failed to load ads analysis.</div>
      ) : (
        <Stack gap={20}>
          {/* Benefit banner */}
          <Card>
            <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ sm: "center" }} spacing={1}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 16, color: benefitVerdict.color }}>{benefitVerdict.label}</div>
                {(pauseCount > 0 || scaleCount > 0) && (
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
                    {pauseCount > 0 && <>{pauseCount} SKU{pauseCount === 1 ? "" : "s"} losing money via ads</>}
                    {pauseCount > 0 && scaleCount > 0 && " · "}
                    {scaleCount > 0 && <>{scaleCount} SKU{scaleCount === 1 ? "" : "s"} worth scaling</>}
                  </div>
                )}
              </div>
              {hasSpend && (
                <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 20, color: benefitVerdict.color }}>
                  {netBenefit >= 0 ? "+" : ""}{fmt(netBenefit)} net
                </div>
              )}
            </Stack>
          </Card>

          {/* KPI row */}

          <StatGrid>
            <Stat label="Ad Orders" value={num(s.total_ad_orders || 0)} />
            <Stat label="Ad Delivery Rate" value={s.ad_delivery_rate_pct != null ? `${s.ad_delivery_rate_pct}%` : "—"} sub={s.organic_delivery_rate_pct != null ? `organic: ${s.organic_delivery_rate_pct}%` : ""} tone={s.ad_delivery_rate_pct != null && s.organic_delivery_rate_pct != null && s.ad_delivery_rate_pct < s.organic_delivery_rate_pct ? "warn" : "good"} />
            <Stat label="Returned" value={num(s.total_ad_return || 0)} tone="bad" />
            <Stat label="RTO" value={num(s.total_ad_rto || 0)} tone="warn" />
            <Stat label="Claims" value={num(s.total_ad_claim || 0)} />
            <Stat label="Profit from Ad Orders" value={fmt(s.total_ad_net_profit)} tone={s.total_ad_net_profit >= 0 ? "good" : "bad"} />
            <Stat label="Total Ads Spend" value={fmt(s.total_ads_spend)} sub={s.roi_pct != null ? `ROI ${s.roi_pct}%` : "no spend recorded"} />
          </StatGrid>

          <div style={{ fontSize: 11, color: C.faint }}>
            Ads spend is only available in aggregate — Meesho's Ads Cost export has no SKU/catalog link, so it can't be split per SKU.
            "Profit from Ad Orders" is computed the same way as the SKU Analysis tab, restricted to orders sourced through ads.
          </div>

          {/* Monthly trend */}
          {chartDataset.length > 1 && (
            <Card>
              <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4 }}>Ads Profit vs Spend — Monthly Trend</div>
              <div style={{ fontSize: 12, color: C.faint, marginBottom: 12 }}>Green = profit earned from ad orders · Red = ad spend · Net benefit is the gap</div>
              <AppBarChart
                dataset={chartDataset}
                indexKey="month"
                series={[
                  { dataKey: "Ad Profit", label: "Ad Profit", color: C.good },
                  { dataKey: "Ads Spend", label: "Ads Spend", color: C.bad },
                  { dataKey: "Net Benefit", label: "Net Benefit", color: C.info },
                ]}
                valueFormatter={fmt}
                height={260}
 />
            </Card>
          )}

          {/* Campaign spend breakdown */}
          {campaigns.length > 0 && (
            <Card pad={false}>
              <div style={{ paddingInline: 20, paddingBlock: 12, borderBottom: `1px solid ${C.line}` }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Spend by Campaign</div>
                <div style={{ fontSize: 11, color: C.faint }}>Top {campaigns.length} campaigns by total cost — no SKU link available in Meesho's export</div>
              </div>
              <Card pad={false} style={{ maxHeight: 260, overflow: "auto" }}>
                <Table dense>
                  <thead>
                    <tr>
                      <Th>Campaign ID</Th><Th>Entries</Th><Th num>Total Cost</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {campaigns.map(c => (
                      <tr key={c.campaign_id}>
                        <Td style={{ fontFamily: MONO }}>{c.campaign_id}</Td>
                        <Td muted>{c.entries}</Td>
                        <Td num strong tone="bad" style={{ fontFamily: MONO }}>{fmt(c.total_cost)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </Card>
            </Card>
          )}

          {/* SKU table */}
          <Row gap={8} justify="space-between" align="center">
            <div style={{ fontSize: 13, fontWeight: 600, fontWeight: 700 }}>
              Per-SKU Ad Performance — {results.length} of {s.sku_count || 0} SKUs
            </div>
            <Row gap={8} align="center">
              <Input
                value={search} onChange={e => setSearch(e.target.value)} placeholder="Search SKU or parent…"
 size="sm" style={{ width: 220 }}
 />
            </Row>
          </Row>

          <Card pad={false}>
            <Table dense>
              <thead>
                <tr>
                  <Th>SKU</Th>
                  {SORT_OPTIONS.map((opt, i) => (
                    <Th key={opt.key} num>
                      {opt.label}{sortKey === opt.key ? (sortDir === "asc" ? " ▲" : " ▼") : ""}
                    </Th>
                  ))}
                  <Th num>Organic Avg/pc</Th>
                  <Th>Recommendation</Th>
                </tr>
              </thead>
              <tbody>
                {results.length === 0 ? (
                  <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>No ad-sourced orders found for this period.</Td></tr>
                ) : results.map(r => {
                  const rec = recommendation(r);
                  return (
                    <tr key={r.sku_id}>
                      <Td>
                        <Code>{r.sku_id}</Code>
                        {r.parent_sku && <div style={{ fontSize: 11, color: C.faint, marginTop: 2.4 }}>↳ {r.parent_sku}</div>}
                      </Td>
                      <Td num>
                        <Row gap={4} justify="flex-end" align="stretch">
                          <OrderBadge icon="inventory" count={r.order_count} color={C.info} bg={C.infoSoft} border={C.infoLine} />
                          <OrderBadge icon="checkCircle" count={r.delivered_count} color={C.good} bg={C.goodSoft} border={C.goodLine} />
                          <OrderBadge icon="returns" count={r.return_count} color={C.bad} bg={C.badSoft} border={C.badLine} />
                          <OrderBadge icon="refresh" count={r.rto_count} color={C.warn} bg={C.warnSoft} border={C.warnLine} />
                          <OrderBadge icon="alert" count={r.claim_count} color={C.brand} bg={C.brandSoft} border={C.brandLine} />
                        </Row>
                      </Td>
                      <Td><ProfitCell value={r.avg_profit_per_piece} /></Td>
                      <Td num style={{ fontFamily: MONO }}>{r.delivered_count}</Td>
                      <Td>
                        <div style={{ textAlign: "right" }}>
                          <Code>{`${r.net_profit >= 0 ? "+" : ""}${fmt(r.net_profit)}`}</Code>
                        </div>
                      </Td>
                      <Td>
                        <Tooltip title={r.organic_delivered_count ? `${r.organic_delivered_count} delivered organically` : "No organic sales for this SKU"}>
                          <div><ProfitCell value={r.organic_avg_profit_per_piece} /></div>
                        </Tooltip>
                      </Td>
                      <Td>
                        {rec ? (
                          <Badge>{rec.label}</Badge>
                        ) : <div style={{ fontSize: 11, color: C.lineStrong }}>—</div>}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </Card>
        </Stack>
      )}
    </div>
  );
}
