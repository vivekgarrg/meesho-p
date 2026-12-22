import { useCallback, useEffect, useState } from "react";
import { Badge, C, Card, Icon, Input, MONO, Pagination, R, SectionTitle, Table, Td, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { PAGE_SIZE } from "../../lib/helper";

// ── Design helpers ────────────────────────────────────────────────────────────

const COURIER_COLORS = {
  Valmo:          { bg: C.infoSoft, fg: C.info, border: C.infoLine },
  Shadowfax:      { bg: C.goodSoft, fg: C.good, border: C.goodLine },
  Delhivery:      { bg: C.warnSoft, fg: C.warn, border: C.warnLine },
  "Xpress Bees":  { bg: C.brandSoft, fg: C.brand, border: C.brandLine },
  BlueDart:       { bg: C.warnSoft, fg: C.warn, border: C.warnLine },
  Ekart:          { bg: C.warnSoft, fg: C.warn, border: C.warnLine },
};
const DELIVERY_STATUS_STYLE = {
  DELIVERED:    { bg: C.goodSoft, fg: C.good, border: C.goodLine },
  RTO_COMPLETE: { bg: C.badSoft, fg: C.bad, border: C.badLine },
  CANCELLED:    { bg: C.subtle, fg: C.muted, border: C.line },
};

function cs(name) {
  return COURIER_COLORS[name] || { bg: C.sunken, fg: C.ink2, border: C.line };
}

function Tag({ children, bg, fg, border, fontSize = 11 }) {
  return (
    <span style={{
      padding: "2px 9px", borderRadius: R.full, fontSize,
      fontWeight: 500, background: bg, color: fg,
      border: `1px solid ${border}`, whiteSpace: "nowrap",
    }}>{children}</span>
  );
}

function SummaryKpi({ label, value, sub, accent, icon }) {
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <p style={{ fontSize: 11, fontWeight: 600, color: C.faint }}>
        {icon} {label}
      </p>
      <p style={{ fontSize: 24, fontWeight: 600, color: accent, lineHeight: 1 }}>
        {value}
      </p>
      {sub && <p style={{ fontSize: 11, color: C.faint }}>{sub}</p>}
    </Card>
  );
}

// ── Customer History Drawer ───────────────────────────────────────────────────

