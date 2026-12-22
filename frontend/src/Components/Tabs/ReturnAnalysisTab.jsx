import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Badge as UiBadge, C, Card, Icon, Input, Loading, PageHeader, R, Select, Stack, Stat, StatGrid, Table, Td, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { TabbedPage } from "../shared/TabbedPage";
import { useAccess } from "../../contexts/AccessContext";
import { withPlatformSplit } from "../shared/Platform";
// Loaded only when its tab opens.
const MeeshoReturnAnalysis = React.lazy(() => import("./MeeshoReturnAnalysis").then((m) => ({ default: m.MeeshoReturnAnalysis })));
import { useDateFilter } from '../../contexts/DateFilterContext';
import { AppBarChart } from '../Charts/AppBarChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { TodayFlowStrip } from "./DailyFlow";
import { AppPieChart } from '../Charts/AppPieChart';

const num = (n) => Number(n || 0).toLocaleString('en-IN');
const pct = (v) => (v == null ? '—' : `${v}%`);

function fmtMonth(iso) {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
}

const fmtDate = (iso) =>
  iso
    ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '—';

const short = (s, n = 24) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Verdict → colours + wording, shared by the actions list, the table badges and
// the charts so a product reads the same colour everywhere.
const VERDICT = {
  fix: { label: 'Fix now', icon: "alert", bg: C.badSoft, border: C.badLine, fg: C.bad },
  watch: { label: 'Watch', icon: "alert", bg: C.warnSoft, border: C.warnLine, fg: C.warn },
  healthy: { label: 'Healthy', icon: "checkCircle", bg: C.goodSoft, border: C.goodLine, fg: C.good },
  star: { label: 'Star', icon: "star", bg: C.goodSoft, border: C.goodLine, fg: C.good },
};
const verdictOf = (row) => VERDICT[row.action?.verdict] || VERDICT.healthy;

const GROUP_COLORS = {
  size_fit: C.info,
  wrong_missing: C.brand,
  quality: C.bad,
  not_as_listed: C.warn,
  changed_mind: C.faint,
  delivery: '#7C3AED',
  other: C.lineStrong,
  unspecified: C.line || C.lineStrong,
};

const SORTS = [
  { key: 'returns', label: 'Most returns' },
  { key: 'return_rate', label: 'Highest return rate' },
  { key: 'excess_loss', label: 'Most avoidable loss' },
  { key: 'loss', label: 'Biggest net loss' },
];

function ChartCard({ title, hint, children, style }) {
  return (
    <Card style={style}>
      <p
        style={{
          fontSize: 11,
          fontWeight: 600,
          color: C.muted,
          marginBottom: 4,
        }}
 >
        {title}
      </p>
      {hint && <p style={{ fontSize: 12, color: C.faint, marginBottom: 14, lineHeight: 1.5 }}>{hint}</p>}
      {children}
    </Card>
  );
}

function Badge({ row }) {
  const v = verdictOf(row);
  return (
    <span
      style={{
        display: 'inline-block',
        fontSize: 11,
        fontWeight: 600,
        padding: '2px 9px',
        borderRadius: R.full,
        background: v.bg,
        color: v.fg,
        border: `1px solid ${v.border}`,
        whiteSpace: 'nowrap',
      }}
 >
      {v.icon} {v.label}
    </span>
  );
}

function TrendCell({ trend }) {
  if (!trend) return <span style={{ color: C.lineStrong }}>—</span>;
  const d = trend.delta_pts;
  if (Math.abs(d) < 1) return <span style={{ color: C.faint, fontSize: 12 }}>→ flat</span>;
  const up = d > 0; // return rate rising is bad
  return (
    <span style={{ color: up ? C.bad : C.good, fontWeight: 600, fontSize: 12 }}>
      {<Icon name={up ? "up" : "down"} size={16} />} {Math.abs(d).toFixed(1)} pts
    </span>
  );
}

function ReasonChips({ groups }) {
  if (!groups?.length) return <span style={{ color: C.lineStrong }}>—</span>;
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
      {groups.slice(0, 2).map((g) => (
        <UiBadge
          key={g.group}
 >
          {g.label} · {g.count}
        </UiBadge>
      ))}
    </div>
  );
}

