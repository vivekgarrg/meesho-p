import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert, Badge, BarList, Button, C, CHART_COLORS, Card, Code, Columns, EmptyRow, EmptyState, ErrorState, FilterChips, Grid, Icon, List,
  ListRow, Loading, PageHeader, PageSkeleton, ProductCell, Row, SearchInput, SectionTitle, Segmented, Select, Stack, Stat, StatGrid, Table,
  Td, Th, Toolbar, fmt, num,
} from "../../ui";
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
import { NoChart } from "../shared/ProfitParts";
import { AppPieChart } from '../Charts/AppPieChart';

const pct = (v) => (v == null ? "—" : `${v}%`);

function fmtMonth(iso) {
  if (!iso) return "";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return d.toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
}
const fmtDate = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");

// What the server says about a product → the same tone and word in the list, the table and the bars.
const VERDICT = {
  fix: { label: "Fix now", tone: "bad" },
  watch: { label: "Watch", tone: "warn" },
  healthy: { label: "Healthy", tone: "good" },
  star: { label: "Star", tone: "good", icon: "star" },
};
const verdictOf = (row) => VERDICT[row.action?.verdict] || VERDICT.healthy;
const barTone = (row) => ({ fix: "bad", watch: "warn" }[row.action?.verdict] || "neutral");

const GROUP_COLORS = {
  size_fit: CHART_COLORS[0], wrong_missing: CHART_COLORS[3], quality: CHART_COLORS[4], not_as_listed: CHART_COLORS[2],
  changed_mind: CHART_COLORS[6], delivery: CHART_COLORS[1], other: C.faint, unspecified: C.lineStrong,
};

const SORTS = [
  { key: "returns", label: "Most returns" },
  { key: "return_rate", label: "Highest return rate" },
  { key: "excess_loss", label: "Most avoidable loss" },
  { key: "loss", label: "Biggest net loss" },
];

const Verdict = ({ row }) => { const v = verdictOf(row); return <Badge tone={v.tone} icon={v.icon}>{v.label}</Badge>; };

function Trend({ trend }) {
  if (!trend) return <span className="ui-faint">—</span>;
  const d = trend.delta_pts;
  if (Math.abs(d) < 1) return <span className="ui-muted">Flat</span>;
  return <span style={{ color: d > 0 ? C.bad : C.good, whiteSpace: "nowrap" }}>{d > 0 ? "Up" : "Down"} {Math.abs(d).toFixed(1)}</span>;   // a rising return rate is bad
}

const causes = (groups) => (groups?.length ? groups.slice(0, 2).map((g) => `${g.label} (${g.count})`).join(", ") : "—");
const slices = (groups) => (groups || []).map((g) => ({ label: g.label, value: g.count, color: GROUP_COLORS[g.group] || C.faint }));

