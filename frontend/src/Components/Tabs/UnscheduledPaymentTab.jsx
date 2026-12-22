import React, { useEffect, useRef, useState } from "react";
import { Badge, Button, C, Card, Icon, Input, Loading, Stat, StatGrid, Table, Td, fmt, num } from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";

// Unscheduled Payment = expected (not-yet-settled) payout for shipped orders.
// Gross estimate = order's discounted price; margin = expected − SKU cost.
// Surfaces low-margin products so they can be stopped before the money lands.

const PAGE_SIZE = 50;
const THRESHOLDS = [20, 30, 40, 50, 100];

const fmt2 = (n) =>
  n === null || n === undefined
    ? "—"
    : `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Colour a per-unit margin by how close it is to the threshold.
function marginColor(marginPU, threshold) {
  if (marginPU === null || marginPU === undefined) return C.faint;
  if (marginPU < 0) return C.bad;
  const ratio = marginPU / (threshold || 50);
  if (ratio < 0.4) return C.bad;
  if (ratio < 1) return "#D97706"; // amber
  return C.good;
}

function MarginAmt({ value, threshold }) {
  const color = marginColor(value, threshold);
  return (
    <span style={{ fontWeight: 600, fontSize: 13, color }}>
      {value === null || value === undefined ? "—" : `${value >= 0 ? "+" : ""}${fmt2(value)}`}
    </span>
  );
}

// ── Low-margin products panel — the "which product to stop" view ──
function LowMarginProducts({ products, threshold }) {
  const flagged = products.filter((p) => p.is_low_margin);
  if (flagged.length === 0) {
    return (
      <Card style={{ display: "flex", alignItems: "center", gap: 10, color: C.good }}>
        <Icon name="check" size={24} />
        <span style={{ fontSize: 13, fontWeight: 500 }}>
          No products below ₹{threshold}/unit margin in the shipped-order pipeline.
        </span>
      </Card>
    );
  }
  return (
    <Card pad={false} style={{ border: `1px solid ${C.badLine}` }}>
      <div style={{ padding: "12px 20px", borderBottom: `1px solid ${C.sunken}`, background: C.badSoft, display: "flex", alignItems: "center", gap: 10 }}>
        <Icon name="alert" size={20} style={{ color: C.bad }} />
        <span style={{ fontWeight: 600, fontSize: 14, color: C.bad }}>
          Low-margin products to review ({flagged.length})
        </span>
        <span style={{ fontSize: 12, color: C.muted }}>
          avg margin below ₹{threshold}/unit on shipped-but-unpaid orders — candidates to stop
        </span>
      </div>

        <Table>
          <thead>
            <tr>
              {["SKU", "Product", "Orders", "Units", "Avg Margin / unit", "Expected Payout", "Est. Margin"].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {flagged.map((p, i) => (
              <tr key={p.sku}>
                <td>
                  <Badge tone="brand">{p.sku}</Badge>
                </td>
                <td style={{ maxWidth: 260 }}>
                  <div style={{ fontSize: 11, color: C.ink2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 250 }} title={p.product_name}>
                    {p.product_name || "—"}
                  </div>
                </td>
                <td style={{ textAlign: "center" }}><Badge tone="warn">{p.order_count}</Badge></td>
                <td style={{ textAlign: "center" }}>{p.total_quantity}</td>
                <Td num><MarginAmt value={p.avg_margin_per_unit} threshold={threshold} /></Td>
                <Td num>{fmt2(p.total_expected)}</Td>
                <Td num><MarginAmt value={p.total_margin} threshold={threshold} /></Td>
              </tr>
            ))}
          </tbody>
        </Table>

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
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rows = data?.results || [];
  const products = data?.by_product || [];
  const threshold = query.threshold;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Header */}
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink, margin: 0 }}>Unscheduled Payment</h1>
        <p style={{ color: C.faint, fontSize: 13, margin: "4px 0 0" }}>
          Expected payout for shipped orders whose settlement hasn't landed yet · gross estimate vs SKU cost to flag low-margin products
        </p>
      </div>

      {/* KPI cards */}
      {data && (
        <StatGrid>
          <Stat label="Shipped / Awaiting Pay" value={num(data.total ?? 0)} sub={periodLabel} />
          <Stat label="Expected Payout" value={fmt(data.total_expected)} sub="gross, before Meesho fees" tone="good" />
          <Stat label="Low-Margin Products" value={num(data.low_product_count ?? 0)} sub={`below ₹${threshold}/unit`} tone="bad" />
          <Stat label="At-Risk Margin" value={fmt(data.at_risk_margin)} sub="est. margin on flagged products" tone="bad" />
        </StatGrid>
      )}

      {/* Threshold + search */}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: 12, fontWeight: 500, color: C.muted }}>Flag margin below:</span>
        {THRESHOLDS.map((t) => (
          <Button key={t} onClick={() => setThreshold(t)} variant={threshold === t ? "primary" : "secondary"} size="sm">
            ₹{t}
          </Button>
        ))}
        <div style={{ position: "relative", marginLeft: "auto", minWidth: 220 }}>
          <Icon name="search" size={16} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: C.faint }} />
          <Input value={query.search} onChange={(e) => setSearch(e.target.value)} placeholder="Sub-order / SKU / product…" size="sm" />
        </div>
      </div>

      {/* Low-margin products panel */}
      {data && !loading && <LowMarginProducts products={products} threshold={threshold} />}

      {/* Orders table */}
      <Card pad={false}>
        <div style={{ padding: "12px 20px", borderBottom: `1px solid ${C.sunken}`, display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>Shipped Orders — expected payments</span>
          <Badge>
            {loading ? "…" : total.toLocaleString("en-IN")}
          </Badge>
          <span style={{ marginLeft: "auto", fontSize: 12, color: C.faint }}>{!loading && `Page ${query.page} / ${totalPages}`}</span>
        </div>

        {loading ? (
          <Loading />
        ) : (

            <Table>
              <thead>
                <tr>
                  {["Sub-Order No", "SKU / Product", "Order Date", "Qty", "Expected Payout", "Cost", "Est. Margin / unit"].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>No shipped orders awaiting payment for the selected filters.</Td></tr>
                ) : rows.map((r, idx) => {
                  const low = r.is_low_margin;
                  return (
                    <tr key={r.sub_order_no}>
                      <td>
                        <Badge tone="info">{r.sub_order_no}</Badge>
                      </td>
                      <td style={{ maxWidth: 240 }}>
                        {r.sku && <Badge tone="brand" style={{ marginBottom: 3 }}>{r.sku}</Badge>}
                        <div style={{ fontSize: 11, color: C.ink2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 230 }} title={r.product_name}>{r.product_name || "—"}</div>
                      </td>
                      <Td nowrap muted>{r.order_date || "—"}</Td>
                      <td style={{ textAlign: "center" }}>{r.quantity}</td>
                      <Td num>{fmt2(r.expected_payout)}</Td>
                      <Td num tone={undefined}>
                        {r.has_cost ? fmt2(r.cost) : "no price"}
                      </Td>
                      <Td num>
                        <MarginAmt value={r.est_margin_per_unit} threshold={threshold} />
                        {low && <Badge tone="bad" style={{ marginLeft: 6 }}>LOW</Badge>}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>

        )}

        {!loading && total > PAGE_SIZE && (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 20px", borderTop: `1px solid ${C.sunken}` }}>
            <span style={{ fontSize: 12, color: C.faint }}>
              {Math.min((query.page - 1) * PAGE_SIZE + 1, total)}–{Math.min(query.page * PAGE_SIZE, total)} of {total.toLocaleString("en-IN")}
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <Button icon="back" onClick={() => setPage(query.page - 1)} disabled={query.page === 1} size="sm">Prev</Button>
              <span style={{ fontSize: 12, color: C.muted, alignSelf: "center", padding: "0 4px" }}>{query.page} / {totalPages}</span>
              <Button iconRight="next" onClick={() => setPage(query.page + 1)} disabled={query.page >= totalPages} size="sm">Next</Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
