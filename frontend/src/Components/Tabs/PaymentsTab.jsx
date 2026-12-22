import React, { useEffect, useRef, useState } from 'react';
import { Badge, Button, C, Card, Icon, Input, Loading, R, Stat, StatGrid, Table, Td, fmt, num } from "../../ui";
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

// ── constants ─────────────────────────────────────────────────────────────────

const STATUS_META = {
  DELIVERED: { label: 'Delivered', bg: C.good, light: C.goodLine, border: C.good },
  RETURN: { label: 'Returned', bg: C.bad, light: C.badSoft, border: C.badLine },
  RTO: { label: 'RTO', bg: C.brand, light: C.brandSoft, border: C.brandLine },
  EXCHANGE: { label: 'Exchange', bg: C.info, light: C.infoSoft, border: C.infoLine },
  CLAIM: { label: 'Claim', bg: C.warn, light: C.warnSoft, border: C.warnLine },
  SHIPPED: { label: 'Shipped', bg: C.muted, light: C.sunken, border: C.line },
  UNKNOWN: { label: 'Unknown', bg: C.faint, light: C.subtle, border: C.line },
};

const ALL_STATUSES = ['DELIVERED', 'RETURN', 'RTO', 'EXCHANGE', 'CLAIM', 'SHIPPED', 'UNKNOWN'];
const PAGE_SIZE = 50;

const fmt2 = (n) =>
  n === null || n === undefined
    ? '—'
    : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function StatusBadge({ status }) {
  const m = STATUS_META[status] || STATUS_META.UNKNOWN;
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '3px 10px',
        borderRadius: R.full,
        background: m.light,
        color: m.bg,
        border: `1px solid ${m.border}`,
        fontWeight: 600,
        fontSize: 11,
      }}
 >
      {m.label}
    </span>
  );
}

function SettlementAmt({ value }) {
  const n = Number(value || 0);
  return (
    <span
      style={{

        fontWeight: 600,
        fontSize: 13,
        color: n < 0 ? C.bad : n > 0 ? C.good : C.faint,
      }}
 >
      {n >= 0 ? '+' : ''}
      {fmt2(n)}
    </span>
  );
}

