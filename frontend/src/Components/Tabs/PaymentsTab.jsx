import React, { useEffect, useRef, useState } from 'react';
import {
  Card, Code, Columns, Count, EmptyRow, FilterChips, Icon, Loading, Money, OrderStatus, Pagination, ProductCell, Row, SearchInput, Stack,
  Stat, StatGrid, StatusDot, Table, Td, Th, Toolbar, at, dayLabel, fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
// Seller Hub as it is now — loaded only when its tab opens.
const FlipkartLive = (name) => React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m[name] })));
import { TabbedPage } from "../shared/TabbedPage";
import { useAccess } from "../../contexts/AccessContext";
import { MismatchTab } from "./MismatchTab";
import { UnsettledOrdersTab } from "./UnsettledOrdersTab";
import { UnscheduledPaymentTab } from "./UnscheduledPaymentTab";
import { withPlatformSplit } from "../shared/Platform";
import { FlipkartPaymentsPanel } from '../Flipkart/FlipkartPaymentsPanel';
import { useSearchParams } from 'react-router-dom';
import { useDateFilter } from '../../contexts/DateFilterContext';

const STATUSES = [
  ["DELIVERED", "Delivered"], ["RETURN", "Returned"], ["RTO", "RTO"], ["EXCHANGE", "Exchange"], ["CLAIM", "Claim"], ["SHIPPED", "Shipped"], ["UNKNOWN", "Unknown"],
];
const ALL_STATUSES = STATUSES.map(([key]) => key);
const LABEL = Object.fromEntries(STATUSES);
const PAGE_SIZE = 50;