function CustomerHistoryDrawer({ query, onClose }) {
  const [data, setData]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState("");

  useEffect(() => {
    setLoading(true);
    setData(null);
    setError("");
    const params = new URLSearchParams();
    if (query.name)    params.set("name", query.name);
    if (query.pincode) params.set("pincode", query.pincode);

    fetch(`${API}/labels/customer-history/?${params}`)
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch(() => { setError("Failed to load history"); setLoading(false); });
  }, [query.name, query.pincode]);

  const s = data?.summary || {};

  return (
    /* Overlay */
    <div
      onClick={onClose}
      style={{
        position: "fixed", inset: 0,
        background: "rgba(15,23,42,0.45)",
        zIndex: 9000,
        display: "flex", justifyContent: "flex-end",
      }}
 >
      {/* Drawer panel */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(820px, 96vw)",
          height: "100vh",
          background: C.surface,
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
        }}
 >
        {/* Drawer header */}
        <div style={{
          padding: "18px 24px 16px",
          borderBottom: `1px solid ${C.line}`,
          background: C.subtle,
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
          position: "sticky", top: 0, zIndex: 10,
        }}>
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 600, color: C.ink, marginBottom: 4 }}>
              {query.name || `Pincode ${query.pincode}`}
            </h3>
            {data && (
              <p style={{ fontSize: 12, color: C.faint }}>
                {[data.customer_city, data.customer_state, data.customer_pincode]
                  .filter(Boolean).join(", ")}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            style={{
              padding: "6px 14px", borderRadius: R.md, border: `1px solid ${C.lineStrong}`,
              background: C.surface, color: C.ink2, cursor: "pointer",
              fontSize: 13, fontWeight: 500, flexShrink: 0,
            }}
 >Close</button>
        </div>

        <div style={{ padding: "20px 24px", flex: 1 }}>
          {loading && (
            <div style={{ textAlign: "center", padding: 60, color: C.faint }}>
              Loading history…
            </div>
          )}
          {error && (
            <div style={{ padding: 20, color: C.bad, background: C.badSoft, borderRadius: R.md }}>
              {error}
            </div>
          )}

          {data && !loading && (
            <>
              {/* Customer address card */}
              {data.customer_address && (
                <Card tone="info" style={{ marginBottom: 18 }}>
                  <p style={{ fontSize: 11, fontWeight: 600, color: C.info, marginBottom: 6 }}>
                    Customer Address
                  </p>
                  <p style={{ fontSize: 13, color: C.ink2, lineHeight: 1.6, whiteSpace: "pre-line" }}>
                    {data.customer_address}
                  </p>
                </Card>
              )}

              {/* Summary KPI row */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 12, marginBottom: 20 }}>
                <SummaryKpi label="Total Orders"  value={s.total_orders}  accent={C.info}   icon="inventory" />
                <SummaryKpi label="Total Items"   value={s.total_items}   accent={C.brand} icon="tag" />
                <SummaryKpi
                  label="Delivered"
                  value={s.delivered}
                  sub={s.total_orders > 0 ? `${((s.delivered / s.total_orders) * 100).toFixed(0)}% delivery rate` : ""}
                  accent={C.good} icon="checkCircle"
 />
                <SummaryKpi label="RTO" value={s.rto} accent={C.bad} icon="returns"
                  sub={s.total_orders > 0 ? `${((s.rto / s.total_orders) * 100).toFixed(0)}% RTO rate` : ""}
 />
                <SummaryKpi
                  label="Pending"
                  value={s.pending}
                  accent={s.pending > 0 ? C.warn : C.good}
                  icon="hourglass"
 />
                <SummaryKpi
                  label="Net Settlement"
                  value={fmt(s.total_settlement)}
                  sub={`${s.settled_count} of ${s.total_orders} settled`}
                  accent={s.total_settlement > 0 ? C.good : C.faint}
                  icon="rupee"
 />
              </div>

              {/* Orders timeline table */}
              <h3 className="ui-card__title" style={{ marginBottom: 12 }}>Order History — {s.total_orders} orders</h3>

                <Table>
                  <thead>
                    <tr>
                      {[
                        "Upload Date", "Order ID", "SKU", "Qty",
                        "Courier", "Payment", "Delivery Status",
                        "Settlement", "Settled Date",
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(data.orders || []).map((r, i) => {
                      const dlStyle  = DELIVERY_STATUS_STYLE[r.delivery_status] || { bg: C.sunken, fg: C.muted, border: C.line };
                      const settled  = r.is_settled;
                      return (
                        <tr
                          key={r.order_id}
 >
                          {/* Upload Date */}
                          <Td nowrap muted>
                            {r.uploaded_date || "—"}
                          </Td>

                          {/* Order ID */}
                          <Td muted style={{ fontFamily: MONO }}>
                            …{String(r.order_id || "").slice(-12)}
                          </Td>

                          {/* SKU */}
                          <td>
                            {r.sku
                              ? <Badge tone="brand">{r.sku}</Badge>
                              : <span style={{ color: C.lineStrong }}>—</span>}
                          </td>

                          {/* Qty */}
                          <td style={{ textAlign: "center" }}>
                            {r.qty > 1
                              ? <Tag bg={C.warnSoft} fg={C.warn} border={C.warnLine}>×{r.qty}</Tag>
                              : <span style={{ color: C.faint, fontSize: 12 }}>1</span>}
                          </td>

                          {/* Courier */}
                          <td>
                            {r.courier_name
                              ? <Tag bg={cs(r.courier_name).bg} fg={cs(r.courier_name).fg} border={cs(r.courier_name).border}>{r.courier_name}</Tag>
                              : <span style={{ color: C.lineStrong }}>—</span>}
                          </td>

                          {/* Payment type */}
                          <td>
                            {r.payment_type === "Prepaid"
                              ? <Tag bg={C.goodSoft} fg={C.good} border={C.goodLine}>Prepaid</Tag>
                              : r.payment_type === "COD"
                              ? <Tag bg={C.warnSoft} fg={C.warn} border={C.warnLine}>COD</Tag>
                              : <span style={{ color: C.lineStrong }}>—</span>}
                          </td>

                          {/* Delivery status */}
                          <td>
                            {r.delivery_status
                              ? <Tag bg={dlStyle.bg} fg={dlStyle.fg} border={dlStyle.border}>{r.delivery_status}</Tag>
                              : r.live_order_status
                              ? <Tag bg={C.infoSoft} fg={C.info} border={C.infoLine}>{r.live_order_status}</Tag>
                              : <Tag bg={C.sunken} fg={C.muted} border={C.line}>Pending</Tag>}
                          </td>

                          {/* Settlement amount */}
                          <Td tone={settled ? r.settlement_amount >= 0 ? "good" : "bad" : undefined} style={{ fontWeight: settled ? 600 : 400 }}>
                            {settled ? fmt(r.settlement_amount) : "—"}
                          </Td>

                          {/* Payment date */}
                          <Td nowrap muted>
                            {r.payment_date || "—"}
                          </Td>
                        </tr>
                      );
                    })}
                    {(!data.orders || data.orders.length === 0) && (
                      <tr>
                        <Td colSpan={9} muted style={{ textAlign: "center" }}>
                          No orders found
                        </Td>
                      </tr>
                    )}
                  </tbody>
                </Table>

            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Repeat Customers Section ──────────────────────────────────────────────────

function RepeatCustomers({ onSelect }) {
  const [data, setData]     = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab]       = useState("name"); // "name" | "location"

  useEffect(() => {
    fetch(`${API}/labels/duplicates/`)
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const total = data ? (tab === "name" ? data.total_by_name : data.total_by_location) : 0;
  const rows  = data ? (tab === "name" ? data.by_name : data.by_location) : [];

  if (loading) return null;
  if (!data || (data.total_by_name === 0 && data.total_by_location === 0)) return null;

  return (
    <Card tone="warn">
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Icon name="alert" size={20} />
          <h3 style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>Repeat Customers</h3>
          <Badge tone="warn">
            {total} found
          </Badge>
        </div>
        {/* Tab toggle */}
        <div style={{ display: "flex", gap: 4, background: C.sunken, borderRadius: R.md, padding: 3 }}>
          {[{ id: "name", label: `By Name (${data.total_by_name})` }, { id: "location", label: `By Location (${data.total_by_location})` }].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                padding: "5px 14px", borderRadius: R.sm, fontSize: 12, cursor: "pointer",
                fontWeight: tab === t.id ? 600 : 500,
                border: "none",
                background: tab === t.id ? C.surface : "transparent",
                color: tab === t.id ? C.ink : C.muted,
              }}
 >{t.label}</button>
          ))}
        </div>
      </div>

      {/* Table */}

        <Table>
          <thead>
            <tr>
              {tab === "name"
                ? ["Customer", "City / State", "Orders", "SKUs", "Date Range", "Action"]
                    .map((h) => <th key={h}>{h}</th>)
                : ["Pincode", "City / State", "Orders", "Distinct Names", "Customers", "SKUs", "Action"]
                    .map((h) => <th key={h}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              return (
                <tr
                  key={tab === "name" ? row.customer_name : row.customer_pincode}
 >
                  {tab === "name" ? (
                    <>
                      <Td strong>{row.customer_name}</Td>
                      <Td nowrap muted>
                        {[row.customer_city, row.customer_state].filter(Boolean).join(", ") || "—"}
                      </Td>
                      <td>
                        <span style={{ fontSize: 20, fontWeight: 600, color: C.warn }}>
                          {row.order_count}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {(row.skus || []).slice(0, 3).map((sku) => (
                            <Badge key={sku} tone="brand">
                              {sku.length > 22 ? sku.slice(0, 20) + "…" : sku}
                            </Badge>
                          ))}
                          {row.skus?.length > 3 && (
                            <span style={{ fontSize: 11, color: C.faint }}>+{row.skus.length - 3}</span>
                          )}
                        </div>
                      </td>
                      <Td nowrap muted>
                        {row.first_ordered === row.last_ordered
                          ? row.first_ordered
                          : `${row.first_ordered} → ${row.last_ordered}`}
                      </Td>
                      <td>
                        <button
                          onClick={() => onSelect({ name: row.customer_name, pincode: row.customer_pincode })}
                          style={{
                            padding: "5px 14px", borderRadius: R.sm, fontSize: 12, cursor: "pointer",
                            border: `1px solid ${C.warn}`, background: C.warnSoft,
                            color: C.warn, fontWeight: 500,
                          }}
 >
                          View History →
                        </button>
                      </td>
                    </>
                  ) : (
                    <>
                      <Td strong style={{ fontFamily: MONO }}>
                        {row.customer_pincode}
                      </Td>
                      <Td nowrap muted>
                        {[row.customer_city, row.customer_state].filter(Boolean).join(", ") || "—"}
                      </Td>
                      <td>
                        <span style={{ fontSize: 20, fontWeight: 600, color: C.warn }}>
                          {row.order_count}
                        </span>
                      </td>
                      <Td strong tone="info" style={{ textAlign: "center" }}>
                        {row.distinct_names}
                      </Td>
                      <td>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {(row.customer_names || []).slice(0, 3).map((n) => (
                            <Badge key={n}>
                              {n}
                            </Badge>
                          ))}
                          {row.customer_names?.length > 3 && (
                            <span style={{ fontSize: 11, color: C.faint }}>+{row.customer_names.length - 3}</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {(row.skus || []).slice(0, 2).map((sku) => (
                            <Badge key={sku} tone="brand">
                              {sku.length > 20 ? sku.slice(0, 18) + "…" : sku}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td>
                        <button
                          onClick={() => onSelect({ pincode: row.customer_pincode })}
                          style={{
                            padding: "5px 14px", borderRadius: R.sm, fontSize: 12, cursor: "pointer",
                            border: `1px solid ${C.warn}`, background: C.warnSoft,
                            color: C.warn, fontWeight: 500,
                          }}
 >
                          View History →
                        </button>
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>

    </Card>
  );
}

// ── Main tab ──────────────────────────────────────────────────────────────────

export function LabelOrdersTab() {
  const today = new Date().toISOString().slice(0, 10);

  const [selectedDate,   setSelectedDate]   = useState(today);
  const [summary,        setSummary]        = useState(null);
  const [orders,         setOrders]         = useState([]);
  const [orderTotal,     setOrderTotal]     = useState(0);
  const [page,           setPage]           = useState(1);
  const [courierFilter,  setCourierFilter]  = useState("");
  const [availDates,     setAvailDates]     = useState([]);
  const [loading,        setLoading]        = useState(false);
  const [historyQuery,   setHistoryQuery]   = useState(null); // { name?, pincode? }

  const loadSummary = useCallback(async () => {
    const r = await fetch(`${API}/labels/summary/?date=${selectedDate}`);
    if (r.ok) {
      const d = await r.json();
      setSummary(d);
      setAvailDates(d.available_dates || []);
    }
  }, [selectedDate]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({
      date: selectedDate,
      page,
      page_size: PAGE_SIZE,
      ...(courierFilter && { courier: courierFilter }),
    });
    const r = await fetch(`${API}/labels/orders/?${params}`);
    if (r.ok) {
      const d = await r.json();
      setOrders(d.results);
      setOrderTotal(d.total);
    }
    setLoading(false);
  }, [selectedDate, page, courierFilter]);

  useEffect(() => { loadSummary(); }, [loadSummary]);
  useEffect(() => { loadOrders(); }, [loadOrders]);

  const handleDateChange = (date) => {
    setSelectedDate(date);
    setPage(1);
    setCourierFilter("");
  };

  const handleTogglePacked = async (e, order_id, current) => {
    e.stopPropagation();
    const res = await fetch(`${API}/labels/orders/${encodeURIComponent(order_id)}/pack/`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packed: !current }),
    });
    if (res.ok) {
      setOrders(prev => prev.map(o => o.order_id === order_id ? { ...o, is_packed: !current } : o));
    }
  };

  const totalOrders = summary?.total ?? 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>

      {/* History drawer (slide-over) */}
      {historyQuery && (
        <CustomerHistoryDrawer
          query={historyQuery}
          onClose={() => setHistoryQuery(null)}
 />
      )}

      {/* Page header */}
      <div>
        <h2 style={{ fontSize: 20, fontWeight: 600, color: C.ink, marginBottom: 4 }}>
          Label Orders
        </h2>
        <p style={{ fontSize: 13, color: C.faint }}>
          Orders saved from uploaded label PDFs — view by date, filter by courier.
        </p>
      </div>

      {/* ── Repeat customers (always shown, across all dates) ──────────────── */}
      <RepeatCustomers onSelect={setHistoryQuery} />

      {/* ── Date selector ──────────────────────────────────────────────────── */}
      <Card style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: C.muted }}>
          Date
        </span>
        <Input
          type="date"
          value={selectedDate}
          max={today}
          onChange={(e) => handleDateChange(e.target.value)}
 style={{ width: 160 }}
 />
        {availDates.length > 0 && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {availDates.slice(0, 6).map((d) => (
              <button
                key={d}
                onClick={() => handleDateChange(d)}
                style={{
                  padding: "4px 12px", borderRadius: R.full, fontSize: 11, cursor: "pointer",
                  fontWeight: selectedDate === d ? 600 : 500,
                  border: `1px solid ${selectedDate === d ? C.brand : C.lineStrong}`,
                  background: selectedDate === d ? C.brandSoft : C.surface,
                  color: selectedDate === d ? C.brand : C.ink2,
                }}
 >{d}</button>
            ))}
          </div>
        )}
        {totalOrders > 0 && (
          <Badge tone="brand" style={{ marginLeft: "auto" }}>
            {totalOrders} order{totalOrders !== 1 ? "s" : ""} on {selectedDate}
          </Badge>
        )}
      </Card>

      {/* Empty state */}
      {!loading && totalOrders === 0 && (
        <Card style={{ textAlign: "center", padding: "50px 32px", color: C.faint }}>
          <Icon name="inbox" size={28} style={{ marginBottom: 12, marginInline: "auto" }} />
          <p style={{ fontSize: 16, fontWeight: 500 }}>No label orders for {selectedDate}</p>
          <p style={{ fontSize: 13, marginTop: 6 }}>
            Upload a labels PDF from the <strong>Labels</strong> tab — it will be saved here automatically.
          </p>
        </Card>
      )}

      {totalOrders > 0 && summary && (
        <>
          {/* Courier breakdown */}
          <Card title={<>Courier Breakdown — {selectedDate}</>}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 10 }}>
              {(summary.courier_summary || []).map((row) => {
                const active = courierFilter === row.courier_name;
                const style  = cs(row.courier_name);
                return (
                  <div
                    key={row.courier_name}
                    onClick={() => setCourierFilter(active ? "" : row.courier_name)}
                    style={{
                      padding: "10px 16px", borderRadius: R.md, cursor: "pointer",
                      background: active ? style.bg : C.surface,
                      border: `${active ? 2 : 1}px solid ${active ? style.fg : style.border}`,
                    }}
                    onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = style.bg; }}
                    onMouseLeave={(e) => { if (!active) e.currentTarget.style.background = C.surface; }}
 >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontWeight: 600, color: style.fg, fontSize: 14 }}>{row.courier_name || "Unknown"}</span>
                      <span style={{ fontSize: 24, fontWeight: 600, color: style.fg }}>{row.count}</span>
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                      <span style={{ fontSize: 11, color: C.good, fontWeight: 500 }}>{row.prepaid}</span>
                      <span style={{ fontSize: 11, color: C.faint }}>·</span>
                      <span style={{ fontSize: 11, color: C.warn, fontWeight: 500 }}>₹ {row.cod}</span>
                      <span style={{ fontSize: 11, color: C.faint }}>·</span>
                      <span style={{ fontSize: 11, color: C.info, fontWeight: 500 }}>×{row.total_items}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            {courierFilter && (
              <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12, color: C.muted }}>Filtered:</span>
                <Tag bg={cs(courierFilter).bg} fg={cs(courierFilter).fg} border={cs(courierFilter).border}>
                  {courierFilter}
                </Tag>
                <button onClick={() => setCourierFilter("")} style={{
                  padding: "3px 10px", borderRadius: R.sm, border: `1px solid ${C.lineStrong}`,
                  background: C.surface, color: C.muted, fontSize: 11, cursor: "pointer",
                }}>Clear</button>
              </div>
            )}
          </Card>

          {/* SKU summary */}
          <Card title={<>SKU Summary — {selectedDate}</>}>

              <Table>
                <thead>
                  <tr>
                    {["#", "SKU", "Orders", "Total Items"].map((h, i) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(summary.sku_summary || []).map((row, i) => (
                    <tr key={row.sku || i}
 >
                      <Td muted style={{ width: 36 }}>{i + 1}</Td>
                      <td>
                        <Badge tone="brand">
                          {row.sku || "—"}
                        </Badge>
                      </td>
                      <Td num strong>{row.count}</Td>
                      <Td num tone="info">{row.total_items}</Td>
                    </tr>
                  ))}
                  {(summary.sku_summary || []).length === 0 && (
                    <tr><Td colSpan={4} muted style={{ textAlign: "center" }}>No data</Td></tr>
                  )}
                </tbody>
              </Table>

          </Card>

          {/* All orders table */}
          <Card>
            <SectionTitle count={orderTotal}>{`All Orders${courierFilter ? ` — ${courierFilter}` : ""}`}</SectionTitle>

            {loading ? (
              <div style={{ textAlign: "center", padding: 40, color: C.faint }}>Loading…</div>
            ) : (
              <>

                  <Table>
                    <thead>
                      <tr>
                        {["Order ID", "Customer", "City / State", "Courier", "AWB", "Payment", "SKU", "Qty", "Order Date", "Packed"].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {orders.map((r, i) => {
                        const style = cs(r.courier_name);
                        return (
                          <tr
                            key={r.order_id}
 style={{ cursor: "pointer" }}
                            onClick={() => setHistoryQuery({ name: r.customer_name, pincode: r.customer_pincode })}
                            title={r.is_blocked ? "⚠ BLOCKED CUSTOMER — " + r.customer_name : "Click to view customer history"}
 >
                            <Td muted style={{ fontFamily: MONO }}>
                              …{r.order_id.slice(-14)}
                            </Td>
                            <td style={{ maxWidth: 160 }}>
                              <div style={{ display: "flex", flexDirection: "column", gap: 2, maxWidth: 140 }}>
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {r.customer_name || "—"}
                                </span>
                                {r.is_blocked && (
                                  <Badge tone="bad" style={{ width: "fit-content" }}>
                                    BLOCKED
                                  </Badge>
                                )}
                              </div>
                            </td>
                            <Td nowrap>
                              <span style={{ color: C.ink2 }}>{r.customer_city || "—"}</span>
                              {r.customer_state && <span style={{ color: C.faint }}>, {r.customer_state}</span>}
                            </Td>
                            <td>
                              <Tag bg={style.bg} fg={style.fg} border={style.border}>{r.courier_name || "—"}</Tag>
                            </td>
                            <Td nowrap muted style={{ fontFamily: MONO }}>
                              {r.awb_number || "—"}
                            </Td>
                            <td>
                              {r.payment_type === "Prepaid"
                                ? <Tag bg={C.goodSoft} fg={C.good} border={C.goodLine}>Prepaid</Tag>
                                : r.payment_type === "COD"
                                ? <Tag bg={C.warnSoft} fg={C.warn} border={C.warnLine}>COD</Tag>
                                : <span style={{ color: C.lineStrong }}>—</span>}
                            </td>
                            <td>
                              {r.sku
                                ? <Badge tone="brand">{r.sku}</Badge>
                                : <span style={{ color: C.lineStrong }}>—</span>}
                            </td>
                            <td style={{ textAlign: "center" }}>
                              {r.qty > 1
                                ? <Tag bg={C.warnSoft} fg={C.warn} border={C.warnLine}>×{r.qty}</Tag>
                                : <span style={{ color: C.faint, fontSize: 12 }}>1</span>}
                            </td>
                            <Td nowrap muted>
                              {r.order_date || "—"}
                            </Td>
                            <td onClick={(e) => handleTogglePacked(e, r.order_id, r.is_packed)}>
                              <button style={{
                                padding: "3px 10px", borderRadius: R.full, fontSize: 11,
                                cursor: "pointer", fontWeight: 500,
                                background: r.is_packed ? C.goodSoft  : C.surface,
                                color:      r.is_packed ? C.good       : C.faint,
                                border:     `1px solid ${r.is_packed ? C.goodLine : C.lineStrong}`,
                              }}>
                                {r.is_packed ? "Packed" : "Not Packed"}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                      {orders.length === 0 && (
                        <tr>
                          <Td colSpan={10} muted style={{ textAlign: "center" }}>
                            No orders found
                          </Td>
                        </tr>
                      )}
                    </tbody>
                  </Table>

                <Pagination page={page} total={orderTotal} pageSize={PAGE_SIZE} onChange={setPage} />
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
