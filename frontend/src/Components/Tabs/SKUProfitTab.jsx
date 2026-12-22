import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import {
  Alert, Badge, Button, C, Card, Chip, Code, Count, EmptyState, Field, FilterChips, Grid, Headline, IconButton, Input, Loading, MONO, Meter,
  Modal, Money, PageSkeleton, R, Rates, Row, Segmented, Select, Spinner, Stack, Stat, StatGrid, StatusDot, Table, Td, Th, Tooltip, fmt, num,
  toast,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { withPlatformSplit } from "../shared/Platform";
import { FlipkartSkuAnalysis } from '../Flipkart/FlipkartSkuAnalysis';
import { DataGrid } from "../../ui/DataGrid";
import { ImpactCard, MonthChips, SkuReportModal, SkuViews, pct, rateTone } from "../shared/SkuReport";
import { AppBarChart } from "../Charts/AppBarChart";
import { AppPieChart } from "../Charts/AppPieChart";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { useBusiness } from "../../contexts/BusinessContext";
import { useCombinedView } from "../../contexts/CombinedViewContext";
import { mergeProfitResponses } from "../../lib/combinedMerge";

// ── utils ─────────────────────────────────────────────────────────────────────
const fmtMonth = ym => new Date(...ym.split("-").map((v, i) => i === 1 ? v - 1 : +v), 1)
  .toLocaleString("en-IN", { month: "long", year: "numeric" });
const fmtShort = ym => new Date(...ym.split("-").map((v, i) => i === 1 ? v - 1 : +v), 1)
  .toLocaleString("en-IN", { month: "short", year: "2-digit" });
const toRange = ym => {
  const [y, m] = ym.split("-").map(Number);
  return { date_from: `${ym}-01`, date_to: `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` };
};
// What can happen to an order, and what each means for the money.
const STATUS = {
  delivered: { tone: "good", label: "Delivered" },
  return: { tone: "bad", label: "Return" },
  rto: { tone: "warn", label: "RTO" },
  exchange: { tone: "info", label: "Exchange" },
  claim: { tone: "brand", label: "Claim" },
  other: { tone: "neutral", label: "Other" },
  shipped: { tone: "info", label: "Shipped (provisional)" },
};

// ── Metrics Panel ─────────────────────────────────────────────────────────────
function MetricsPanel({ data, filterLabel, profitSummary, combinedCount, flipkart = false }) {
  const ps = profitSummary || {};
  const delSum = ps?.order_summary?.delivered_summary || {};
  const retSum = ps?.order_summary?.return_summary || {};
  const rtoSum = ps?.order_summary?.rto_summary || {};
  const exchSum = ps?.order_summary?.exchanged_summary || {};
  const claimSum = ps?.order_summary?.claim_summary || {};
  const otherSum = ps?.order_summary?.unknown_summary || {};

  const nDel = delSum.order_count ?? 0;
  const nRet = retSum.order_count ?? 0;
  const nRTO = rtoSum.order_count ?? 0;
  const nExchange = exchSum.order_count ?? 0;
  const nClaim = claimSum.order_count ?? 0;
  const nOther = otherSum.order_count ?? 0;
  const nTotal = ps.order_count ?? (nDel + nRet + nRTO + nExchange + nClaim + nOther);

  const delPft = Number(delSum.net_profit_loss ?? 0);
  const retLoss = Number(retSum.net_profit_loss ?? 0);
  const rtoLoss = Number(rtoSum.net_profit_loss ?? 0);
  const exchNet = Number(exchSum.net_profit_loss ?? 0);
  const claimLoss = Number(claimSum.net_profit_loss ?? 0);
  const otherNet = Number(otherSum.net_profit_loss ?? 0);
  const netPL = Number(ps.net_revenue ?? 0);
  const orderNetPL = Number(ps.net_profit_loss ?? 0);

  const nProfit = data.filter(s => s.net_profit > 0).length;
  const nLoss = data.filter(s => s.net_profit < 0).length;

  const outcomes = [
    { ...STATUS.delivered, count: nDel, value: delPft },
    { ...STATUS.return, count: nRet, value: retLoss },
    // Flipkart has no RTO or claim outcomes.
    !flipkart && { ...STATUS.rto, count: nRTO, value: rtoLoss },
    nExchange > 0 && { ...STATUS.exchange, count: nExchange, value: exchNet },
    !flipkart && { ...STATUS.claim, count: nClaim, value: claimLoss },
    nOther > 0 && { ...STATUS.other, count: nOther, value: otherNet },
  ].filter(Boolean);

  return (
    <Stack gap={16}>
      <Headline
        label={`Net profit, ${filterLabel}`}
        aside={combinedCount > 0 && <Badge tone="brand">{combinedCount} businesses together</Badge>}
        value={<Money value={netPL} style={{ fontWeight: 700 }} />}
        figures={[
          { label: "Settled orders", value: num(nTotal) },
          { label: "Gross revenue", value: fmt(ps.gross_revenue ?? 0) },
          { label: "Profit from orders", value: <Money value={orderNetPL} /> },
        ]}>
        {nProfit > 0 && <Badge tone="good">{nProfit} SKUs in profit</Badge>}
        {nLoss > 0 && <Badge tone="bad">{nLoss} in loss</Badge>}
      </Headline>

      <Card title="By outcome" desc={`What ${num(nTotal)} settled orders came to, by how each one ended.`} pad={false}>
        <StatGrid min={150} className="ui-stats--in">
          {outcomes.map((o) => (
            <Stat key={o.label} label={o.label} value={<Money value={o.value} />} sub={`${num(o.count)} orders, ${pct(o.count, nTotal)}%`}>
              <Meter value={pct(o.count, nTotal)} tone={o.tone} height={4} label={o.label} style={{ marginTop: 8 }} />
            </Stat>
          ))}
        </StatGrid>
      </Card>
    </Stack>
  );
}

// ── SKU DataGrid ──────────────────────────────────────────────────────────────
// `mode="parent"` renders one row per parent SKU (or per standalone SKU with
// no parent on file) instead of one row per child SKU — same columns work
// unchanged since grouped rows carry the same summed field names, except the
// identity column swaps to show the child count instead of a single parent
// tag, and per-unit cost is dropped (summing a per-unit cost across different
// SKUs isn't a meaningful number).
// ── Pausing one business's SKU (the Listing Hub's SKU pause) ────────────────
// A SKU making a loss can be paused for the business it's losing in — only that
// business's SKU, never the same SKU code elsewhere, nor its parent's other SKUs.
// Same API as Return Analysis: POST meesho-orders/return-analysis/pause/ {business, sku, paused}.

function useSkuPauses(ids, tick) {
  const [d, setD] = useState({ skus: new Map(), parents: new Map(), can: false, loaded: false });
  const [own, setOwn] = useState(0);
  const key = (ids || []).join(",");
  useEffect(() => {
    if (!key) return;
    const ctrl = new AbortController();
    fetch(`/api/business/${ids[0]}/meesho-orders/return-analysis/sku-pauses/?businesses=${key}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j) { setD((x) => ({ ...x, loaded: true })); return; }
        setD({
          skus: new Map(j.skus.map((x) => [`${x.business}::${String(x.sku).toLowerCase()}`, x])),
          parents: new Map(j.parents.map((x) => [`${x.business}::${String(x.parent).toLowerCase()}`, x])),
          can: j.can_pause, loaded: true,
        });
      })
      .catch(() => {});
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, own]);
  return { ...d, reload: () => setOwn((n) => n + 1) };
}

function SkuPauseCell({ row, pauses }) {
  const st = pauses.state(row);
  if (st.paused) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 3.2, alignItems: "flex-start" }}>
        <Tooltip title={st.byParent ? `Paused with its product ${row.parent_item_id || ""}` : (st.info?.note || "Paused")}>
          <Badge icon="pause">{st.byParent ? "Product paused" : "Paused"}</Badge>
        </Tooltip>
        {pauses.can && !st.byParent && (
          <Button variant="quiet" size="sm" onClick={(e) => { e.stopPropagation(); pauses.ask(row, false); }} style={{ minWidth: 0 }}>Resume</Button>
        )}
      </div>
    );
  }
  if (!pauses.can) return <StatusDot tone="good">Live</StatusDot>;
  if (!row.parent_item_id) {
    return <Tooltip title="Not on the Listing Hub: link this SKU to a parent on SKU Pricing first">
      <div style={{ fontSize: 12, color: C.faint }}>No parent</div></Tooltip>;
  }
  const loss = Number(row.net_profit) < 0;
  return (
    <Button variant={loss ? "danger" : "secondary"} size="sm" onClick={(e) => { e.stopPropagation(); pauses.ask(row, true); }} style={{ minWidth: 0 }}>
      Pause SKU
    </Button>
  );
}

/** Confirm before pausing / resuming: which SKU, in which business, and what it made in the period. */
function SkuPauseDialog({ ask, label, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  if (!ask) return null;
  const { row, pause, bizId, bizName } = ask;
  const net = Number(row.net_profit || 0);
  const go = async () => {
    setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/business/${bizId}/meesho-orders/return-analysis/pause/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ business: bizId, sku: row.sku_id, paused: pause,
          note: pause ? (note.trim() || `Net P&L ${fmt(net)} in SKU Analysis (${label})`) : "" }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Failed (${r.status})`);
      onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const line = (k, v, color) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 16, paddingBlock: 4, borderBottom: `1px solid ${C.line}` }}>
      <div style={{ fontSize: 13, color: C.muted }}>{k}</div>
      <div style={{ fontSize: 13, fontWeight: 600, color: color || C.ink, fontFamily: MONO, textAlign: "right" }}>{v}</div>
    </div>
  );
  return (
    <Modal open onClose={onClose} busy={!!busy} title={pause ? "Pause this SKU?" : "Make this SKU live again?"} size="sm"
        footer={<><Button variant="quiet" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" onClick={go} disabled={busy}>
          {pause ? "Pause SKU" : "Resume SKU"}</Button></>}>
<>
        {line("SKU", row.sku_id)}
        {line("Business", bizName || "—")}
        {row.parent_item_id && line("Parent", row.parent_item_id)}
        {line(`Net P&L, ${label}`, `${net >= 0 ? "+" : ""}${fmt(net)}`, net < 0 ? C.bad : C.good)}
        {row.avg_profit_per_piece != null && line("Profit / piece delivered", fmt(row.avg_profit_per_piece), row.avg_profit_per_piece < 0 ? C.bad : undefined)}
        {line("Delivered, returned, RTO", `${row.delivered_count || 0}, ${row.return_count || 0}, ${row.rto_count || 0}`)}
        <div style={{ fontSize: 13, color: C.muted, marginTop: 12 }}>
          {pause
            ? <>Only <b>{row.sku_id}</b> of <b>{bizName}</b> leaves the Listing hub. Its product's other SKUs, and this SKU in other businesses, stay live. Nothing changes on Meesho.</>
            : <>{row.sku_id} of {bizName} goes back on the Listing Hub.</>}
        </div>
        {pause && <Field label="Why (optional)" style={{ marginTop: 12 }}><Input value={note} placeholder={`Net P&L ${fmt(net)} in SKU Analysis`} onChange={(e) => setNote(e.target.value)} /></Field>}
        {err && <Alert tone="bad" style={{ marginTop: 12 }}>{err}</Alert>}
      </>
      </Modal>
  );
}