function ExpandedRows({ rows }) {
  if (!rows || rows.length === 0)
    return (
      <tr>
        <td colSpan={7} style={{ padding: '14px 24px', color: C.faint, fontSize: 12, fontStyle: 'italic' }}>
          No detail rows.
        </td>
      </tr>
    );
  return rows.map((r, i) => {
    const status = (r.live_order_status || '').toUpperCase();
    const m = STATUS_META[status];
    return (
      <tr key={r.id ?? i} style={{ background: C.infoSoft, borderBottom: `1px solid ${C.sunken}` }}>
        <Td muted style={{ width: 32 }}>↳</Td>
        <td>
          {m ? (
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: m.bg,
                background: m.light,
                padding: '2px 8px',
                borderRadius: R.sm,
                border: `1px solid ${m.border}`,
              }}
 >
              {r.live_order_status || '—'}
            </span>
          ) : (
            <span style={{ color: C.faint, fontSize: 11 }}>{r.live_order_status || '—'}</span>
          )}
        </td>
        <Td muted>{r.payment_date || '—'}</Td>
        <td>
          {fmt2(r.total_sale_amount)}
        </td>
        <td>
          <span style={{ color: Number(r.final_settlement_amount) < 0 ? C.bad : C.good }}>
            {fmt2(r.final_settlement_amount)}
          </span>
        </td>
        <td style={{ color: C.brand }}>
          {fmt2(r.meesho_commission_incl_gst)}
        </td>
        <td>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {r.tcs ? <span style={{ fontSize: 11, color: C.faint }}>TCS {fmt2(r.tcs)}</span> : null}
            {r.tds ? <span style={{ fontSize: 11, color: C.faint }}>TDS {fmt2(r.tds)}</span> : null}
            {r.claims > 0 ? (
              <span style={{ fontSize: 11, fontWeight: 600, color: C.warn }}>Claim {fmt2(r.claims)}</span>
            ) : null}
            {r.return_shipping_charge ? (
              <span style={{ fontSize: 11, color: C.bad }}>RetShip {fmt2(r.return_shipping_charge)}</span>
            ) : null}
          </div>
        </td>
      </tr>
    );
  });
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

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const byStatus = kpi?.by_status || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* ── Header ── */}
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink, margin: 0 }}>Payments</h1>
        <p style={{ color: C.faint, fontSize: 13, margin: '4px 0 0' }}>
          Orders grouped by sub-order number · classified by effective outcome
        </p>
      </div>

      {/* ── KPI cards ── */}
      {kpi && (
        <StatGrid>
          <Stat label="Total Orders" value={num(kpi.total_groups ?? 0)} sub={periodLabel} />
          <Stat label="Net Settlement" value={fmt(kpi.total_settlement)} sub="after deductions" tone={kpi.total_settlement >= 0 ? "good" : "bad"} />
          {byStatus.map((s) => {
            const m = STATUS_META[s.status] || STATUS_META.UNKNOWN;
            return (
              <Stat key={s.status} label={m.label} value={num(s.count ?? 0)} sub={fmt2(s.settlement)} tone={m.bg} />
            );
          })}
        </StatGrid>
      )}

      {/* ── Filters row ── */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {/* Status pills */}
        <Button
          onClick={() => setStatus('')}
 variant={query.status === '' ? "primary" : "secondary"} size="sm"
 >
          All
        </Button>
        {ALL_STATUSES.map((s) => {
          const m = STATUS_META[s];
          const active = query.status === s;
          return (
            <button
              key={s}
              onClick={() => setStatus(s)}
              style={{
                padding: '5px 14px',
                borderRadius: R.full,
                fontSize: 12,
                fontWeight: active ? 600 : 500,
                cursor: 'pointer',
                background: active ? m.bg : m.light,
                color: active ? C.onBrand : m.bg,
                border: `1px solid ${active ? m.bg : m.border}`,
              }}
 >
              {m.label}
            </button>
          );
        })}

        {/* Search */}
        <div style={{ position: 'relative', marginLeft: 'auto', minWidth: 220 }}>
          <Icon name="search" size={16} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: C.faint }} />
          <Input
            value={query.search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Sub-order / SKU / product…"
 size="sm"
 />
        </div>
      </div>

      {/* ── Table ── */}
      <Card pad={false}>
        <div
          style={{
            padding: '12px 20px',
            borderBottom: `1px solid ${C.sunken}`,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
 >
          <span style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>Order Groups</span>
          <Badge
 >
            {loading ? '…' : total.toLocaleString('en-IN')}
          </Badge>
          <span style={{ marginLeft: 'auto', fontSize: 12, color: C.faint }}>
            {!loading && `Page ${query.page} / ${totalPages}`}
          </span>
        </div>

        {loading ? (
          <Loading />
        ) : (

            <Table>
              <thead>
                <tr>
                  {['', 'Sub-Order No', 'Status', 'SKU / Product', 'Order Date', 'Settlement', 'Rows', 'Updated at'].map((h) => (
                    <th key={h}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.length === 0 ? (
                  <tr>
                    <Td colSpan={8} muted style={{ textAlign: 'center' }}>
                      No payment groups found for the selected filters.
                    </Td>
                  </tr>
                ) : (
                  groups.map((g, idx) => {
                    const isOpen = expanded.has(g.sub_order_no);
                    return (
                      <React.Fragment key={g.sub_order_no}>
                        <tr>
                          {/* Expand toggle */}
                          <td style={{ width: 40, textAlign: 'center' }}>
                            <button
                              onClick={() => toggleExpand(g.sub_order_no)}
                              style={{
                                background: 'none',
                                border: 'none',
                                cursor: 'pointer',
                                color: C.brand,
                                padding: 4,
                                display: 'flex',
                                alignItems: 'center',
                              }}
 >
                              {isOpen ? (
                                <Icon name="up" size={20} />
                              ) : (
                                <Icon name="down" size={20} />
                              )}
                            </button>
                          </td>
                          {/* Sub-order no */}
                          <td>
                            <Badge
 tone="info"
 >
                              {g.sub_order_no}
                            </Badge>
                          </td>
                          {/* Status */}
                          <td>
                            <StatusBadge status={g.status} />
                            {g.outstanding && <div style={{ marginTop: 3 }}><Badge tone="warn">Outstanding · not paid yet</Badge></div>}
                          </td>
                          {/* SKU + Product */}
                          <td style={{ maxWidth: 220 }}>
                            {g.sku && (
                              <Badge
 tone="brand" style={{ marginBottom: 3 }}
 >
                                {g.sku}
                              </Badge>
                            )}
                            <div
                              style={{
                                fontSize: 11,
                                color: C.ink2,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                maxWidth: 210,
                              }}
                              title={g.product_name}
 >
                              {g.product_name || '—'}
                            </div>
                          </td>
                          {/* Order date */}
                          <Td nowrap muted>
                            {g.order_date || '—'}
                          </Td>
                          {/* Settlement */}
                          <Td num>
                            <SettlementAmt value={g.settlement} />
                          </Td>
                          {/* Row count */}
                          <td style={{ textAlign: 'center' }}>
                            <Badge tone={g.row_count > 1 ? "warn" : "neutral"}>{g.row_count}</Badge>
                          </td>
                          {/* When it was last written — by an upload or the Meesho payments read */}
                          <Td nowrap muted
                            title={g.updated_at ? new Date(g.updated_at).toLocaleString('en-IN') : ''}>
                            {g.updated_at ? new Date(g.updated_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}
                          </Td>
                        </tr>

                        {/* Expanded rows */}
                        {isOpen && (
                          <>
                            <tr style={{ background: C.infoSoft }}>
                              <td colSpan={8}>
                                <Table>
                                  <thead>
                                    <tr>
                                      {[
                                        '',
                                        'Status',
                                        'Payment Date',
                                        'Sale ₹',
                                        'Settlement ₹',
                                        'Commission',
                                        'Misc',
                                      ].map((h) => (
                                        <th key={h}>
                                          {h}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    <ExpandedRows rows={g.rows} />
                                  </tbody>
                                </Table>
                              </td>
                            </tr>
                            <tr style={{ height: 4, background: C.sunken }}>
                              <td colSpan={7} />
                            </tr>
                          </>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </Table>

        )}

        {/* Pagination */}
        {!loading && total > PAGE_SIZE && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '12px 20px',
              borderTop: `1px solid ${C.sunken}`,
            }}
 >
            <span style={{ fontSize: 12, color: C.faint }}>
              {Math.min((query.page - 1) * PAGE_SIZE + 1, total)}–{Math.min(query.page * PAGE_SIZE, total)} of{' '}
              {total.toLocaleString('en-IN')}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button icon="back"
                onClick={() => setPage(query.page - 1)}
                disabled={query.page === 1}
 size="sm"
 >
                Prev
              </Button>
              <span style={{ fontSize: 12, color: C.muted, alignSelf: 'center', padding: '0 4px' }}>
                {query.page} / {totalPages}
              </span>
              <Button iconRight="next"
                onClick={() => setPage(query.page + 1)}
                disabled={query.page >= totalPages}
 size="sm"
 >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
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