const SubHead = ({ children }) => (
  <div
    style={{
      fontSize: 11,
      fontWeight: 600,
      color: C.muted,
      marginBottom: 6,
    }}
 >
    {children}
  </div>
);

/** The expanded view under a parent or SKU row: advice, reasons, history. */
function Detail({ row, isParent }) {
  const meta = verdictOf(row);
  const groupPie = (row.reason_groups || []).map((g) => ({
    label: g.label,
    value: g.count,
    color: GROUP_COLORS[g.group] || C.lineStrong,
  }));
  return (
    <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div
        style={{
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
          padding: '10px 12px',
          borderRadius: R.md,
          background: meta.bg,
          border: `1px solid ${meta.border}`,
        }}
 >
        <span style={{ fontSize: 16 }}>{meta.icon}</span>
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: meta.fg,
              marginBottom: 2,
            }}
 >
            {meta.label}
          </div>
          <div style={{ fontSize: 13, color: C.ink2, lineHeight: 1.55 }}>{row.action?.text}</div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
        <div>
          <SubHead>Why customers return it</SubHead>
          {groupPie.length ? (
            <>
              <AppPieChart data={groupPie} height={150} valueFormatter={num} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 6 }}>
                {groupPie.map((g) => (
                  <span key={g.label} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: C.ink2 }}>
                    <span style={{ width: 9, height: 9, borderRadius: '50%', background: g.color }} />
                    {g.label} · <b>{num(g.value)}</b>
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p style={{ fontSize: 12, color: C.faint }}>No reasons recorded.</p>
          )}
          {isParent && row.top_reasons?.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <SubHead>Exact wording</SubHead>
              {row.top_reasons.map((r) => (
                <div key={r.reason} style={{ fontSize: 12, color: C.ink2, lineHeight: 1.6 }}>
                  “{short(r.reason, 60)}” · <b>{r.count}</b>
                </div>
              ))}
            </div>
          )}
        </div>

        {isParent && (
          <div>
            <SubHead>Monthly return rate (all-time)</SubHead>
            {row.monthly?.length > 1 ? (
              <AppLineChart
                dataset={row.monthly}
                indexKey="month"
                series={[{ dataKey: 'rate', label: 'Return rate %', color: C.bad }]}
                indexFormatter={fmtMonth}
                valueFormatter={(v) => `${v}%`}
                maxTicks={10}
                height={180}
 />
            ) : (
              <p style={{ fontSize: 12, color: C.faint }}>Not enough months for a trend yet.</p>
            )}
            <div style={{ fontSize: 12, color: C.muted, marginTop: 6 }}>
              First order {fmtDate(row.first_order_date)} · Last order {fmtDate(row.last_order_date)}
            </div>
          </div>
        )}
      </div>

      {isParent && row.children?.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <SubHead>Child SKUs ({row.children.length})</SubHead>
          <Table>
            <thead>
              <tr>
                {['SKU', 'Orders', 'Returns', 'Rate', 'Trend', 'Main reason', 'Net', 'Verdict'].map((h, i) => (
                  <th key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {row.children.map((c, ci) => (
                <tr key={`${c.sku}-${ci}`}>
                  <td style={{ maxWidth: 220 }}>
                    <div style={{ fontWeight: 500, color: C.ink }}>{short(c.sku, 30)}</div>
                    {c.product_name && <div style={{ fontSize: 11, color: C.faint }}>{short(c.product_name, 36)}</div>}
                  </td>
                  <Td num>{num(c.orders_total)}</Td>
                  <Td num strong>{num(c.returns)}</Td>
                  <Td
 num tone={c.action?.verdict === 'fix' ? "bad" : undefined} style={{ fontWeight: c.action?.verdict === 'fix' ? 600 : 400 }}
 >
                    {pct(c.return_rate)}
                  </Td>
                  <Td num>
                    <TrendCell trend={c.trend} />
                  </Td>
                  <td>
                    <ReasonChips groups={c.reason_groups} />
                  </td>
                  <Td
 num strong tone={c.net_settlement < 0 ? "bad" : "good"}
 >
                    {fmt(c.net_settlement)}
                  </Td>
                  <Td num>
                    <Badge row={c} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </div>
  );
}

function ReturnLossAnalysis() {
  const { range, label: periodLabel } = useDateFilter();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());
  const [level, setLevel] = useState('parent'); // 'parent' | 'sku'
  const [sortKey, setSortKey] = useState('returns');
  const [verdictFilter, setVerdictFilter] = useState('all');
  const [minOrders, setMinOrders] = useState(10);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (range.date_from) params.set('date_from', range.date_from);
    if (range.date_to) params.set('date_to', range.date_to);
    fetch(`${API}/returns/analysis/?${params}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {
        if (!cancelled) setError('Network error — could not load return analysis.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range.date_from, range.date_to]);

  const s = data?.summary;
  const parents = data?.parents || [];
  const skus = data?.skus || [];
  const insights = data?.insights || [];
  const stars = data?.stars || [];
  const trend = data?.trend || [];
  const groups = data?.reason_groups || [];
  const reasons = data?.top_reasons || [];
  const avgRate = s?.return_rate ?? 0;

  const toggle = (key) =>
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const rows = useMemo(() => {
    const src = level === 'parent' ? parents : skus;
    const q = search.trim().toLowerCase();
    const sortVal = {
      returns: (r) => r.returns,
      return_rate: (r) => r.return_rate ?? -1,
      excess_loss: (r) => r.excess_loss,
      loss: (r) => -r.net_settlement,
    }[sortKey];
    return src
      .filter((r) => (r.orders_total || 0) >= minOrders || (sortKey === 'returns' && minOrders === 0))
      .filter((r) => verdictFilter === 'all' || r.action?.verdict === verdictFilter)
      .filter((r) => !q || `${r.parent} ${r.sku || ''} ${r.product_name || ''}`.toLowerCase().includes(q))
      .slice()
      .sort((a, b) => sortVal(b) - sortVal(a));
  }, [level, parents, skus, sortKey, verdictFilter, minOrders, search]);

  // ── chart datasets ──────────────────────────────────────────────────────
  const groupPie = useMemo(
    () => groups.map((g) => ({ label: g.label, value: g.count, color: GROUP_COLORS[g.group] || C.lineStrong })),
    [groups],
  );
  const reasonBars = useMemo(
    () => reasons.slice(0, 8).map((r) => ({ reason: short(r.reason, 34), count: r.count })),
    [reasons],
  );

  const top10 = parents.slice(0, 10);
  const top10Share = s?.total_returns
    ? Math.round((top10.reduce((a, p) => a + p.returns, 0) * 100) / s.total_returns)
    : 0;
  const returnsBars = top10.map((p) => ({ name: short(p.parent, 22), returns: p.returns, verdict: p.action?.verdict }));

  const rateBars = parents
    .filter((p) => p.orders_total >= 10 && p.return_rate != null)
    .sort((a, b) => b.return_rate - a.return_rate)
    .slice(0, 10)
    .map((p) => ({ name: short(p.parent, 22), rate: p.return_rate, verdict: p.action?.verdict }));

  const lossBars = parents
    .filter((p) => p.excess_loss > 0)
    .sort((a, b) => b.excess_loss - a.excess_loss)
    .slice(0, 10)
    .map((p) => ({ name: short(p.parent, 22), loss: Math.round(p.excess_loss), verdict: p.action?.verdict }));

  const verdictColor = (_idx, datum) => (VERDICT[datum?.data?.verdict] || VERDICT.healthy).fg;

  const showMinHint = rows.length === 0 && (level === 'parent' ? parents.length : skus.length) > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 style={{ fontSize: 20, fontWeight: 600, color: C.ink, marginBottom: 4 }}>Return Analysis</h2>
        <p style={{ fontSize: 12, color: C.faint, maxWidth: 820, lineHeight: 1.6 }}>
          <b>Customer returns only</b> — RTO (parcels that never reached the buyer) is left out of every number here.
          Return rate = returns ÷ orders that reached the customer (delivered + returned + exchanged). Products are
          judged against <b>your own average ({avgRate}%)</b>, so “high” means high for this business. · {periodLabel}
        </p>
      </div>

      {error && (
        <Alert
 tone="bad"
 >
          {error}
        </Alert>
      )}

      {loading ? (
        <Loading />
      ) : !s || s.total_returns === 0 ? (
        <div style={{ textAlign: 'center', padding: 60, color: C.faint }}>
          <p style={{ fontSize: 14 }}>No customer returns found in this period.</p>
          <p style={{ fontSize: 12, marginTop: 6 }}>
            No order with a RETURN status settled in the selected date range — try a wider range or upload the payment
            sheet for these months.
          </p>
        </div>
      ) : (
        <>
          {/* ── KPI row ── */}
          <StatGrid>
            <Stat label="Return rate" value={`${s.return_rate}%`} sub={`${num(s.total_returns)} returns of ${num(s.total_orders)} orders · ${num(s.total_qty)} unit(s)`} tone={s.return_rate >= 20 ? "bad" : s.return_rate >= 12 ? "warn" : "good"} />
            <Stat label="Net money lost on returns" value={fmt(s.net_return_settlement)} sub={s.avg_loss_per_return ? `≈ ${fmt(s.avg_loss_per_return)} per return` : 'net settlement on returned orders'} tone={s.net_return_settlement < 0 ? "bad" : "good"} />
            <Stat label="Avoidable loss" value={fmt(s.excess_loss_total)} sub="saved if every product returned at your average rate" tone={s.excess_loss_total > 0 ? "brand" : "good"} />
            <Stat label="Products to fix" value={`${num(s.fix_now_count)} fix · ${num(s.watch_count)} watch`} sub={`of ${num(s.distinct_products)} parent products with returns`} tone={s.fix_now_count > 0 ? "bad" : "good"} />
            <Stat label="Return shipping" value={fmt(s.return_shipping_cost)} sub={`refunded to customers: ${fmt(s.refunded_amount)}`} tone="bad" />
            <Stat label="Claims recovered" value={fmt(s.claim_recovered_amount)} sub={`${num(s.claim_recovered_count)} of ${num(s.total_returns)} returns claimed`} tone="good" />
          </StatGrid>

          {/* ── What to do ── */}
          {(insights.length > 0 || stars.length > 0) && (
            <div style={{ display: 'grid', gridTemplateColumns: stars.length ? '2fr 1fr' : '1fr', gap: 16 }}>
              {insights.length > 0 && (
                <Card>
                  <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginBottom: 12 }}>
                    What to do first — biggest money at stake on top
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {insights.map((it, i) => {
                      const meta = it.level === 'high' ? VERDICT.fix : VERDICT.watch;
                      return (
                        <div
                          key={i}
                          style={{
                            display: 'flex',
                            gap: 10,
                            alignItems: 'flex-start',
                            padding: '10px 12px',
                            borderRadius: R.md,
                            background: meta.bg,
                            border: `1px solid ${meta.border}`,
                          }}
 >
                          <span style={{ fontSize: 16 }}>{meta.icon}</span>
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>
                              {it.parent}{' '}
                              <span style={{ color: C.faint, fontWeight: 500 }}>
                                · {num(it.returns)} returns{it.return_rate != null ? ` · ${it.return_rate}%` : ''}
                                {it.excess_loss > 0 ? ` · avoidable ${fmt(it.excess_loss)}` : ''}
                              </span>
                            </div>
                            <div style={{ fontSize: 13, color: C.ink2, lineHeight: 1.5 }}>{it.text}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </Card>
              )}
              {stars.length > 0 && (
                <Card>
                  <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginBottom: 12 }}>
                    Safe to scale
                  </p>
                  <p style={{ fontSize: 12, color: C.faint, marginBottom: 10, lineHeight: 1.5 }}>
                    Good volume and well below your average return rate — the safest products to advertise.
                  </p>
                  {stars.map((st) => (
                    <div key={st.parent} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: `1px solid ${C.sunken}`, fontSize: 13 }}>
                      <span style={{ fontWeight: 500, color: C.ink }}>{short(st.parent, 26)}</span>
                      <span style={{ color: C.good, fontWeight: 600 }}>
                        {st.return_rate}% <span style={{ color: C.faint, fontWeight: 400 }}>· {num(st.orders_total)} orders</span>
                      </span>
                    </div>
                  ))}
                </Card>
              )}
            </div>
          )}

          {/* ── Trend + reasons ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
            <ChartCard
              title="Return rate by month"
              hint="Is the business getting better or worse? Recent months read low until late returns land."
 >
              {trend.length > 1 ? (
                <AppLineChart
                  dataset={trend}
                  indexKey="month"
                  series={[{ dataKey: 'rate', label: 'Return rate %', color: C.bad }]}
                  indexFormatter={fmtMonth}
                  valueFormatter={(v) => `${v}%`}
                  maxTicks={12}
                  height={230}
 />
              ) : (
                <p style={{ fontSize: 12, color: C.faint }}>Pick a wider range to see a monthly trend.</p>
              )}
            </ChartCard>

            <ChartCard title="Orders vs returns by month" hint="Volume behind the rate — a spike in returns on tiny volume is noise.">
              {trend.length ? (
                <AppBarChart
                  dataset={trend}
                  indexKey="month"
                  series={[
                    { dataKey: 'orders', label: 'Orders', color: C.info },
                    { dataKey: 'returns', label: 'Returns', color: C.bad },
                  ]}
                  indexFormatter={fmtMonth}
                  valueFormatter={num}
                  maxTicks={12}
                  height={230}
 />
              ) : (
                <p style={{ fontSize: 12, color: C.faint }}>No data.</p>
              )}
            </ChartCard>

            <ChartCard title="Why customers return" hint="Reasons grouped into causes you can act on — size, quality, listing, packing.">
              {groupPie.length ? (
                <>
                  <AppPieChart data={groupPie} height={190} valueFormatter={num} />
                  <div style={{ display: 'flex', gap: '4px 14px', justifyContent: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                    {groups.map((g) => (
                      <span key={g.group} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: C.ink2 }}>
                        <span style={{ width: 9, height: 9, borderRadius: '50%', background: GROUP_COLORS[g.group] || C.lineStrong }} />
                        {g.label} · <b>{g.pct}%</b>
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <p style={{ fontSize: 12, color: C.faint }}>No data.</p>
              )}
            </ChartCard>

            <ChartCard title="Top return reasons (exact wording)" hint="The literal reasons from the Returns sheet / payment sheet.">
              {reasonBars.length ? (
                <AppBarChart
                  dataset={reasonBars}
                  indexKey="reason"
                  series={[{ dataKey: 'count', label: 'Returns', color: C.brand }]}
                  layout="horizontal"
                  colorful
                  valueFormatter={num}
                  height={Math.max(200, reasonBars.length * 32)}
 />
              ) : (
                <p style={{ fontSize: 12, color: C.faint }}>No reason recorded on these returns.</p>
              )}
            </ChartCard>
          </div>

          {/* ── Product-level charts ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
            <ChartCard
              title="Where the returns come from"
              hint={`Top ${top10.length} parent products = ${top10Share}% of all returns — fix these first.`}
 >
              <AppBarChart
                dataset={returnsBars}
                indexKey="name"
                series={[{ dataKey: 'returns', label: 'Returns' }]}
                layout="horizontal"
                colorByIndex={verdictColor}
                valueFormatter={num}
                height={Math.max(220, returnsBars.length * 32)}
 />
            </ChartCard>

            <ChartCard
              title="Return rate by product"
              hint={`Products with 10+ orders. Your average is ${avgRate}% — red bars are well above it.`}
 >
              {rateBars.length ? (
                <AppBarChart
                  dataset={rateBars}
                  indexKey="name"
                  series={[{ dataKey: 'rate', label: 'Return rate' }]}
                  layout="horizontal"
                  colorByIndex={verdictColor}
                  valueFormatter={(v) => `${v}%`}
                  height={Math.max(220, rateBars.length * 32)}
 />
              ) : (
                <p style={{ fontSize: 12, color: C.faint }}>No product has 10+ orders yet.</p>
              )}
            </ChartCard>

            <ChartCard
              title="Avoidable loss by product"
              hint="What each product costs over a product returning at your average — the rupee value of fixing it."
 >
              {lossBars.length ? (
                <AppBarChart
                  dataset={lossBars}
                  indexKey="name"
                  series={[{ dataKey: 'loss', label: 'Avoidable loss' }]}
                  layout="horizontal"
                  colorByIndex={verdictColor}
                  valueFormatter={fmt}
                  height={Math.max(220, lossBars.length * 32)}
 />
              ) : (
                <p style={{ fontSize: 12, color: C.faint }}>No product is returning above your average.</p>
              )}
            </ChartCard>
          </div>

          {/* ── Decision table ── */}
          <Card pad={false}>
            <div style={{ padding: '16px 18px 12px' }}>
              <p style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>
                Decision table
              </p>
              <p style={{ fontSize: 12, color: C.faint, margin: '4px 0 12px' }}>
                Switch between <b>parent</b> and <b>SKU</b> level. Click a row for the recommended action, causes and history.
              </p>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ display: 'flex', borderRadius: R.md, overflow: 'hidden', border: `1px solid ${C.line}` }}>
                  {[
                    ['parent', 'By parent'],
                    ['sku', 'By SKU'],
                  ].map(([k, l]) => (
                    <button
                      key={k}
                      onClick={() => {
                        setLevel(k);
                        setExpanded(new Set());
                      }}
                      style={{
                        padding: '6px 14px',
                        fontSize: 12,
                        fontWeight: 600,
                        border: 'none',
                        cursor: 'pointer',
                        background: level === k ? C.brand : C.surface,
                        color: level === k ? C.onBrand : C.ink2,
                      }}
 >
                      {l}
                    </button>
                  ))}
                </div>
                {[
                  ['all', 'All'],
                  ['fix', '🚨 Fix now'],
                  ['watch', '⚠️ Watch'],
                  ['healthy', '✅ Healthy'],
                  ['star', '⭐ Star'],
                ].map(([k, l]) => (
                  <button
                    key={k}
                    onClick={() => setVerdictFilter(k)}
                    style={{
                      padding: '5px 12px',
                      fontSize: 12,
                      fontWeight: 600,
                      borderRadius: R.full,
                      cursor: 'pointer',
                      border: `1px solid ${verdictFilter === k ? C.brand : C.line}`,
                      background: verdictFilter === k ? C.brandSoft : C.surface,
                      color: verdictFilter === k ? C.brand : C.ink2,
                    }}
 >
                    {l}
                  </button>
                ))}
                <Select
                  value={sortKey}
                  onChange={(e) => setSortKey(e.target.value)}
 size="sm"
 >
                  {SORTS.map((o) => (
                    <option key={o.key} value={o.key}>
                      Sort: {o.label}
                    </option>
                  ))}
                </Select>
                <Select
                  value={minOrders}
                  onChange={(e) => setMinOrders(Number(e.target.value))}
 size="sm"
 >
                  {[0, 5, 10, 20, 50].map((n) => (
                    <option key={n} value={n}>
                      {n === 0 ? 'Any volume' : `${n}+ orders`}
                    </option>
                  ))}
                </Select>
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search SKU / product…"
 size="sm" style={{ width: 190 }}
 />
              </div>
            </div>

              <Table>
                <thead>
                  <tr>
                    {[
                      level === 'parent' ? 'Parent SKU' : 'SKU',
                      'Orders',
                      'Returns',
                      'Return rate',
                      'Trend',
                      'Net loss',
                      'Avoidable',
                      'Main causes',
                      'Verdict',
                    ].map((h, i) => (
                      <th key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && (
                    <tr>
                      <Td colSpan={9} muted style={{ textAlign: 'center' }}>
                        {showMinHint
                          ? 'Nothing matches these filters — try “Any volume” or clear the verdict filter.'
                          : 'No rows.'}
                      </Td>
                    </tr>
                  )}
                  {rows.map((p, idx) => {
                    const key = `${level}-${p.parent}-${p.sku || ''}-${idx}`;
                    const isOpen = expanded.has(key);
                    const isParent = level === 'parent';
                    const v = verdictOf(p);
                    return (
                      <React.Fragment key={key}>
                        <tr
                          onClick={() => toggle(key)}
 style={{ cursor: 'pointer', borderLeft: `3px solid ${p.action?.verdict === 'fix' ? C.bad : 'transparent'}` }}
 >
                          <td style={{ maxWidth: 300 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ color: C.faint, fontSize: 11, width: 12 }}>{<Icon name={isOpen ? "down" : "right"} size={16} />}</span>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 600, color: C.ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 250 }}>
                                  {isParent ? p.parent : p.sku}
                                </div>
                                <div style={{ fontSize: 11, color: C.faint }}>
                                  {isParent
                                    ? p.is_grouped
                                      ? `${p.child_count} SKU${p.child_count === 1 ? '' : 's'}`
                                      : 'standalone SKU'
                                    : p.parent !== p.sku
                                      ? `in ${short(p.parent, 28)}`
                                      : 'standalone'}
                                </div>
                              </div>
                            </div>
                          </td>
                          <Td num>{num(p.orders_total)}</Td>
                          <Td num strong>{num(p.returns)}</Td>
                          <Td num strong style={{ color: v.fg }}>
                            {pct(p.return_rate)}
                            {p.vs_avg != null && p.orders_total >= 10 && (
                              <span style={{ color: C.faint, fontWeight: 400, fontSize: 11 }}> · {p.vs_avg}×</span>
                            )}
                          </Td>
                          <Td num>
                            <TrendCell trend={p.trend} />
                          </Td>
                          <Td num strong tone={p.net_settlement < 0 ? "bad" : "good"}>
                            {fmt(p.net_settlement)}
                          </Td>
                          <Td num strong style={{ color: p.excess_loss > 0 ? C.brand : C.lineStrong }}>
                            {p.excess_loss > 0 ? fmt(p.excess_loss) : '—'}
                          </Td>
                          <td>
                            <ReasonChips groups={p.reason_groups} />
                          </td>
                          <Td num>
                            <Badge row={p} />
                          </Td>
                        </tr>
                        {isOpen && (
                          <tr>
                            <td colSpan={9}>
                              <Detail row={p} isParent={isParent} />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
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

/*
 * Returns — Meesho's and Flipkart's in one page (Meesho Returns, Return Analysis
 * and Flipkart's returns used to be apart). Meesho:
 *   Returns                   every Meesho return by status, live from the panel
 *   Act now                   the return % of every product and SKU against the limit,
 *                             Pause / Resume, and the auto-pause switch
 *   Losses, reasons & trends  from the uploaded returns and payments, for the period picked
 * Flipkart (?platform=flipkart): who sent items back, the worst SKUs, why, every returned item.
 */
// Loaded only when their tab opens.
const MeeshoHubTab = React.lazy(() => import("./MeeshoHubTab").then((m) => ({ default: m.MeeshoHubTab })));
const FlipkartReturns = React.lazy(() => import("../Flipkart/FlipkartReturns").then((m) => ({ default: m.FlipkartReturns })));

const MeeshoReturnsLive = () => <MeeshoHubTab forceSection="returns" />;

function MeeshoReturnsSections() {
  const { isPathVisible } = useAccess();
  const analysis = !isPathVisible("/return-analysis") && !isPathVisible("/meesho-orders");
  return (
    <TabbedPage tabs={[
      { key: "returns", label: "Returns", icon: "returns", Component: MeeshoReturnsLive, hidden: !isPathVisible("/meesho-orders") },
      { key: "act", label: "Act now", icon: "alert", Component: MeeshoReturnAnalysis, hidden: analysis },
      { key: "deep", label: "Losses, reasons & trends", icon: "trendDown", Component: ReturnLossAnalysis, hidden: !isPathVisible("/return-analysis") },
    ]} />
  );
}

const FlipkartReturnsView = () => (
  <React.Suspense fallback={<Loading />}>
    <FlipkartReturns />
  </React.Suspense>
);
const HEADER = {
  title: "Returns",
  desc: "Every return from Meesho and Flipkart — what came back, which products to stop, and what returns cost.",
};
const ReturnsSplit = withPlatformSplit(MeeshoReturnsSections, FlipkartReturnsView, { ...HEADER, Intro: TodayFlowStrip });

export function ReturnAnalysisTab() {
  const { isPathVisible } = useAccess();
  // Someone given only Flipkart sees Flipkart's returns, without a Meesho side.
  if (isPathVisible("/return-analysis") || isPathVisible("/meesho-orders")) return <ReturnsSplit />;
  return <Stack><PageHeader {...HEADER} /><FlipkartReturnsView /></Stack>;
}