function SKUDataTable({ data, onRowClick, mode = "sku", onStockClick, pauses }) {
  const columns = [
    {
      field: "sku_id", headerName: mode === "parent" ? "Parent SKU" : "SKU", minWidth: 190, flex: 1.2,
      renderCell: p => (
        <div style={{ minWidth: 0 }}>
          <Code>{p.value}</Code>
          {mode === "parent" ? (
            <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>
              {p.row.child_count} SKU{p.row.child_count === 1 ? "" : "s"}
              {p.row.business && `, ${p.row.business}`}
            </div>
          ) : p.row.parent && (
            <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>
              {p.row.parent}{p.row.business && `, ${p.row.business}`}
            </div>
          )}
        </div>
      ),
    },
    {
      field: "health", headerName: "Orders and delivery rate", width: 210, sortable: false,
      renderCell: p => {
        const s = p.row;
        const del = s.delivered_count || 0, ret = s.return_count || 0;
        const rto = s.rto_count || 0, claim = s.claim_count || 0;
        const shippedCnt = s.shipped_count || 0;
        const total = del + ret + rto + (s.cancelled_count || 0) + claim;
        const dr = pct(del, total);
        return (
          <div style={{ width: "100%" }}>
            <div style={{ display: "flex", gap: 4, marginBottom: 6, flexWrap: "wrap" }}>
              {del > 0 && <Badge tone="good" title="Delivered">{del}</Badge>}
              {ret > 0 && <Badge tone="bad" title="Returned">{ret}</Badge>}
              {rto > 0 && <Badge tone="warn" title="RTO">{rto}</Badge>}
              {claim > 0 && <Badge tone="brand" title="Claims">{claim}</Badge>}
              {shippedCnt > 0 && <Badge title="Shipped, not yet settled (provisional)" tone="info">{shippedCnt}</Badge>}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Meter value={dr} tone={rateTone(dr)} height={4} label="Delivered" style={{ flex: 1 }} />
              <span className="ui-muted" style={{ fontSize: 12, minWidth: 30 }}>{dr}%</span>
            </div>
          </div>
        );
      },
    },
    // Summing a per-unit cost across different SKUs isn't a meaningful
    // number, so this column only makes sense per individual SKU.
    mode !== "parent" && {
      field: "one_unit_price", headerName: "Unit cost", width: 110, type: "number",
      valueFormatter: value => fmt(value),
    },
    {
      field: "avg_profit_per_piece", headerName: "Profit a piece", width: 130, type: "number",
      valueFormatter: value => value != null ? fmt(value) : "—",
      renderCell: p => <Money value={p.value} />,
    },
    {
      field: "delivered_profit", headerName: "From deliveries", width: 140, type: "number",
      valueFormatter: value => fmt(value),
      renderCell: p => <Money value={p.value || null} strong={false} />,
    },
    {
      field: "net_profit", headerName: "Net profit", width: 140, type: "number",
      valueFormatter: value => fmt(value),
      renderCell: p => <Money value={p.value} />,
    },
    // Listing: is this business's SKU live on the Listing Hub, or paused — and Pause / Resume it there.
    mode !== "parent" && pauses && {
      field: "listing", headerName: "Listing", width: 128, sortable: false,
      valueGetter: (_v, row) => (pauses.state(row).paused ? "Paused" : "Live"),
      renderCell: p => <SkuPauseCell row={p.row} pauses={pauses} />,
    },
    {
      field: "actions", headerName: "", width: mode === "parent" && onStockClick ? 92 : 52, sortable: false,
      renderCell: p => (
        <div style={{ display: "flex", alignItems: "center" }}>
          {mode === "parent" && onStockClick && (
            <IconButton icon="inventory" label="Set Meesho stock for every SKU under this parent" size="sm" onClick={e => { e.stopPropagation(); onStockClick(p.row); }} />
          )}
          <IconButton icon="next" label={mode === "parent" ? "See this parent's SKUs" : "View full analysis"} size="sm" onClick={e => { e.stopPropagation(); onRowClick(p.row); }} />
        </div>
      ),
    },
  ].filter(Boolean);

  return (
    <DataGrid
      rows={data}
      columns={columns}
      // Not sku_id: in combined mode two businesses can share a SKU/parent
      // display name (same product line, different seller) — r.id carries
      // the business-qualified key so DataGrid never collides two distinct
      // rows into one (it silently drops/duplicates on an id clash).
      getRowId={r => r.id ?? r.sku_id}
      onRowClick={p => onRowClick(p.row)}
      rowHeight={64}
 />
  );
}

// ── SKU Payments panel ────────────────────────────────────────────────────────
// Every order of the SKU with all of its Meesho payment rows. One order can
// carry several rows (e.g. Shipped then Delivered, or a Return plus a claim),
// so each order gets its own table rather than being flattened into a list.

// Money columns shown in the per-order payment tables. A column is hidden when
// it is zero on every row of this SKU, so the tables stay readable.
const PAYMENT_COLS = [
  { key: "total_sale_amount", label: "Sale Amount" },
  { key: "total_sale_return_amount", label: "Sale Return" },
  { key: "meesho_commission_incl_gst", label: "Commission" },
  { key: "fixed_fee_deduction", label: "Fixed Fee" },
  { key: "meesho_gold_platform_fee", label: "Gold Fee" },
  { key: "meesho_mall_platform_fee", label: "Mall Fee" },
  { key: "warehousing_fee_deduction", label: "Warehousing" },
  { key: "shipping_charge_incl_gst", label: "Shipping" },
  { key: "return_shipping_charge", label: "Return Ship." },
  { key: "gst_compensation_prp_shipping", label: "GST Comp." },
  { key: "net_other_support_service_charges", label: "Support Svc" },
  { key: "gst_on_net_other_support_service_charges", label: "GST on Svc" },
  { key: "tcs", label: "TCS" },
  { key: "tds", label: "TDS" },
  { key: "compensation", label: "Compensation" },
  { key: "claims", label: "Claims" },
  { key: "recovery", label: "Recovery" },
];

const statusStyle = (s) => {
  const k = (s || "").toLowerCase();
  if (k === "delivered") return STATUS.delivered;
  if (k === "return") return STATUS.return;
  if (k === "rto") return STATUS.rto;
  if (k === "exchange") return STATUS.exchange;
  if (k === "claim") return STATUS.claim;
  if (k === "shipped") return STATUS.shipped;
  return STATUS.other;
};

const n0 = (v) => Number(v || 0);
const moneyCell = (v) => (n0(v) === 0 ? "—" : fmt(n0(v)));

const PAYMENTS_PAGE = 100;