/** Every payment line behind one sub-order. */
function PaymentLines({ rows }) {
  const extras = (r) => [
    r.tcs && `TCS ${fmt(r.tcs)}`, r.tds && `TDS ${fmt(r.tds)}`, r.claims > 0 && `Claim ${fmt(r.claims)}`, r.return_shipping_charge && `Return shipping ${fmt(r.return_shipping_charge)}`,
  ].filter(Boolean).join(", ");
  return (
    <Columns dense rows={rows || []} rowKey={(r, i) => r.id ?? i} empty="No payment lines." cols={[
      { label: "Status", render: (r) => <OrderStatus status={r.live_order_status} /> },
      { label: "Paid on", nowrap: true, render: (r) => dayLabel(r.payment_date) },
      { label: "Sale", num: true, render: (r) => fmt(r.total_sale_amount) },
      { label: "Commission", num: true, render: (r) => fmt(r.meesho_commission_incl_gst) },
      { label: "Payment", num: true, render: (r) => <Money value={r.final_settlement_amount} /> },
      { label: "Also in it", muted: true, render: (r) => extras(r) || "—" },
    ]} />
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────
function MeeshoPaymentsTab() {
  const { range, label: periodLabel } = useDateFilter();
  // Deep-linkable from Overview's outcome cards (e.g. /payments?status=UNKNOWN),
  // so clicking "Unknown" or "Shipped" there lands here pre-filtered.
  const [searchParams] = useSearchParams();
  const initialStatus = ALL_STATUSES.includes(searchParams.get('status')) ? searchParams.get('status') : '';
  // All filter+pagination in ONE object — changes are atomic, no stale page issues
  const [query, setQuery] = useState({ status: initialStatus, search: '', page: 1 });

  const [groups, setGroups] = useState([]);
  const [total, setTotal] = useState(0);
  const [kpi, setKpi] = useState(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(new Set());

  // Abort controller ref — cancel in-flight requests when query changes
  const abortRef = useRef(null);

  // Reset to page 1 whenever the global period filter changes
  useEffect(() => {
    setQuery((q) => ({ ...q, page: 1 }));
  }, [JSON.stringify(range)]); // eslint-disable-line

  // Single effect — fires whenever query object or the global period changes
  useEffect(() => {
    // Cancel previous in-flight request
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setLoading(true);
    setExpanded(new Set()); // collapse rows on filter change

    const p = new URLSearchParams({ page: query.page, page_size: PAGE_SIZE });
    if (range.date_from) p.set('date_from', range.date_from);
    if (range.date_to) p.set('date_to', range.date_to);
    if (query.status) p.set('status', query.status);
    if (query.search) p.set('search', query.search);

    fetch(`${API}/orders/grouped/?${p}`, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((data) => {
        let gs = data.groups || [];
        if (query.search.trim()) {
          const q = query.search.trim().toLowerCase();
          gs = gs.filter(
            (g) =>
              (g.sub_order_no || '').toLowerCase().includes(q) ||
              (g.sku || '').toLowerCase().includes(q) ||
              (g.product_name || '').toLowerCase().includes(q),
          );
        }
        setGroups(gs);
        setTotal(data.total || 0);
        setKpi(data.kpi || null);
      })
      .catch((err) => {
        if (err.name !== 'AbortError') console.error(err);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => ctrl.abort();
  }, [query, JSON.stringify(range)]); // eslint-disable-line

  // Helpers that reset page to 1 atomically when filter changes
  const setStatus = (s) => setQuery((q) => ({ ...q, status: s, page: 1 }));
  const setSearch = (s) => setQuery((q) => ({ ...q, search: s, page: 1 }));
  const setPage = (p) => setQuery((q) => ({ ...q, page: p }));

  const toggleExpand = (id) =>
    setExpanded((prev) => {
      const s = new Set(prev);
      s.has(id) ? s.delete(id) : s.add(id);
      return s;
    });

  const count = Object.fromEntries((kpi?.by_status || []).map((s) => [s.status, s.count]));

  return (
    <Stack>
      {kpi && (
        <StatGrid min={150}>
          <Stat label="Orders" value={num(kpi.total_groups ?? 0)} sub={periodLabel} />
          <Stat label="Net payment" value={fmt(kpi.total_settlement)} sub="After Meesho's deductions" tone={kpi.total_settlement < 0 ? "bad" : undefined} />
          {(kpi.by_status || []).map((s) => (
            <Stat key={s.status} label={LABEL[s.status] || LABEL.UNKNOWN} value={num(s.count ?? 0)} sub={fmt(s.settlement)}
              active={query.status === s.status} onClick={() => setStatus(query.status === s.status ? "" : s.status)} />
          ))}
        </StatGrid>
      )}

      <Card pad={false} title={<>Payments by order <Count>{loading ? "…" : num(total)}</Count></>} desc="One line per sub-order. Open it for each payment behind it.">
        <Toolbar inCard>
          <SearchInput value={query.search} onChange={setSearch} placeholder="Sub-order, SKU or product" aria-label="Search payments" />
          <FilterChips label="Status" value={query.status} onChange={setStatus} options={[{ value: "", label: "All" }, ...STATUSES.map(([value, label]) => ({ value, label, count: count[value] }))]} />
        </Toolbar>
        {loading ? <Loading /> : (
          <Table>
            <thead><tr><Th>Sub-order</Th><Th>Status</Th><Th>Product</Th><Th>Ordered</Th><Th num>Payment</Th><Th num>Lines</Th><Th>Updated</Th></tr></thead>
            <tbody>
              {groups.length === 0 && <EmptyRow cols={7}>{query.status || query.search ? "No payment matches these filters." : `No payments in ${periodLabel}.`}</EmptyRow>}
              {groups.map((g) => {
                const isOpen = expanded.has(g.sub_order_no);
                return (
                  <React.Fragment key={g.sub_order_no}>
                    <tr onClick={() => toggleExpand(g.sub_order_no)} aria-expanded={isOpen} className={isOpen ? "is-click is-open" : "is-click"}>
                      <Td nowrap><Row gap={8} wrap={false}><Icon name={isOpen ? "down" : "right"} size={18} /><Code>{g.sub_order_no}</Code></Row></Td>
                      <Td nowrap><OrderStatus status={g.status} label={LABEL[g.status]} />{g.outstanding && <div style={{ marginTop: 4 }}><StatusDot tone="warn">Not paid yet</StatusDot></div>}</Td>
                      <Td><ProductCell noImage sku={g.sku || "—"} name={g.product_name} /></Td>
                      <Td nowrap>{dayLabel(g.order_date)}</Td>
                      <Td num><Money value={g.settlement} /></Td>
                      <Td num>{g.row_count}</Td>
                      {/* When it was last written: by an upload or the Meesho payments read */}
                      <Td nowrap muted title={g.updated_at ? new Date(g.updated_at).toLocaleString("en-IN") : ""}>{g.updated_at ? at(g.updated_at) : "—"}</Td>
                    </tr>
                    {isOpen && <tr className="is-sub"><Td colSpan={7}><PaymentLines rows={g.rows} /></Td></tr>}
                  </React.Fragment>
                );
              })}
            </tbody>
          </Table>
        )}
        {!loading && <Pagination page={query.page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />}
      </Card>
    </Stack>
  );
}

// Meesho by default; the Flipkart view sits beside it under ?platform=flipkart.
// Everything about Meesho money in one place: the payments, and the checks on
// them that used to be pages of their own (?section=mismatch|unsettled|unscheduled).
// The Meesho panel's own view — paid, upcoming, outstanding — loaded when its tab opens.
const MeeshoPanelPayments = React.lazy(() => import("./MeeshoPaymentsTab").then((m) => ({ default: m.MeeshoPaymentsTab })));

function MeeshoPaymentsSections() {
  const { isPathVisible } = useAccess();
  return (
  <TabbedPage tabs={[
    { key: "payments", label: "Payments", icon: "payments", Component: MeeshoPaymentsTab },
    { key: "panel", label: "On Meesho now", icon: "rupee", Component: MeeshoPanelPayments, hidden: !isPathVisible("/meesho-orders") },
    { key: "mismatch", label: "Mismatch", icon: "alert", Component: MismatchTab },
    { key: "unsettled", label: "Unsettled", icon: "clock", Component: UnsettledOrdersTab },
    { key: "unscheduled", label: "Unscheduled", icon: "calendar", Component: UnscheduledPaymentTab },
  ]} />
  );
}

// Flipkart's payments, as Meesho's: every payment with what it paid for, and Seller Hub's own view — paid,
// on its way, outstanding (?section=panel).
const FlipkartLivePayments = FlipkartLive("FlipkartLivePayments");
function FlipkartPaymentsSections() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage tabs={[
      { key: "payments", label: "Payments", icon: "payments", Component: FlipkartPaymentsPanel },
      { key: "panel", label: "On Flipkart now", icon: "rupee", Component: FlipkartLivePayments, hidden: !isPathVisible("/flipkart-seller") },
    ]} />
  );
}

export const PaymentsTab = withPlatformSplit(MeeshoPaymentsSections, FlipkartPaymentsSections, {
  title: "Payments",
  desc: "What the marketplaces have paid, what's on its way, and what doesn't add up.",
});
