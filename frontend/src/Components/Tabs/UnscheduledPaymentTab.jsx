import React, { useEffect, useRef, useState } from "react";
import {
  Alert, Card, Code, Columns, Count, Loading, Pagination, ProductCell, SearchInput, Segmented, Stack, Stat, StatGrid, Toolbar, dayLabel,
  fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";

// Unscheduled Payment = expected (not-yet-settled) payout for shipped orders.
// Gross estimate = order's discounted price; margin = expected − SKU cost.
// Surfaces low-margin products so they can be stopped before the money lands.

const PAGE_SIZE = 50;
const THRESHOLDS = [20, 30, 40, 50, 100];

/** A margin per unit: red when it's a loss or far under the limit, amber when under it. */
const marginTone = (m, limit) => (m == null ? undefined : m < 0 || m / (limit || 50) < 0.4 ? "bad" : m < limit ? "warn" : undefined);
const money = (v) => (v == null ? "—" : fmt(v));

/** Which products to stop: too little left on orders shipped and not paid yet. */
function LowMargin({ products, threshold }) {
  const flagged = products.filter((p) => p.is_low_margin);
  if (!flagged.length) return <Alert tone="good">No product makes less than ₹{threshold} a unit on the orders already shipped.</Alert>;
  return (
    <Card pad={false} title={<>Products making too little <Count tone="bad">{flagged.length}</Count></>} desc={`Under ₹${threshold} a unit on orders shipped and not paid yet. Consider stopping them.`}>
      <Columns maxHeight={420} rows={flagged} rowKey={(p) => p.sku} cols={[
        { label: "Product", render: (p) => <ProductCell noImage sku={p.sku} name={p.product_name} /> },
        { label: "Orders", num: true, render: (p) => num(p.order_count) },
        { label: "Units", num: true, render: (p) => num(p.total_quantity) },
        { label: "Expected payment", num: true, render: (p) => money(p.total_expected) },
        { label: "Left in all", num: true, tone: (p) => (p.total_margin < 0 ? "bad" : undefined), render: (p) => money(p.total_margin) },
        { label: "Left a unit", num: true, strong: true, tone: (p) => marginTone(p.avg_margin_per_unit, threshold), render: (p) => money(p.avg_margin_per_unit) },
      ]} />
    </Card>
  );
}

// ── Main ──
export function UnscheduledPaymentTab() {
  const { range, label: periodLabel } = useDateFilter();
  const [query, setQuery] = useState({ search: "", threshold: 50, page: 1 });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const abortRef = useRef(null);

  // Reset to page 1 whenever the global period filter changes
  useEffect(() => { setQuery((q) => ({ ...q, page: 1 })); }, [JSON.stringify(range)]); // eslint-disable-line

  useEffect(() => {
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);

    const p = new URLSearchParams({ page: query.page, page_size: PAGE_SIZE, threshold: query.threshold });
    if (range.date_from) p.set("date_from", range.date_from);
    if (range.date_to) p.set("date_to", range.date_to);
    if (query.search) p.set("search", query.search);

    fetch(`${API}/orders/unscheduled/?${p}`, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((d) => setData(d))
      .catch((err) => { if (err.name !== "AbortError") console.error(err); })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });

    return () => ctrl.abort();
  }, [query, JSON.stringify(range)]); // eslint-disable-line

  const setSearch = (s) => setQuery((q) => ({ ...q, search: s, page: 1 }));
  const setThreshold = (t) => setQuery((q) => ({ ...q, threshold: t, page: 1 }));
  const setPage = (p) => setQuery((q) => ({ ...q, page: p }));

  const total = data?.total || 0;
  const rows = data?.results || [];
  const products = data?.by_product || [];
  const threshold = query.threshold;

  return (
    <Stack>
      <StatGrid min={180}>
        <Stat label="Shipped, not paid yet" value={num(data?.total ?? 0)} sub={periodLabel} loading={!data} />
        <Stat label="Expected payment" value={fmt(data?.total_expected)} sub="Before Meesho's fees" loading={!data} />
        <Stat label="Products making too little" value={num(data?.low_product_count ?? 0)} sub={`Under ₹${threshold} a unit`} tone={data?.low_product_count ? "bad" : undefined} loading={!data} />
        <Stat label="Margin on those" value={fmt(data?.at_risk_margin)} sub="Estimated" loading={!data} />
      </StatGrid>

      <Toolbar>
        <span className="ui-label">Flag products under</span>
        <Segmented label="Margin limit a unit" value={threshold} onChange={setThreshold} options={THRESHOLDS.map((t) => ({ value: t, label: `₹${t}` }))} />
        <span className="ui-muted ui-small">a unit. Expected payment less the SKU's cost.</span>
      </Toolbar>

      {data && !loading && <LowMargin products={products} threshold={threshold} />}

      <Card pad={false} title={<>Orders shipped, not paid yet <Count>{loading ? "…" : num(total)}</Count></>}>
        <Toolbar inCard><SearchInput value={query.search} onChange={setSearch} placeholder="Sub-order, SKU or product" aria-label="Search orders" /></Toolbar>
        {loading ? <Loading /> : (
          <Columns rows={rows} rowKey={(r) => r.sub_order_no} empty={query.search ? "No order matches that search." : `No shipped order is waiting for payment in ${periodLabel}.`} cols={[
            { label: "Sub-order", render: (r) => <Code>{r.sub_order_no}</Code> },
            { label: "Product", render: (r) => <ProductCell noImage sku={r.sku || "—"} name={r.product_name} /> },
            { label: "Ordered", nowrap: true, render: (r) => dayLabel(r.order_date) },
            { label: "Units", num: true, render: (r) => r.quantity },
            { label: "Expected payment", num: true, render: (r) => money(r.expected_payout) },
            { label: "Cost", num: true, muted: true, render: (r) => (r.has_cost ? money(r.cost) : "No price") },
            { label: "Left a unit", num: true, strong: true, tone: (r) => marginTone(r.est_margin_per_unit, threshold), render: (r) => money(r.est_margin_per_unit) },
          ]} />
        )}
        {!loading && <Pagination page={query.page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />}
      </Card>
    </Stack>
  );
}