function SKUPaymentsPanel({ subject, range, label, base, cache, showSku }) {
  const key = `${range.date_from || ""}|${range.date_to || ""}`;
  const [data, setData] = useState(() => cache.get(key) || null);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [skuFilter, setSkuFilter] = useState("");
  const [limit, setLimit] = useState(PAYMENTS_PAGE);   // a parent can have thousands of orders: drawn a page at a time

  useEffect(() => {
    if (cache.has(key)) { setData(cache.get(key)); setError(""); return; }
    const ctrl = new AbortController();
    setData(null); setError("");
    const params = new URLSearchParams(subject);
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to) params.set("date_to", range.date_to);
    fetch(`${base}/profit/sku-orders/?${params}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { cache.set(key, d); setData(d); })
      .catch(e => { if (e.name !== "AbortError") setError(e.message || "Failed to load payments"); });
    return () => ctrl.abort();
  }, [JSON.stringify(subject), JSON.stringify(range)]); // eslint-disable-line
  useEffect(() => { setLimit(PAYMENTS_PAGE); }, [statusFilter, skuFilter, key]);

  const allOrders = data?.orders || [];
  const skuCounts = useMemo(() => {
    const c = {};
    for (const o of allOrders) c[o.sku] = (c[o.sku] || 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1]);
  }, [allOrders]);
  const orders = skuFilter ? allOrders.filter(o => o.sku === skuFilter) : allOrders;
  const statusCounts = useMemo(() => {
    const c = {};
    for (const o of orders) c[o.status] = (c[o.status] || 0) + 1;
    return c;
  }, [orders]);
  const shown = statusFilter === "all" ? orders : orders.filter(o => o.status === statusFilter);
  const visibleCols = useMemo(
    () => PAYMENT_COLS.filter(c => orders.some(o => o.payments.some(p => n0(p[c.key]) !== 0))),
    [orders]
  );

  if (error) return <Alert tone="bad">Couldn't load payments: {error}</Alert>;
  if (!data) return <Loading>Loading payments for {label}…</Loading>;
  if (allOrders.length === 0) {
    return <EmptyState compact icon="payments" title={`No settled orders for ${label}`} />;
  }

  const totSettle = shown.reduce((s, o) => s + n0(o.total_settlement), 0);
  const totCost = shown.reduce((s, o) => s + n0(o.final_purchase_cost), 0);
  const totNet = shown.reduce((s, o) => s + n0(o.net), 0);

  return (
    <Stack gap={14}>
      <Row justify="space-between" gap={12}>
        <FilterChips label="Outcome" value={statusFilter} onChange={setStatusFilter}
          options={[{ value: "all", label: "All", count: orders.length }, ...Object.entries(statusCounts).map(([s, n]) => ({ value: s, label: s, count: n, tone: statusStyle(s).tone }))]} />
        <span className="ui-muted" style={{ fontSize: 13 }}>
          Paid <b style={{ color: C.ink }}>{fmt(totSettle)}</b>, cost <b style={{ color: C.ink }}>{fmt(totCost)}</b>, net <Money value={totNet} />
        </span>
      </Row>

      {showSku && skuCounts.length > 1 && (
        <Select aria-label="SKU" value={skuFilter} onChange={e => setSkuFilter(e.target.value)} style={{ maxWidth: 360 }}>
          <option value="">All {skuCounts.length} SKUs, {allOrders.length} orders</option>
          {skuCounts.map(([k, n]) => <option key={k} value={k}>{k} ({n})</option>)}
        </Select>
      )}

      {shown.slice(0, limit).map(o => (
        <Card key={o.sub_order_no} pad={false}>
          <div className="ui-rowhead">
            <Code>{o.sub_order_no}</Code>
            {showSku && o.sku && <Chip onClick={() => setSkuFilter(o.sku)} title="Only this SKU">{o.sku}</Chip>}
            <Badge tone={statusStyle(o.status).tone}>{o.status}</Badge>
            <span className="ui-muted" style={{ flex: "1 1 220px" }}>
              Ordered {o.order_date || "—"}, qty {o.quantity}{o.size ? `, size ${o.size}` : ""}, {o.payments.length} payment row{o.payments.length === 1 ? "" : "s"}
            </span>
            <span className="ui-muted">
              Paid {fmt(n0(o.total_settlement))}
              {n0(o.final_purchase_cost) !== 0 && (
                <Tooltip title={`Item ${fmt(n0(o.purchase_cost))} + packaging ${fmt(n0(o.packaging_cost))} + GST ${fmt(n0(o.tax_cost))}`}>
                  <span>, cost {fmt(n0(o.final_purchase_cost))}</span>
                </Tooltip>
              )}
            </span>
            <Money value={n0(o.net)} />
          </div>
          <Table dense>
            <thead>
              <tr>
                <Th>Paid on</Th><Th>Status</Th><Th>Transaction</Th>
                {visibleCols.map(c => <Th key={c.key} num>{c.label}</Th>)}
                <Th num>Settlement</Th><Th>Note</Th>
              </tr>
            </thead>
            <tbody>
              {o.payments.map(p => (
                <tr key={p.id}>
                  <Td nowrap>{p.payment_date || "—"}</Td>
                  <Td nowrap>{p.live_order_status ? <StatusDot tone={statusStyle(p.live_order_status).tone}>{p.live_order_status}</StatusDot> : <span className="ui-muted">Adjustment</span>}</Td>
                  <Td muted>{p.transaction_id || "—"}</Td>
                  {visibleCols.map(c => <Td key={c.key} num tone={n0(p[c.key]) < 0 ? "bad" : undefined}>{moneyCell(p[c.key])}</Td>)}
                  <Td num><Money value={n0(p.final_settlement_amount)} /></Td>
                  <Td muted style={{ minWidth: 120 }}>{[p.recovery_reason, p.claims_reason, p.compensation_reason].filter(Boolean).join(", ") || "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ))}
      {shown.length > limit && (
        <Button onClick={() => setLimit(l => l + PAYMENTS_PAGE)} style={{ alignSelf: "center" }}>
          Show {Math.min(PAYMENTS_PAGE, shown.length - limit)} more ({limit} of {shown.length} shown)
        </Button>
      )}
    </Stack>
  );
}

// ── SKU Detail Modal ──────────────────────────────────────────────────────────
// sku: the SKU's row (null when a parent group is opened by itself); parent: {key, row}
// — every SKU under the same parent, merged — when it has one. The dialog shows either,
// and switches between the two.
function SKUDetailModal({ sku, parent, bizId, months, initialRange, initialMonth, initialScope, onOpenSku, onClose }) {
  // The SKU's own business (combined view: the row's), and only its figures —
  // /profit/sku/ works out one SKU (or one parent) instead of every SKU like /profit/ does.
  const base = bizId ? `/api/business/${bizId}` : API;
  const [scope, setScope] = useState(sku ? (initialScope || "sku") : "parent");
  const isParent = scope === "parent";
  const subject = isParent ? { parent: parent.key } : { sku: sku.sku_id };
  const title = isParent ? parent.key : sku.sku_id;
  const rangeKey = (r) => `${r?.date_from || ""}|${r?.date_to || ""}`;
  const cacheKey = (sc, r) => `${sc}#${rangeKey(r)}`;
  // Figures already read, per SKU-or-parent and period: the page's own rows need no
  // call at all, and anything looked at once isn't read again while the dialog is open.
  const periodCache = useRef(new Map([
    ...(sku ? [[cacheKey("sku", initialRange), sku]] : []),
    ...(parent ? [[cacheKey("parent", initialRange), parent.row]] : []),
  ]));
  const paymentsCache = useRef({ sku: new Map(), parent: new Map() });
  const [selMonth, setSelMonth] = useState(initialMonth);
  const [range, setRange] = useState(initialRange || {});
  const [label, setLabel] = useState(
    initialMonth == null ? "All time"
      : initialMonth === "custom" ? `${initialRange?.date_from} to ${initialRange?.date_to}`
        : fmtMonth(initialMonth)
  );
  const [activeTab, setActiveTab] = useState("overview");
  const [periodData, setPeriodData] = useState(() => periodCache.current.get(cacheKey(scope, initialRange)) || null);
  const [periodLoading, setPeriodLoading] = useState(false);
  const [periodError, setPeriodError] = useState("");
  const [monthlyBy, setMonthlyBy] = useState({ sku: null, parent: null });   // null: not read yet — read the first time Monthly History opens
  const monthly = monthlyBy[scope];
  const setMonthly = (v) => setMonthlyBy(m => ({ ...m, [scope]: v }));
  const [monthlyError, setMonthlyError] = useState("");

  useEffect(() => {
    const k = cacheKey(scope, range);
    setPeriodError("");
    if (periodCache.current.has(k)) { setPeriodData(periodCache.current.get(k)); setPeriodLoading(false); return; }
    // A month picked from history that's already been read: its row is there.
    const ym = range.date_from?.slice(0, 7);
    const fromHistory = monthly && ym && rangeKey(toRange(ym)) === rangeKey(range) ? monthly.find(m => m.month === ym) : null;
    if (fromHistory) { periodCache.current.set(k, fromHistory.raw); setPeriodData(fromHistory.raw); setPeriodLoading(false); return; }
    const ctrl = new AbortController();
    setPeriodLoading(true); setPeriodData(null);
    const params = new URLSearchParams(subject);
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to) params.set("date_to", range.date_to);
    fetch(`${base}/profit/sku/?${params}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { const row = d.row || {}; periodCache.current.set(k, row); setPeriodData(row); setPeriodLoading(false); })
      .catch(e => { if (e.name !== "AbortError") { setPeriodData({}); setPeriodError(e.message || "Failed"); setPeriodLoading(false); } });
    return () => ctrl.abort();
  }, [scope, rangeKey(range)]); // eslint-disable-line

  // Monthly History: read once, in one call, and only when that tab is opened.
  useEffect(() => {
    if (activeTab !== "history" || monthly) return;
    const ctrl = new AbortController();
    setMonthlyError("");
    fetch(`${base}/profit/sku/?${new URLSearchParams({ ...subject, months: 1 })}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => {
        const got = new Map((d.months || []).map(m => [m.month, m.row]));
        // Every month on file, as before — a month this SKU sold nothing in shows as empty.
        const all = [...new Set([...months, ...got.keys()])].sort();
        setMonthly(all.map(m => ({ month: m, raw: got.get(m) || {} })));
      })
      .catch(e => { if (e.name !== "AbortError") setMonthlyError(e.message || "Failed"); });
    return () => ctrl.abort();
  }, [activeTab, scope, monthly]); // eslint-disable-line
  const monthlyLoading = activeTab === "history" && !monthly && !monthlyError;

  // ── Derived ───────────────────────────────────────────────────────────────
  const d = periodData || {};
  const nDel = Number(d.delivered_count || 0);
  const nRet = Number(d.return_count || 0);
  const nRTO = Number(d.rto_count || 0);
  const nExchange = Number(d.exchange_count || 0);
  const nClaim = Number(d.claim_count || 0);
  const nOther = Number(d.other_count || 0);
  const nTotal = Number(d.order_count || 0) || (nDel + nRet + nRTO + nExchange + nClaim + nOther);
  const delQty = Number(d.delivered_quantity || 0);
  // Cost shown must be the ALL-IN cost the backend actually deducted
  // (item + packaging + GST). Using the raw item cost understated both this
  // column and the gross by exactly the packaging + GST.
  const delItemCost = Number(d.delivered_purchase_cost || 0);              // item × qty, ex-tax, ex-packaging
  const delCost = Number(d.delivered_final_purchase_cost ?? delItemCost);  // item + packaging + GST
  const delNet = Number(d.delivered_profit || 0);
  // Prefer the settlement the backend summed; fall back to profit + cost.
  const delGross = Number(d.delivered_total_settlement ?? (delNet + delCost));
  const retNet = Number(d.return_loss || 0);
  const rtoNet = Number(d.rto_loss || 0);
  const exchNet = Number(d.exchange_loss || 0); // fix: was exchange_net (always 0)
  const claimNet = Number(d.claim_loss || 0);
  const claimsRcv = Number(d.claims_total || 0);
  const otherNet = Number(d.other_net || 0);
  const nShipped = Number(d.shipped_count || 0);
  const shippedGross = Number(d.shipped_total_settlement || 0);
  const shippedCost = Number(d.shipped_final_purchase_cost ?? 0);
  const shippedProfit = Number(d.shipped_profit || 0);
  const pkgCost = Number(d.total_packaging_cost || 0);
  const taxCost = Number(d.total_tax_cost || 0);
  const totalNet = Number(d.net_profit || 0) || (delNet + retNet + rtoNet + exchNet + claimNet + otherNet);
  const unitCost = isParent ? 0 : Number(sku.one_unit_price || 0);
  const children = isParent ? (d.children || []) : [];
  const avgProfit = delQty > 0 ? delNet / delQty : null;

  const drPct = pct(nDel, nTotal);
  const retPct = pct(nRet, nTotal);
  const rtoPct = pct(nRTO, nTotal);
  const excPct = pct(nExchange, nTotal);
  const clmPct = pct(nClaim, nTotal);

  const statusPieData = [
    { id: 0, value: nDel, label: "Delivered", color: C.good },
    { id: 1, value: nRet, label: "Return", color: C.bad },
    { id: 2, value: nRTO, label: "RTO", color: C.warn },
    { id: 3, value: nExchange, label: "Exchange", color: C.info },
    { id: 4, value: nClaim, label: "Claim", color: C.brand },
    { id: 5, value: nOther, label: "Other", color: C.faint },
  ].filter(x => x.value > 0);

  const plBarData = [
    { s: "Delivered", v: delNet },
    { s: "Return", v: retNet },
    { s: "RTO", v: rtoNet },
    ...(nExchange > 0 ? [{ s: "Exchange", v: exchNet }] : []),
    ...(nClaim > 0 ? [{ s: "Claim", v: claimNet }] : []),
    ...(nOther > 0 ? [{ s: "Other", v: otherNet }] : []),
  ];

  const monthlyChartData = (monthly || []).map(({ month, raw }) => ({
    month: fmtShort(month),
    Delivered: Number(raw.delivered_profit || 0),
    Return: Math.abs(Number(raw.return_loss || 0)),
    RTO: Math.abs(Number(raw.rto_loss || 0)),
  }));

  const settlementRows = [
    { ...STATUS.delivered, count: nDel, qty: delQty, gross: delGross, cost: delCost > 0 ? -delCost : null, net: delNet, note: "Cost includes packaging and GST" },
    { ...STATUS.return, count: nRet, net: retNet, note: "Packaging already taken off" },
    { ...STATUS.rto, count: nRTO, net: rtoNet, note: "Packaging already taken off" },
    { ...STATUS.exchange, count: nExchange, net: exchNet, note: "Packaging taken off twice" },
    { ...STATUS.claim, count: nClaim, gross: claimsRcv || null, cost: claimsRcv ? -(claimsRcv - claimNet) : null, net: claimNet, note: claimsRcv > 0 ? `${fmt(claimsRcv)} received` : "Item cost taken off" },
    { ...STATUS.other, count: nOther, net: otherNet, note: "Cancelled or adjusted" },
    { ...STATUS.shipped, count: nShipped, gross: shippedGross || null, cost: shippedCost ? -shippedCost : null, net: shippedProfit, note: "On its way, so not in the total" },
  ].filter(r => r.count > 0);

  const handleMonthSelect = (m, r) => {
    setSelMonth(m); setRange(r || {});
    setLabel(m == null ? "All time" : m === "custom" ? `${r.date_from} to ${r.date_to}` : fmtMonth(m));
  };

  const TABS = [
    { key: "overview", label: "Overview" },
    { key: "settlement", label: "Settlement" },
    { key: "payments", label: "Payments", count: nTotal || undefined },
    { key: "charts", label: "Charts" },
    { key: "history", label: "By month" },
  ];

  return (
    <SkuReportModal onClose={onClose} title={<Code>{title}</Code>}
      desc={isParent
        ? `Parent: every SKU under it together${children.length ? `, ${children.length} SKU${children.length === 1 ? "" : "s"} with orders in ${label}` : ""}`
        : `Unit cost ${fmt(unitCost)}`}
      // One SKU, or its whole parent: the same tabs either way.
      scope={sku && parent && (
        <Segmented label="Show" value={scope} onChange={setScope} options={[{ value: "sku", label: "This SKU" }, { value: "parent", label: `Whole parent, ${parent.key}` }]} />
      )}
      period={<MonthChips months={months} month={selMonth} onSelect={handleMonthSelect} toRange={toRange} short={fmtShort} />}
      net={totalNet} label={label} loading={periodLoading} empty={nTotal === 0}
      error={periodError && <Alert tone="bad">Couldn't load {label}: {periodError}</Alert>}
      figures={[
        { label: "Orders", value: num(nTotal) },
        { label: "Delivered", value: `${drPct}%`, tone: rateTone(drPct) },
        { label: "Units delivered", value: num(delQty) },
        ...(avgProfit != null ? [{ label: "Profit a piece", value: <Money value={avgProfit} /> }] : []),
      ]}
      tabs={TABS} tab={activeTab} onTab={setActiveTab}>

      {activeTab === "overview" && (
        <>
          <Card title="How the orders ended" desc={`${num(nTotal)} settled`}>
            <Rates rows={[
              { label: "Delivered", pct: drPct, count: nDel, tone: "good" },
              { label: "Return", pct: retPct, count: nRet, tone: "bad" },
              { label: "RTO", pct: rtoPct, count: nRTO, tone: "warn" },
              nExchange > 0 && { label: "Exchange", pct: excPct, count: nExchange, tone: "info" },
              nClaim > 0 && { label: "Claim", pct: clmPct, count: nClaim, tone: "brand" },
            ].filter(Boolean)} />
          </Card>
          <StatGrid>
            <Stat label="Packaging" value={fmt(pkgCost)} sub="Already inside the cost" />
            <Stat label="GST on items" value={fmt(taxCost)} sub="Already inside the cost" />
          </StatGrid>
          {isParent && children.length > 0 && (
            <Card pad={false} title={`SKUs in this parent, ${label}`} desc={`What each SKU adds to the figures above${onOpenSku ? ". Click one to open it on its own" : ""}.`}>
              <Table dense>
                <thead>
                  <tr>
                    <Th>SKU</Th><Th num>Orders</Th><Th num>Delivered</Th><Th num>Returned</Th><Th num>RTO</Th><Th num>Delivery</Th><Th num>Units</Th><Th num>A piece</Th><Th num>Share</Th><Th num>Net profit</Th>
                  </tr>
                </thead>
                <tbody>
                  {children.map(c => {
                    const net = Number(c.net_profit || 0);
                    const orders = Number(c.order_count || 0);
                    const units = Number(c.delivered_quantity || 0);
                    const share = totalNet ? (net / Math.abs(totalNet)) * 100 : 0;
                    return (
                      <tr key={c.sku_id} onClick={onOpenSku ? () => onOpenSku(c.sku_id) : undefined} style={{ cursor: onOpenSku ? "pointer" : "default" }}>
                        <Td><Code>{c.sku_id}</Code></Td>
                        <Td num>{orders}</Td>
                        <Td num>{c.delivered_count || "—"}</Td>
                        <Td num>{c.return_count || "—"}</Td>
                        <Td num>{c.rto_count || "—"}</Td>
                        <Td num>{pct(Number(c.delivered_count || 0), orders)}%</Td>
                        <Td num>{units || "—"}</Td>
                        <Td num>{units ? fmt(Number(c.delivered_profit || 0) / units) : "—"}</Td>
                        <Td num>{totalNet ? `${share.toFixed(0)}%` : "—"}</Td>
                        <Td num><Money value={net} /></Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </Card>
          )}
        </>
      )}

      {activeTab === "settlement" && (
        <Card pad={false} title="Settlement by outcome" desc={label}>
          <Table>
            <thead>
              <tr><Th>Outcome</Th><Th num>Orders</Th><Th num>Units</Th><Th num>Paid by Meesho</Th><Th num>Cost</Th><Th num>Net profit</Th></tr>
            </thead>
            <tbody>
              {settlementRows.map(row => (
                <tr key={row.label}>
                  <Td><StatusDot tone={row.tone}>{row.label}</StatusDot><div className="ui-muted" style={{ fontSize: 12 }}>{row.note}</div></Td>
                  <Td num>{num(row.count)}</Td>
                  <Td num>{row.qty ?? "—"}</Td>
                  <Td num>{row.gross ? fmt(row.gross) : "—"}</Td>
                  <Td num>{row.cost ? fmt(Math.abs(row.cost)) : "—"}</Td>
                  <Td num><Money value={row.net} /></Td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <Td strong>Total</Td>
                <Td num strong>{num(nTotal)}</Td>
                <Td num strong>{delQty > 0 ? delQty : "—"}</Td>
                <Td num strong>{delGross > 0 ? fmt(delGross) : "—"}</Td>
                <Td num strong>{delCost > 0 ? fmt(delCost) : "—"}</Td>
                <Td num strong><Money value={totalNet} /></Td>
              </tr>
            </tfoot>
          </Table>
        </Card>
      )}

      {activeTab === "payments" && (
        <SKUPaymentsPanel key={scope} subject={subject} range={range} label={label} base={base}
          cache={paymentsCache.current[scope]} showSku={isParent} />
      )}

      {activeTab === "charts" && (
        <Grid min={300}>
          <Card title="How the orders ended" desc={`${num(nTotal)} orders`}>
            <AppPieChart data={statusPieData} height={220} valueFormatter={(v) => v} showLegend />
          </Card>
          <Card title="Net profit by outcome">
            <AppBarChart dataset={plBarData} indexKey="s" series={[{ dataKey: "v", label: "Net profit" }]} diverging valueFormatter={fmt} height={230} />
          </Card>
        </Grid>
      )}

      {activeTab === "history" && (monthlyError ? (
        <Alert tone="bad" actions={<Button size="sm" onClick={() => { setMonthlyError(""); setMonthly(null); }}>Try again</Button>}>
          Couldn't load the monthly history: {monthlyError}
        </Alert>
      ) : monthlyLoading ? <Loading /> : (
        <>
          <Card title="Month by month, all time" desc="Profit from deliveries against what returns and RTO cost.">
            <AppBarChart dataset={monthlyChartData} indexKey="month" valueFormatter={fmt} height={240}
              series={[
                { dataKey: "Delivered", label: "Deliveries", color: C.good },
                { dataKey: "Return", label: "Returns", color: C.bad },
                { dataKey: "RTO", label: "RTO", color: C.warn },
              ]} />
          </Card>
          <Card pad={false}>
            <Table dense minWidth={980}>
              <thead>
                <tr>
                  <Th>Month</Th><Th num>Delivered</Th><Th num>Returned</Th><Th num>RTO</Th><Th num>Claims</Th><Th num>From deliveries</Th><Th num>Returns</Th><Th num>RTO</Th><Th num>Exchanges</Th><Th num>Claims</Th><Th num>Packaging</Th><Th num>Net profit</Th>
                </tr>
              </thead>
              <tbody>
                {(monthly || []).map(({ month, raw }) => {
                  const mNet = Number(raw.net_profit || 0);
                  const parts = [raw.delivered_profit, raw.return_loss, raw.rto_loss, raw.exchange_loss, raw.claim_loss].map((v) => Number(v || 0));
                  const mPkg = Number(raw.total_packaging_cost || 0);     // already inside the deliveries figure
                  const sum = parts.reduce((x, y) => x + y, 0);
                  return (
                    <tr key={month}>
                      <Td strong nowrap>{fmtShort(month)}</Td>
                      <Td num>{raw.delivered_count || "—"}</Td>
                      <Td num>{raw.return_count || "—"}</Td>
                      <Td num>{raw.rto_count || "—"}</Td>
                      <Td num>{raw.claim_count || "—"}</Td>
                      {parts.map((v, i) => <Td key={i} num><Money value={v || null} strong={false} /></Td>)}
                      <Td num muted>{mPkg > 0 ? fmt(mPkg) : "—"}</Td>
                      <Td num>
                        <Money value={mNet} />
                        {Math.abs(sum - mNet) > 0.5 && (
                          <Tooltip title={`The parts add up to ${fmt(sum)}, the server says ${fmt(mNet)}`}><span><Badge tone="bad">Doesn't add up</Badge></span></Tooltip>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </Card>
        </>
      ))}
    </SkuReportModal>
  );
}

// ── Low Margin Panel ──────────────────────────────────────────────────────────
const THRESHOLDS = [20, 30, 40, 50, 100];

function LowMarginPanel({ rows, threshold, setThreshold, onRowClick }) {
  const totalProfit = rows.reduce((a, s) => a + (s.delivered_profit || 0), 0);
  const totalQty = rows.reduce((a, s) => a + (s.delivered_quantity || 0), 0);
  const totalNetPL = rows.reduce((a, s) => a + s.net_profit, 0);

  return (
    <Card pad={false} title="Low margin" desc="SKUs that earn less than this on each piece delivered."
      actions={<Segmented label="Less than" value={threshold} onChange={setThreshold} options={THRESHOLDS.map(t => ({ value: t, label: `₹${t}` }))} />}>
      <StatGrid className="ui-stats--in">
        <Stat label={`SKUs under ₹${threshold} a piece`} value={num(rows.length)} />
        <Stat label="Units delivered" value={num(totalQty)} />
        <Stat label="Profit from deliveries" value={<Money value={totalProfit} />} />
        <Stat label="Net profit, returns included" value={<Money value={totalNetPL} />} />
      </StatGrid>
      {rows.length === 0 ? <EmptyState icon="checkCircle" title="Nothing here">Every SKU earns at least ₹{threshold} a piece.</EmptyState> : (
        <Table minWidth={820}>
          <thead>
            <tr><Th>SKU</Th><Th num>Unit cost</Th><Th num>Paid a piece</Th><Th num>Profit a piece</Th><Th num>Units</Th><Th num>From deliveries</Th><Th num>Came back</Th><Th num>Net profit</Th></tr>
          </thead>
          <tbody>
            {rows.map(s => {
              const avg = s.avg_profit_per_piece;
              const nDel = Number(s.delivered_count || 0);
              const back = Number(s.return_count || 0) + Number(s.rto_count || 0);
              const backPct = pct(back, nDel + back);
              const share = avg / threshold;
              return (
                <tr key={s.id ?? s.sku_id} onClick={() => onRowClick(s)} style={{ cursor: "pointer" }}>
                  <Td><Code>{s.sku_id}</Code><div className="ui-muted" style={{ fontSize: 12, marginTop: 3 }}>{num(nDel)} delivered</div></Td>
                  <Td num>{fmt(Number(s.one_unit_price || 0))}</Td>
                  <Td num>{s.avg_settlement_per_piece != null ? fmt(s.avg_settlement_per_piece) : "—"}</Td>
                  <Td num strong tone={share < 0.4 ? "bad" : share < 0.7 ? "warn" : undefined}>{fmt(avg)}<div className="ui-muted" style={{ fontSize: 12, fontWeight: 400 }}>₹{(threshold - avg).toFixed(0)} under</div></Td>
                  <Td num>{num(Number(s.delivered_quantity || 0))}</Td>
                  <Td num><Money value={Number(s.delivered_profit || 0)} strong={false} /></Td>
                  <Td num tone={backPct > 30 ? "bad" : backPct > 15 ? "warn" : undefined}>{backPct}%<div className="ui-muted" style={{ fontSize: 12 }}>{back} orders</div></Td>
                  <Td num><Money value={s.net_profit} /></Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

// ── Missing SKUs panel ───────────────────────────────────────────────────────
function AddPriceDialog({ skuId, onClose, onSaved }) {
  const [form, setForm] = useState({ item_price: "", packaging_cost: "", tax_percent: "", final_price: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const computedFinal = (() => {
    const ip = parseFloat(form.item_price) || 0;
    const pc = parseFloat(form.packaging_cost) || 0;
    const tax = parseFloat(form.tax_percent) || 0;
    if (!ip) return "";
    return (ip * (1 + tax / 100) + pc).toFixed(2);
  })();

  const field = (k, label, required, type = "number", unit = "₹") => (
    <Field key={k} label={`${label} (${unit})`} required={required}><Input type={type} value={form[k]} required={required} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} /></Field>
  );

  const handleSave = async () => {
    if (!form.item_price) { setErr("Item price is required."); return; }
    setSaving(true); setErr("");
    const payload = {
      sku_id: skuId,
      item_price: form.item_price || null,
      packaging_cost: form.packaging_cost || null,
      tax_percent: form.tax_percent || null,
      final_price: form.final_price || computedFinal || null,
    };
    const r = await fetch(`${API}/final-prices/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSaving(false);
    if (r.ok) { onSaved(skuId); }
    else { const d = await r.json(); setErr(d.detail || d.sku_id?.[0] || "Save failed"); }
  };

  return (
    <Modal open onClose={onClose} title="Add a price" desc={<Code>{skuId}</Code>} size="sm"
        footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={handleSave} disabled={saving}>
          {saving ? "Saving…" : "Save price"}
        </Button></>}>
<div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
        {err && <Alert tone="bad">{err}</Alert>}
        {field("item_price", "Purchase price", true)}
        {field("packaging_cost", "Packaging", false)}
        {field("tax_percent", "Tax", false, "number", "%")}
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {field("final_price", "Final price", false)}
          {computedFinal && (
            <Tooltip title="Auto-calculated from item price + tax + packaging">
              <Button size="sm" onClick={() => setForm(f => ({ ...f, final_price: computedFinal }))}>
                Use {computedFinal}
              </Button>
            </Tooltip>
          )}
        </div>
        <div style={{ fontSize: 11, color: C.faint }}>
          Final price = item × (1 + tax%) + packaging. It can be changed by hand.
        </div>
      </div>
      </Modal>
  );
}

function LinkToParentDialog({ skuId, onClose, onSaved }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [selected, setSelected] = useState(null);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const timerRef = useRef(null);

  const doSearch = useCallback(async (q) => {
    if (!q || q.length < 1) { setResults([]); return; }
    setSearching(true);
    const r = await fetch(`${API}/parent-prices/?search=${encodeURIComponent(q)}`);
    if (r.ok) {
      const d = await r.json();
      setResults(d.results || []);
    }
    setSearching(false);
  }, []);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => doSearch(search), 300);
    return () => clearTimeout(timerRef.current);
  }, [search, doSearch]);

  const handleSave = async () => {
    if (!selected) { setErr("Please select a parent."); return; }
    setSaving(true); setErr("");
    const payload = {
      sku_id: skuId,
      parent: selected.item_id,
      item_price: selected.item_price,
      packaging_cost: selected.packaging_cost,
      tax_percent: selected.tax_percent,
      final_price: selected.final_price,
    };
    const r = await fetch(`${API}/final-prices/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSaving(false);
    if (r.ok) { onSaved(skuId); }
    else { const d = await r.json(); setErr(d.detail || d.sku_id?.[0] || "Link failed"); }
  };

  return (
    <Modal open onClose={onClose} title="Link to a parent" desc={<Code>{skuId}</Code>} size="md"
        footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={handleSave} disabled={saving || !selected}>
          {saving ? "Linking…" : "Link to parent"}
        </Button></>}>
<div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
        {err && <Alert tone="bad">{err}</Alert>}
        <div style={{ fontSize: 12, color: C.muted }}>
          The SKU will inherit all pricing from the selected parent (item price, tax, packaging, final price). Future parent price changes will update this SKU automatically.
        </div>
        <Field label="Search parent ID"><Input value={search} placeholder="e.g. PARENT-123" onChange={e => setSearch(e.target.value)} /></Field>
        {searching && <Spinner />}

        {/* Results list */}
        {results.length > 0 && (
          <div style={{ border: `1px solid ${C.line}`, borderRadius: R.md, overflow: "hidden" }}>
            {results.map(p => (
              <div key={p.item_id} onClick={() => setSelected(p)} style={{ paddingInline: "14px", paddingBlock: "10px", cursor: "pointer", background: selected?.item_id === p.item_id ? C.infoSoft : C.surface, borderLeft: `3px solid ${selected?.item_id === p.item_id ? C.info : "transparent"}`, borderBottom: `1px solid ${C.line}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink }}>
                    {p.item_id}
                  </div>
                  <div style={{ display: "flex", gap: "10px", fontSize: 12, color: C.muted }}>
                    {p.item_price != null && <span>Cost: <strong>₹{p.item_price}</strong></span>}
                    {p.final_price != null && <span>MSP: <strong>₹{p.final_price}</strong></span>}
                    {p.tax_percent != null && <span>Tax: <strong>{p.tax_percent}%</strong></span>}
                    {p.packaging_cost != null && <span>Pkg: <strong>₹{p.packaging_cost}</strong></span>}
                  </div>
                </div>
                {p.sku_ids?.length > 0 && (
                  <div style={{ fontSize: 11, color: C.faint, marginTop: "3px" }}>
                    {p.sku_ids.length} SKU{p.sku_ids.length > 1 ? "s" : ""} linked: {p.sku_ids.slice(0, 3).join(", ")}{p.sku_ids.length > 3 ? ` +${p.sku_ids.length - 3} more` : ""}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {search.length > 0 && !searching && results.length === 0 && (
          <div style={{ fontSize: 12, color: C.faint, textAlign: "center", paddingBlock: "10px" }}>No parents found for "{search}"</div>
        )}

        {selected && (
          <Alert tone="good">
            Selected: <strong>{selected.item_id}</strong>. Its pricing is copied.
          </Alert>
        )}
      </div>
      </Modal>
  );
}

// ── Parent-level Meesho stock update ─────────────────────────────────────────
// "Stop selling this whole product, now." A parent SKU is listed on Meesho as
// several catalogs/variations, each its own line in Meesho's bulk inventory
// template keyed by catalog + product + variation id — identifiers nobody can
// retype without error. This builds that sheet for every SKU under one parent,
// with one stock number applied across all of them: 0 to take it off sale, or a
// real quantity to put it back.
//
// The SKU list comes from the server (every child on file), NOT from the rows on
// screen — the analysis table is date-filtered, and a SKU with no sales in the
// chosen window is exactly the one you still need in the sheet when pulling a
// product.
function StockUpdateDialog({ parentId, onClose, notify }) {
  const [plan, setPlan] = useState(null);
  const [loadErr, setLoadErr] = useState("");
  const [mode, setMode] = useState("zero"); // "zero" | "qty"
  const [qty, setQty] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    setPlan(null); setLoadErr("");
    fetch(`${API}/meesho-inventory/stock-sheet/preview/?parent_id=${encodeURIComponent(parentId)}`,
      { signal: ctrl.signal })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.detail || d.error || `Could not load (${r.status}).`);
        return d;
      })
      .then(setPlan)
      .catch((e) => { if (e.name !== "AbortError") setLoadErr(e.message); });
    return () => ctrl.abort();
  }, [parentId]);

  const stockCount = mode === "zero" ? 0 : qty;
  const ready = plan ? plan.rows_ready > 0 : false;

  const download = async () => {
    if (mode === "qty" && !String(qty).trim()) { setErr("Enter a quantity."); return; }
    setBusy(true); setErr("");
    try {
      const r = await fetch(`${API}/meesho-inventory/stock-sheet/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parent_id: parentId, stock_count: stockCount }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setErr(d.error || d.detail || `Could not build the sheet (${r.status}).`);
        return;
      }
      const written = r.headers.get("X-Rows-Written");
      const skus = r.headers.get("X-Skus-Written");
      const missing = Number(r.headers.get("X-Skus-Missing") || 0);
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${Number(stockCount) === 0 ? "stop" : `stock${stockCount}`}_${parentId.replace(/[^A-Za-z0-9._-]+/g, "_")}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      notify?.(
        `Sheet ready: ${written} ${written === 1 ? "line" : "lines"} across ${skus} ${skus === 1 ? "SKU" : "SKUs"}` +
        (missing ? `, ${missing} left out (not in the Meesho inventory on file).` : ".")
      );
      onClose();
    } catch {
      setErr("Couldn't build the sheet. Check your connection.");
    } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title="Meesho stock" desc={<>Every SKU under <Code>{parentId}</Code></>} size="md"
        footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={download} disabled={busy || !ready}>
          {busy ? "Building…" : Number(stockCount) === 0 ? "Download stop-sale sheet" : "Download stock sheet"}
        </Button></>}>
<div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
        {loadErr && <Alert tone="bad">{loadErr}</Alert>}
        {err && <Alert tone="bad">{err}</Alert>}

        {!plan && !loadErr && (
          <div style={{ display: "flex", alignItems: "center", gap: 12, paddingBlock: 16 }}>
            <Spinner size={18} />
            <div style={{ fontSize: 13, color: C.faint }}>Looking up this parent's SKUs…</div>
          </div>
        )}

        {plan && (
          <>
            <StatGrid>
              <Stat label="SKUs under it" value={num(plan.sku_count)} />
              <Stat label="Lines in the sheet" value={num(plan.rows_ready)} />
              {plan.missing?.length > 0 && <Stat label="Not on Meesho's file" value={num(plan.missing.length)} tone="warn" />}
            </StatGrid>

            {plan.rows_ready > plan.sku_count && (
              <div style={{ fontSize: 12, color: C.faint }}>
                More lines than SKUs because Meesho lists some of these under more than one
                variation. Each is its own line in the template.
              </div>
            )}

            {!ready && (
              <Alert tone="warn">
                None of this parent's SKUs are in the Meesho inventory on file. Upload the
                inventory sheet on the <b>Meesho Stock</b> tab first, then come back.
              </Alert>
            )}

            {plan.missing?.length > 0 && ready && (
              <Alert tone="warn">
                Left out of the sheet (no Meesho catalog row on file):{" "}
                <span style={{ fontFamily: MONO }}>{plan.missing.join(", ")}</span>
              </Alert>
            )}

            {/* What to set */}
            <div>
              <Row>
                <span className="ui-label">Set stock to</span>
                <Segmented label="Set stock to" value={mode} onChange={setMode} options={[{ value: "zero", label: "0, stop selling" }, { value: "qty", label: "A quantity" }]} />
                {mode === "qty" && (
                  <Input type="number" value={qty} placeholder="e.g. 50" autoFocus onKeyDown={(e) => { if (e.key === "Enter" && ready) download(); }} min={0} step={1} onChange={(e) => setQty(e.target.value)} style={{ width: 130 }} />
                )}
              </Row>
            </div>

            <div style={{ fontSize: 12, color: C.faint }}>
              {mode === "zero"
                ? "Every line gets YOUR STOCK COUNT = 0, which is how Meesho takes a product off sale."
                : "Every line gets the same quantity. This is the stock each variation is set to, not an amount added."}
              {" "}Download, then upload the file on Meesho's bulk inventory page. Nothing is sent to Meesho from here.
            </div>

            {/* What is in the sheet */}
            {ready && (
              <Table dense maxHeight={240}>
                  <thead>
                    <tr>
                      <Th>SKU</Th>
                      <Th>Catalog ID</Th>
                      <Th>Variation</Th>
                      <Th num>Now</Th>
                      <Th num>After</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.matched.flatMap((m) =>
                      m.variations.map((v, i) => (
                        <tr key={`${m.sku_id}-${v.catalog_id}-${v.variation_id}-${i}`}>
                          <Td style={{ fontFamily: MONO }}>
                            {i === 0 ? m.sku_id : ""}
                          </Td>
                          <Td style={{ fontFamily: MONO }}>{v.catalog_id}</Td>
                          <Td>{v.variation}</Td>
                          <Td num muted style={{ fontFamily: MONO }}>
                            {v.system_stock_count}
                          </Td>
                          <Td num strong tone={Number(stockCount) === 0 ? "bad" : "good"} style={{ fontFamily: MONO }}>
                            {mode === "qty" && !String(qty).trim() ? "—" : Number(stockCount)}
                          </Td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </Table>
            )}
          </>
        )}
      </div>
      </Modal>
  );
}

function MissingSkuPanel({ missingSkus, ordersCount, onResolved }) {
  const [open, setOpen] = useState(true);
  const [resolved, setResolved] = useState(new Set());
  const [addDialog, setAddDialog] = useState(null); // skuId
  const [linkDialog, setLinkDialog] = useState(null); // skuId

  if (!missingSkus?.length) return null;
  const pending = missingSkus.filter(s => !resolved.has(s));
  if (pending.length === 0) return null;

  const handleSaved = (skuId) => {
    setResolved(prev => new Set([...prev, skuId]));
    setAddDialog(null);
    setLinkDialog(null);
    onResolved?.();
  };

  return (
    <>
      {addDialog && <AddPriceDialog skuId={addDialog} onClose={() => setAddDialog(null)} onSaved={handleSaved} />}
      {linkDialog && <LinkToParentDialog skuId={linkDialog} onClose={() => setLinkDialog(null)} onSaved={handleSaved} />}

      <Alert tone="warn" title={`${pending.length} SKU${pending.length > 1 ? "s" : ""} with no unit price`}
        actions={<Button size="sm" onClick={() => setOpen(o => !o)} iconRight={open ? "up" : "down"}>{open ? "Hide" : "Show"}</Button>}>
        {num(ordersCount)} order{ordersCount !== 1 ? "s are" : " is"} left out of profit until they have one. Add a price, or link the SKU to a parent.
        {open && (
          <div className="ui-pricelist">
            {pending.map(sku => (
              <div key={sku}>
                {sku ? <Code>{sku}</Code> : <span className="ui-muted">Orders with no SKU</span>}
                <Row gap={6}>
                  <Button size="sm" icon="add" onClick={() => setAddDialog(sku)}>Add price</Button>
                  <Button size="sm" icon="link" onClick={() => setLinkDialog(sku)}>Link to a parent</Button>
                </Row>
              </div>
            ))}
          </div>
        )}
      </Alert>
    </>
  );
}

// ── Main tab ──────────────────────────────────────────────────────────────────
function MeeshoSKUAnalysisTab() {
  const { range, label, months, mode: globalMode, selectedMonth: globalMonth } = useDateFilter();
  const { businesses, activeBusinessId } = useBusiness();
  const combined = useCombinedView();
  const combinedIds = combined.active ? combined.selectedIds : null;
  const [allData, setAllData] = useState([]);
  const [pauseAsk, setPauseAsk] = useState(null);      // {row, pause, bizId, bizName} — the confirm dialog
  const [profitSummary, setProfitSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState("all");
  const [sel, setSel] = useState(null);                 // {sku, parent, scope} — the detail dialog
  const [marginThreshold, setMarginThreshold] = useState(50);
  const [reloadTick, setReloadTick] = useState(0);
  const [groupBy, setGroupBy] = useState("sku"); // "sku" | "parent"
  const [drillParent, setDrillParent] = useState(null); // parent key while looking at one group's children
  const [stockParent, setStockParent] = useState(null); // parent whose Meesho stock sheet is being built

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true); setProfitSummary(null); setAllData([]);
    const params = new URLSearchParams();
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to) params.set("date_to", range.date_to);
    // Combined mode: fan out to every ticked business and merge (see
    // lib/combinedMerge.js) — sku_wise_profit is merged as "identity-keyed",
    // so the same SKU code in two different businesses stays two rows, each
    // tagged with which business it's from, never summed into one.
    const urls = combinedIds
      ? combinedIds.map((id) => `/api/business/${id}/profit/?${params}`)
      : [`${API}/profit/?${params}`];
    Promise.all(urls.map((u) => fetch(u, { signal: ctrl.signal }).then((r) => r.json())))
      .then(profits => {
        const bizList = combinedIds ? combinedIds.map((id) => businesses.find((b) => b.id === id)) : null;
        const d = combinedIds ? mergeProfitResponses(profits, bizList) : profits[0];
        setProfitSummary(d);
        const raw = d.sku_wise_profit || {};
        const prepared = Object.keys(raw)
          .filter(key => (raw[key]._sku_id ?? key) !== "__unattributed__")
          .map(key => {
            const skuRaw = raw[key];
            const delPft = Number(skuRaw.delivered_profit || 0);
            const delQty = Number(skuRaw.delivered_quantity || 0);
            // Same reasoning as the detail view: settlement = profit + the
            // all-in cost that was deducted, not just the raw item cost.
            const delCost = Number(skuRaw.delivered_final_purchase_cost ?? skuRaw.delivered_purchase_cost ?? 0);
            const avg_profit_per_piece = delQty > 0 ? delPft / delQty : null;
            const avg_settlement_per_piece = delQty > 0 ? (delPft + delCost) / delQty : null;
            return {
              // id stays unique even when two businesses share a SKU code —
              // `key` is already business-qualified for combined mode (see
              // mergeBusinessJson's identity-keyed merge); sku_id is just the
              // clean value shown on screen.
              id: key, sku_id: skuRaw._sku_id ?? key, ...skuRaw,
              business: skuRaw._business,
              net_profit: Number(skuRaw.net_profit ?? (delPft + Number(skuRaw.return_loss || 0) + Number(skuRaw.rto_loss || 0) + Number(skuRaw.exchange_loss || 0) + Number(skuRaw.claim_loss || 0))),
              avg_profit_per_piece,
              avg_settlement_per_piece,
            };
          }).sort((a, b) => b.net_profit - a.net_profit);
        setAllData(prepared); setLoading(false);
      })
      .catch(e => { if (e.name !== "AbortError") setLoading(false); });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(range), reloadTick, combinedIds?.join(",")]);

  // Rolls every child SKU under its parent's item_id (or, for a SKU with no
  // parent on file, under itself — a "group of one" rather than a special
  // ungrouped bucket, so every row still shows up somewhere). Numeric fields
  // are summed generically — the backend's per-status buckets (delivered/
  // return/rto/claim/exchange × count/quantity/cost/…) are too numerous and
  // too likely to change to hand-list here — the two per-unit averages are
  // recomputed from the summed totals afterward instead of being summed
  // themselves, since averaging averages would be meaningless.
  const groupedData = useMemo(() => {
    const groups = {};
    for (const row of allData) {
      // Combined mode: two businesses can legitimately name a parent the
      // same thing, so the grouping key (not the displayed name) carries the
      // business too — otherwise their SKUs would wrongly merge into one group.
      const displayKey = row.parent_item_id || row.sku_id;
      const key = row.business ? `${row.business}::${displayKey}` : displayKey;
      if (!groups[key]) {
        groups[key] = { id: key, sku_id: displayKey, parent_item_id: row.parent_item_id || null, business: row.business,
                        _business_id: row._business_id, is_group: true, child_count: 0, _children: [] };
      }
      const g = groups[key];
      g.child_count += 1;
      g._children.push(row.sku_id);
      for (const [field, value] of Object.entries(row)) {
        if (typeof value === "number" && field !== "avg_profit_per_piece" && field !== "avg_settlement_per_piece" && field !== "_business_id") {
          g[field] = (g[field] || 0) + value;
        }
      }
    }
    return Object.values(groups).map((g) => {
      const qty = Number(g.delivered_quantity || 0);
      const pft = Number(g.delivered_profit || 0);
      const cost = Number(g.delivered_final_purchase_cost ?? g.delivered_purchase_cost ?? 0);
      return {
        ...g,
        avg_profit_per_piece: qty > 0 ? pft / qty : null,
        avg_settlement_per_piece: qty > 0 ? (pft + cost) / qty : null,
      };
    }).sort((a, b) => b.net_profit - a.net_profit);
  }, [allData]);

  // Which business each row is from (combined view tags it; otherwise the one on screen), and whether it's paused there.
  const pauseIds = combinedIds || (activeBusinessId ? [activeBusinessId] : []);
  const skuPauses = useSkuPauses(pauseIds, reloadTick);
  const bizOf = (row) => row._business_id || activeBusinessId;
  const pauses = {
    can: skuPauses.can,
    state: (row) => {
      const b = bizOf(row);
      const info = skuPauses.skus.get(`${b}::${String(row.sku_id).toLowerCase()}`);
      const byParent = !info && row.parent_item_id ? skuPauses.parents.has(`${b}::${String(row.parent_item_id).toLowerCase()}`) : false;
      return { paused: !!info || byParent, byParent: byParent && !info, info };
    },
    ask: (row, pause) => setPauseAsk({ row, pause, bizId: bizOf(row),
      bizName: row.business || businesses.find((b) => b.id === bizOf(row))?.name || "" }),
  };

  // A parent's merged row (as the page shows it), with each SKU's own figures in it.
  const sameGroup = (r, key, business) => (r.parent_item_id || r.sku_id) === key && (r.business || null) === (business || null);
  const parentOf = (key, business) => {
    const row = groupedData.find(g => sameGroup(g, key, business));
    if (!row?.parent_item_id) return null;
    const children = allData.filter(r => sameGroup(r, key, business)).sort((a, b) => b.net_profit - a.net_profit);
    return { key, row: { ...row, children } };
  };
  const setSelSKU = (row) => setSel(row ? { sku: row, parent: row.parent_item_id ? parentOf(row.parent_item_id, row.business) : null, scope: "sku" } : null);
  const openParent = (key, business) => {
    const parent = parentOf(key, business);
    if (parent) { setSel({ sku: null, parent, scope: "parent" }); return; }
    const one = allData.find(r => sameGroup(r, key, business));     // a SKU with no parent: a group of one
    if (one) setSelSKU(one);
  };
  const openSkuOf = (business) => (skuId) => {
    const row = allData.find(r => String(r.sku_id).toLowerCase() === String(skuId).toLowerCase() && (r.business || null) === (business || null));
    if (row) setSelSKU(row);
  };

  const activeData = groupBy === "parent" ? groupedData : allData;
  // Matched on business too (when set) — in combined mode two businesses can
  // name a parent the same thing, and drilling into one must not pull in the
  // other's children.
  const drillRows = drillParent
    ? allData.filter(s => (s.parent_item_id || s.sku_id) === drillParent.key && (s.business || null) === (drillParent.business || null))
    : null;

  const profitRows = activeData.filter(s => s.net_profit > 0);
  const lossRows = activeData.filter(s => s.net_profit < 0).reverse();
  const lowMarginRows = activeData
    .filter(s => s.avg_profit_per_piece !== null && s.avg_profit_per_piece < marginThreshold && (s.delivered_quantity || 0) > 0)
    .sort((a, b) => a.avg_profit_per_piece - b.avg_profit_per_piece);

  const pausedRows = groupBy === "parent" ? [] : allData.filter((s) => pauses.state(s).paused);
  const viewData = view === "profit" ? profitRows : view === "loss" ? lossRows : view === "low-margin" ? lowMarginRows : view === "paused" ? pausedRows : activeData;
  const chartData = [...activeData].sort((a, b) => Math.abs(b.net_profit) - Math.abs(a.net_profit)).slice(0, 12);

  const VIEWS = [
    { id: "all", label: "All", count: activeData.length },
    { id: "profit", label: "In profit", count: profitRows.length, tone: "good" },
    { id: "loss", label: "In loss", count: lossRows.length, tone: "bad" },
    { id: "low-margin", label: "Low margin", count: lowMarginRows.length, tone: "warn" },
    groupBy !== "parent" && skuPauses.loaded && { id: "paused", label: "Paused", count: pausedRows.length, tone: "neutral" },
  ];
  const listTitle = { all: "All", profit: "In profit", loss: "In loss", paused: "Paused" }[view];

  return (
    <Stack gap={16}>
      <SkuPauseDialog ask={pauseAsk} label={label} onClose={() => setPauseAsk(null)}
        onDone={() => { setPauseAsk(null); skuPauses.reload(); }} />

      {!loading && (
        <MissingSkuPanel
          missingSkus={profitSummary?.missing_sku}
          ordersCount={profitSummary?.orders_missing_sku ?? 0}
          onResolved={() => setReloadTick(t => t + 1)}
 />
      )}

      {!loading && (profitSummary?.orders_missing_price ?? 0) > 0 && (() => {
        const left = profitSummary.excluded_no_unit_price || {};
        return (
          <Alert tone="warn" title={`${num(profitSummary.orders_missing_price)} orders left out of profit: no unit price`}>
            Their item had no price (or ₹0) on the day of the order. At ₹0 the whole payout, {fmt(Number(left.settlement ?? 0))}, would
            read as profit, so they stay out of every figure here until a price is added on SKU Pricing.
            {(left.zero_price_skus?.length ?? 0) > 0 && <> Priced at ₹0: <b>{left.zero_price_skus.join(", ")}</b>.</>}
          </Alert>
        );
      })()}

      {loading && <PageSkeleton />}

      {!loading && allData.length === 0 && (
        <Card><EmptyState icon="chart" title={`No settled orders for ${label}`}>Pick All time or another month at the top.</EmptyState></Card>
      )}

      {!loading && allData.length > 0 && (
        <>
          <MetricsPanel data={allData} filterLabel={label} profitSummary={profitSummary} combinedCount={combinedIds?.length} />

          {/* ── Top SKUs / parent groups chart ─────────────────────────── */}
          {!drillParent && chartData.length > 0 && (
            <ImpactCard count={chartData.length} parent={groupBy === "parent"}>
              <AppBarChart
                dataset={chartData}
                indexKey="sku_id"
                series={[{ dataKey: "net_profit", label: "Net P&L" }]}
                diverging
                valueFormatter={fmt}
                height={230}
                onBarClick={(key, bar) => {
                  // bar.data is the exact row object that was clicked — not a
                  // lookup by sku_id, which in combined mode can be the same
                  // display name for two different businesses' products.
                  const row = bar?.data ?? activeData.find(s => s.sku_id === key);
                  if (!row) return;
                  if (groupBy === "parent") setDrillParent({ key: row.sku_id, business: row.business }); else setSelSKU(row);
                }}
 />
            </ImpactCard>
          )}

          <SkuViews views={VIEWS} view={view} onView={setView} groupBy={groupBy} groups={groupedData.length}
            onGroupBy={(g) => { setGroupBy(g); setDrillParent(null); setView("all"); }} />

          {!drillParent && view === "low-margin" && (
            <LowMarginPanel rows={lowMarginRows} threshold={marginThreshold} setThreshold={setMarginThreshold}
              onRowClick={(row) => { if (groupBy === "parent") setDrillParent({ key: row.sku_id, business: row.business }); else setSelSKU(row); }} />
          )}

          {drillParent && (
            <Card pad={false}
              title={<>{drillRows.length} SKU{drillRows.length === 1 ? "" : "s"} under <Code>{drillParent.key}</Code></>}
              desc={drillParent.business || "Click a row to open its full report."}
              actions={(
                <>
                  <Button size="sm" variant="quiet" icon="back" onClick={() => setDrillParent(null)}>All parents</Button>
                  {/* Acting on the parent you are already looking at — the whole
                      point is not having to go find it on another tab. */}
                  <Button size="sm" icon="inventory" onClick={() => setStockParent(drillParent.key)}>Meesho stock</Button>
                  <Button size="sm" variant="primary" onClick={() => openParent(drillParent.key, drillParent.business)}>Report on the whole parent</Button>
                </>
              )}>
              <SKUDataTable data={drillRows} onRowClick={setSelSKU} pauses={pauses} />
            </Card>
          )}

          {!drillParent && view !== "low-margin" && (
            <Card pad={false} title={<>{listTitle} <Count>{viewData.length}</Count></>}
              desc={groupBy === "parent" ? "Click a row to see that parent's SKUs; the box icon sets its Meesho stock." : "Click a row to open its full report."}>
              <SKUDataTable data={viewData} mode={groupBy} pauses={pauses}
                onStockClick={(row) => setStockParent(row.sku_id)}
                onRowClick={(row) => { if (groupBy === "parent") setDrillParent({ key: row.sku_id, business: row.business }); else setSelSKU(row); }} />
            </Card>
          )}
        </>
      )}

      {sel && (
        <SKUDetailModal
          key={`${sel.scope}:${sel.sku?.id || sel.parent?.key}`}
          sku={sel.sku}
          parent={sel.parent}
          initialScope={sel.scope}
          onOpenSku={openSkuOf((sel.sku || sel.parent?.row)?.business)}
          bizId={bizOf(sel.sku || sel.parent.row)}
          months={months}
          initialRange={range}
          initialMonth={globalMode === "month" ? globalMonth : null}
          onClose={() => setSel(null)}
 />
      )}

      {stockParent && (
        <StockUpdateDialog
          parentId={stockParent}
          onClose={() => setStockParent(null)}
          notify={(text) => toast(text)}
 />
      )}

    </Stack>
  );
}

// Meesho by default; the Flipkart view sits beside it under ?platform=flipkart.
// The Flipkart analysis is built from the very same panels and table, handed over
// here rather than imported back (that would make the two files import each other).
const FlipkartSkuView = () => (
  <FlipkartSkuAnalysis parts={{ SKUDataTable, MetricsPanel, LowMarginPanel }} />
);
export const SKUAnalysisTab = withPlatformSplit(MeeshoSKUAnalysisTab, FlipkartSkuView, {
  title: "SKU analysis",
  desc: "Which products make money and which lose it, from settled orders.",
});