/** Under an opened parent or SKU: advice, reasons, history, its SKUs. */
function Detail({ row, isParent }) {
  const v = verdictOf(row);
  const pie = slices(row.reason_groups);
  return (
    <Stack style={{ padding: "4px 0 8px" }}>
      {row.action?.text && <Alert tone={v.tone} title={v.label}>{row.action.text}</Alert>}
      <Grid min={280}>
        <div>
          <SectionTitle small>Why customers return it</SectionTitle>
          {pie.length ? <AppPieChart data={pie} height={160} valueFormatter={num} showLegend /> : <p className="ui-muted ui-small">No reasons recorded.</p>}
        </div>
        {isParent && (
          <div>
            <SectionTitle small desc={`First order ${fmtDate(row.first_order_date)}, last ${fmtDate(row.last_order_date)}`}>Return rate by month</SectionTitle>
            {row.monthly?.length > 1 ? (
              <AppLineChart dataset={row.monthly} indexKey="month" series={[{ dataKey: "rate", label: "Return rate %", color: C.bad }]}
                indexFormatter={fmtMonth} valueFormatter={(x) => `${x}%`} maxTicks={8} height={190} />
            ) : <p className="ui-muted ui-small">Not enough months for a trend yet.</p>}
          </div>
        )}
        {isParent && row.top_reasons?.length > 0 && (
          <div>
            <SectionTitle small>In their words</SectionTitle>
            <BarList rows={row.top_reasons.map((r) => ({ key: r.reason, label: r.reason, value: r.count }))} />
          </div>
        )}
      </Grid>
      {isParent && row.children?.length > 0 && (
        <div>
          <SectionTitle small count={row.children.length}>SKUs</SectionTitle>
          <Columns dense rows={row.children} rowKey={(c, i) => `${c.sku}-${i}`} cols={[
            { label: "SKU", render: (c) => <ProductCell noImage sku={c.sku} name={c.product_name} /> },
            { label: "Orders", num: true, render: (c) => num(c.orders_total) },
            { label: "Returns", num: true, render: (c) => num(c.returns) },
            { label: "Rate", num: true, strong: true, tone: (c) => (c.action?.verdict === "fix" ? "bad" : undefined), render: (c) => pct(c.return_rate) },
            { label: "Trend", render: (c) => <Trend trend={c.trend} /> },
            { label: "Main causes", muted: true, render: (c) => causes(c.reason_groups) },
            { label: "Net money", num: true, tone: (c) => (c.net_settlement < 0 ? "bad" : undefined), render: (c) => fmt(c.net_settlement) },
            { label: "Verdict", render: (c) => <Verdict row={c} /> },
          ]} />
        </div>
      )}
    </Stack>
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
        if (!cancelled) setError("Couldn't reach the server.");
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

  // A row is known by itself, not by its place: sorting or filtering keeps what's open, open.
  const keyOf = (p) => `${level}-${p.parent}-${p.sku || ""}`;
  const bars = (list, value, format) => list.map((p) => ({ key: p.parent, label: p.parent, value: value(p), tone: barTone(p), tooltip: `${p.parent}: ${format(value(p))}, ${verdictOf(p).label.toLowerCase()}` }));
  const top10 = parents.slice(0, 10);
  const top10Share = s?.total_returns ? Math.round((top10.reduce((a, p) => a + p.returns, 0) * 100) / s.total_returns) : 0;
  const byRate = parents.filter((p) => p.orders_total >= 10 && p.return_rate != null).sort((a, b) => b.return_rate - a.return_rate).slice(0, 10);
  const byLoss = parents.filter((p) => p.excess_loss > 0).sort((a, b) => b.excess_loss - a.excess_loss).slice(0, 10);
  const verdicts = (level === "parent" ? parents : skus).reduce((acc, r) => { const k = r.action?.verdict || "healthy"; acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  const filtered = verdictFilter !== "all" || search || minOrders;
  const cols = 9;

  if (error) return <Card><ErrorState title="The return analysis didn't load" message={error} /></Card>;
  if (loading) return <PageSkeleton />;
  if (!s || s.total_returns === 0) {
    return (
      <Card><EmptyState icon="returns" title={`No customer returns in ${periodLabel}`} action={<Button to="/upload" size="sm">Upload data</Button>}>
        No returned order was settled in this period. Pick a wider one, or upload the payment sheet for these months.
      </EmptyState></Card>
    );
  }
  return (
    <Stack>
      <p className="ui-muted ui-small">
        Customer returns only, out of the orders that reached a customer. RTO is left out. Products are judged against your own average, {avgRate}%.
      </p>

      <StatGrid min={175}>
        <Stat label="Return rate" value={`${s.return_rate}%`} sub={`${num(s.total_returns)} of ${num(s.total_orders)} orders`} tone={s.return_rate >= 20 ? "bad" : s.return_rate >= 12 ? "warn" : undefined} />
        <Stat label="Net money lost" value={fmt(s.net_return_settlement)} sub={s.avg_loss_per_return ? `About ${fmt(s.avg_loss_per_return)} a return` : "Net payment on returned orders"} tone={s.net_return_settlement < 0 ? "bad" : undefined} />
        <Stat label="Avoidable loss" value={fmt(s.excess_loss_total)} sub="If every product returned at your average" />
        <Stat label="Products to fix" value={num(s.fix_now_count)} sub={`${num(s.watch_count)} more to watch, of ${num(s.distinct_products)}`} tone={s.fix_now_count > 0 ? "bad" : undefined} />
        <Stat label="Return shipping" value={fmt(s.return_shipping_cost)} sub={`${fmt(s.refunded_amount)} refunded to customers`} />
        <Stat label="Claims recovered" value={fmt(s.claim_recovered_amount)} sub={`On ${num(s.claim_recovered_count)} of ${num(s.total_returns)} returns`} />
      </StatGrid>

      {(insights.length > 0 || stars.length > 0) && (
        <div className={insights.length && stars.length ? "ui-split-2" : undefined}>
          {insights.length > 0 && (
            <Card pad={false} title="What to do first" desc="The most money at stake is at the top.">
              <List>
                {insights.map((it, i) => (
                  <ListRow key={i} title={<>{it.parent} <Badge tone={it.level === "high" ? "bad" : "warn"}>{it.level === "high" ? "Fix now" : "Watch"}</Badge></>} sub={it.text}
                    right={<><div><b>{it.return_rate != null ? `${it.return_rate}%` : `${num(it.returns)} returns`}</b></div>{it.excess_loss > 0 ? `${fmt(it.excess_loss)} avoidable` : it.return_rate != null ? `${num(it.returns)} returns` : null}</>} />
                ))}
              </List>
            </Card>
          )}
          {stars.length > 0 && (
            <Card pad={false} title="Safe to sell more of" desc="Good volume and few returns. The safest to advertise.">
              <List>{stars.map((st) => <ListRow key={st.parent} title={st.parent} sub={`${num(st.orders_total)} orders`} right={<b>{st.return_rate}%</b>} />)}</List>
            </Card>
          )}
        </div>
      )}

      <Grid min={360}>
        <Card title="Return rate by month" desc="Recent months read low until late returns land.">
          {trend.length > 1 ? (
            <AppLineChart dataset={trend} indexKey="month" series={[{ dataKey: "rate", label: "Return rate %", color: C.bad }]}
              indexFormatter={fmtMonth} valueFormatter={(v) => `${v}%`} maxTicks={12} height={240} />
          ) : <NoChart>Pick a wider period to see a monthly trend.</NoChart>}
        </Card>
        <Card title="Orders and returns by month" desc="A jump in the rate on few orders means little.">
          {trend.length ? (
            <AppBarChart dataset={trend} indexKey="month" series={[{ dataKey: "orders", label: "Orders", color: C.lineStrong }, { dataKey: "returns", label: "Returns", color: C.bad }]}
              indexFormatter={fmtMonth} valueFormatter={num} maxTicks={12} height={240} />
          ) : <NoChart>No orders in this period.</NoChart>}
        </Card>
        <Card title="Why customers return" desc="Reasons grouped into causes you can act on.">
          {groups.length ? <AppPieChart data={slices(groups)} height={200} valueFormatter={num} showLegend /> : <NoChart>No reasons recorded.</NoChart>}
        </Card>
        <Card title="In their words" desc="The reasons exactly as the sheets give them.">
          {reasons.length ? <BarList rows={reasons.slice(0, 8).map((r) => ({ key: r.reason, label: r.reason, value: r.count }))} /> : <NoChart>No reason recorded on these returns.</NoChart>}
        </Card>
      </Grid>

      <SectionTitle desc="Red products need fixing now, amber ones watching.">Which products</SectionTitle>
      <Grid min={320}>
        <Card title="Most returns" desc={`These ${top10.length} make ${top10Share}% of all returns.`}><BarList rows={bars(top10, (p) => p.returns, num)} /></Card>
        <Card title="Highest return rate" desc={`With 10 or more orders. Your average is ${avgRate}%.`}>
          {byRate.length ? <BarList format={(v) => `${v}%`} rows={bars(byRate, (p) => p.return_rate, (v) => `${v}%`)} /> : <NoChart>No product has 10 orders yet.</NoChart>}
        </Card>
        <Card title="Most avoidable loss" desc="What each costs over a product at your average.">
          {byLoss.length ? <BarList format={fmt} rows={bars(byLoss, (p) => Math.round(p.excess_loss), fmt)} /> : <NoChart>No product is above your average.</NoChart>}
        </Card>
      </Grid>

      <Card pad={false} title="Every product" desc="Open one for what to do, why it comes back and its history.">
        <Toolbar inCard>
          <Segmented label="Level" value={level} onChange={(k) => { setLevel(k); setExpanded(new Set()); }} options={[{ value: "parent", label: "By parent" }, { value: "sku", label: "By SKU" }]} />
          <SearchInput value={search} onChange={setSearch} placeholder="SKU or product" aria-label="Search products" />
          <Select aria-label="Sort" value={sortKey} onChange={(e) => setSortKey(e.target.value)}>{SORTS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</Select>
          <Select aria-label="Orders" value={minOrders} onChange={(e) => setMinOrders(Number(e.target.value))}>
            {[0, 5, 10, 20, 50].map((x) => <option key={x} value={x}>{x === 0 ? "Any number of orders" : `${x} or more orders`}</option>)}
          </Select>
          <FilterChips label="Verdict" value={verdictFilter} onChange={setVerdictFilter}
            options={[{ value: "all", label: "All" }, ...Object.entries(VERDICT).map(([value, v]) => ({ value, label: v.label, count: verdicts[value] || 0 }))]} />
        </Toolbar>
        <Table maxHeight={720}>
          <thead><tr>
            <Th>{level === "parent" ? "Parent SKU" : "SKU"}</Th><Th num>Orders</Th><Th num>Returns</Th><Th num>Return rate</Th><Th>Trend</Th><Th num>Net money</Th><Th num>Avoidable</Th><Th>Main causes</Th><Th>Verdict</Th>
          </tr></thead>
          <tbody>
            {rows.length === 0 && <EmptyRow cols={cols}>{filtered ? "No product matches. Try any number of orders, or another verdict." : "No products."}</EmptyRow>}
            {rows.map((p) => {
              const key = keyOf(p);
              const isOpen = expanded.has(key);
              const isParent = level === "parent";
              return (
                <React.Fragment key={key}>
                  <tr onClick={() => toggle(key)} aria-expanded={isOpen} className={isOpen ? "is-click is-open" : "is-click"}>
                    <Td>
                      <Row gap={8} wrap={false}><Icon name={isOpen ? "down" : "right"} size={18} />
                        <div style={{ minWidth: 0 }}>
                          <div className="ui-ellipsis" style={{ maxWidth: 260 }} title={isParent ? p.parent : p.sku}>{isParent ? p.parent : <Code>{p.sku}</Code>}</div>
                          <div className="ui-muted ui-small ui-ellipsis" style={{ maxWidth: 260 }}>
                            {isParent ? (p.is_grouped ? `${p.child_count} SKU${p.child_count === 1 ? "" : "s"}` : "On its own") : p.parent !== p.sku ? `In ${p.parent}` : "On its own"}</div>
                        </div>
                      </Row>
                    </Td>
                    <Td num>{num(p.orders_total)}</Td>
                    <Td num>{num(p.returns)}</Td>
                    <Td num strong tone={{ fix: "bad", watch: "warn" }[p.action?.verdict]}>{pct(p.return_rate)}{p.vs_avg != null && p.orders_total >= 10 && <div className="ui-muted ui-small">{p.vs_avg}× average</div>}</Td>
                    <Td><Trend trend={p.trend} /></Td>
                    <Td num tone={p.net_settlement < 0 ? "bad" : undefined}>{fmt(p.net_settlement)}</Td>
                    <Td num>{p.excess_loss > 0 ? fmt(p.excess_loss) : <span className="ui-faint">—</span>}</Td>
                    <Td muted>{causes(p.reason_groups)}</Td>
                    <Td nowrap><Verdict row={p} /></Td>
                  </tr>
                  {isOpen && <tr className="is-sub"><Td colSpan={cols}><Detail row={p} isParent={isParent} /></Td></tr>}
                </React.Fragment>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </Stack>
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
      { key: "deep", label: "Losses and reasons", icon: "trendDown", Component: ReturnLossAnalysis, hidden: !isPathVisible("/return-analysis") },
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
  desc: "What came back from Meesho and Flipkart, which products to stop, and what returns cost.",
};
const ReturnsSplit = withPlatformSplit(MeeshoReturnsSections, FlipkartReturnsView, { ...HEADER, Intro: TodayFlowStrip });

export function ReturnAnalysisTab() {
  const { isPathVisible } = useAccess();
  // Someone given only Flipkart sees Flipkart's returns, without a Meesho side.
  if (isPathVisible("/return-analysis") || isPathVisible("/meesho-orders")) return <ReturnsSplit />;
  return <Stack><PageHeader {...HEADER} /><FlipkartReturnsView /></Stack>;
}
