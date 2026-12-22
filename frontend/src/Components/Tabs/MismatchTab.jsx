import React, { useState, useEffect, useMemo } from "react";
import { Badge, C, Card, Code, MONO, R, Row, SearchInput, Stack, fmt, num } from "../../ui";
import { API } from "../../lib/apiBase";
import { ToggleButton, ToggleButtonGroup } from "@mui/material";
import { DataGrid } from "@mui/x-data-grid";
import { PAGE_SIZE as pageSize } from "../../lib/helper";
import { useDateFilter } from "../../contexts/DateFilterContext";

const PAGE_SIZE = pageSize;

// ── Summary card ──────────────────────────────────────────────────────────────
function SummaryCard({ title, count, value, valueLabel, color }) {
  return (
    <Card pad={false} style={{ flex: "1 1 240px" }}>
      <div style={{ padding: 18 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, display: "block", marginBottom: 8 }}>
          {title}
        </div>
        <div style={{ fontSize: 40, fontWeight: 600, fontFamily: MONO, color, lineHeight: 1 }}>
          {num(count ?? 0)}
        </div>
        <div style={{ fontSize: 13, color: C.muted, marginTop: 6 }}>
          {valueLabel}: {fmt(value ?? 0)}
        </div>
      </div>
    </Card>
  );
}

// ── Orders-without-payment columns ────────────────────────────────────────────
const ORDER_COLS = [
  {
    field: "order_date", headerName: "Date", width: 110,
    renderCell: ({ value }) => <div style={{ fontSize: 12, color: C.muted }}>{value}</div>,
  },
  {
    field: "sub_order_no", headerName: "Sub Order No", width: 160,
    renderCell: ({ value }) => (
      <div style={{ fontFamily: MONO, fontSize: 11, color: C.info, fontWeight: 500, background: C.infoSoft, paddingInline: 6, paddingBlock: 2, borderRadius: R.md }}>
        {value}
      </div>
    ),
  },
  {
    field: "sku", headerName: "SKU", width: 120,
    renderCell: ({ value }) => value ? (
      <Code>{value}</Code>
    ) : <div style={{ color: C.lineStrong }}>—</div>,
  },
  {
    field: "product_name", headerName: "Product", flex: 1, minWidth: 160,
    renderCell: ({ value }) => <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.ink2, fontSize: 12 }}>{value || "—"}</div>,
  },
  {
    field: "reason_for_credit_entry", headerName: "Status", width: 130,
    renderCell: ({ value }) => (
      <Badge tone={value === "DELIVERED" ? "good" : value === "SHIPPED" ? "info" : "bad"}>{value || "—"}</Badge>
    ),
  },
  {
    field: "supplier_discounted_price", headerName: "Order Value", width: 120, type: "number",
    renderCell: ({ value }) => (
      <div style={{ fontFamily: MONO, fontWeight: 500, color: C.warn, fontSize: 13 }}>{fmt(value)}</div>
    ),
  },
  {
    field: "customer_state", headerName: "State", width: 110,
    renderCell: ({ value }) => <div style={{ fontSize: 12, color: C.muted }}>{value || "—"}</div>,
  },
];

// ── Payments-without-order columns ────────────────────────────────────────────
const PAYMENT_COLS = [
  {
    field: "order_date", headerName: "Date", width: 110,
    valueFormatter: (v) => (v || "").slice(0, 10),
  },
  {
    field: "sub_order_no", headerName: "Sub Order No", width: 160,
    renderCell: ({ value }) => (
      <div style={{ fontFamily: MONO, fontSize: 11, color: C.info, fontWeight: 500, background: C.infoSoft, paddingInline: 6, paddingBlock: 2, borderRadius: R.md }}>
        {value}
      </div>
    ),
  },
  {
    field: "supplier_sku", headerName: "SKU", width: 120,
    renderCell: ({ value }) => value ? (
      <Code>{value}</Code>
    ) : <div style={{ color: C.lineStrong }}>—</div>,
  },
  {
    field: "product_name", headerName: "Product", flex: 1, minWidth: 160,
    renderCell: ({ value }) => <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.ink2, fontSize: 12 }}>{value || "—"}</div>,
  },
  {
    field: "live_order_status", headerName: "Status", width: 130,
    renderCell: ({ value }) => <Badge>{value || "—"}</Badge>,
  },
  {
    field: "final_settlement_amount", headerName: "Settlement", width: 120, type: "number",
    renderCell: ({ value }) => {
      const n = Number(value || 0);
      return <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: n < 0 ? C.bad : C.good }}>{fmt(n)}</div>;
    },
  },
  {
    field: "total_sale_amount", headerName: "Sale Amount", width: 120, type: "number",
    renderCell: ({ value }) => <div style={{ fontFamily: MONO, fontSize: 13 }}>{fmt(value)}</div>,
  },
];

// ── Main component ────────────────────────────────────────────────────────────
export function MismatchTab() {
  const { range: activeRange, label: filterLabel } = useDateFilter();
  const [view,        setView]        = useState("orders");  // "orders" | "payments"
  const [page,        setPage]        = useState(0);
  const [search,      setSearch]      = useState("");
  const [data,        setData]        = useState(null);
  const [loading,     setLoading]     = useState(true);

  useEffect(() => { setPage(0); }, [JSON.stringify(activeRange), search, view]);

  const queryKey = useMemo(
    () => JSON.stringify({ activeRange, page, search, view }),
    [activeRange, page, search, view],
  );

  useEffect(() => {
    setLoading(true);
    const params = { ...activeRange, page: page + 1, page_size: PAGE_SIZE, view };
    if (search) params.search = search;
    fetch(`${API}/orders/payment-mismatch/?${new URLSearchParams(params)}`)
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, [queryKey]);

  return (
    <Stack gap={16}>
      {/* Header */}
      <div>
        <div style={{ fontSize: 16, fontWeight: 600, color: C.ink, marginBottom: 4 }}>
          Payment ↔ Order Mismatch
        </div>
        <div style={{ fontSize: 13, color: C.faint }}>
          Identify gaps: orders with no payment record, and payments with no matching order.
        </div>
      </div>

      {/* Summary cards */}
      {data && (
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <SummaryCard
            title="Orders Without Payment" color={C.bad}
            count={data.orders_no_payment?.count}
            value={data.orders_no_payment?.total_value}
            valueLabel="At-risk value"
 />
          <SummaryCard
            title="Payments Without Order" color={C.warn}
            count={data.payments_no_order?.count}
            value={data.payments_no_order?.total_settlement}
            valueLabel="Settlement amount"
 />
        </div>
      )}

      {/* View toggle + search */}
      <Row gap={16}>
        <ToggleButtonGroup exclusive size="small" value={view} onChange={(_, v) => v && setView(v)}>
          <ToggleButton value="orders">
            Orders without Payment ({data?.orders_no_payment?.count ?? "…"})
          </ToggleButton>
          <ToggleButton value="payments">
            Payments without Order ({data?.payments_no_order?.count ?? "…"})
          </ToggleButton>
        </ToggleButtonGroup>
        <SearchInput value={search} onChange={setSearch} placeholder="Search order no, SKU…" style={{ width: 260 }} />
      </Row>

      {/* DataGrid */}
      <Card pad={false}>
        <div style={{ padding: "10px 20px 8px", borderBottom: `1px solid ${C.line}` }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>
            {view === "orders" ? "Orders without Payment" : "Payments without Order"}
            {" — "}{filterLabel}
            {data ? ` — ${data.total.toLocaleString()} total` : ""}
          </div>
        </div>
        <DataGrid
          rows={data?.results ?? []}
          columns={view === "orders" ? ORDER_COLS : PAYMENT_COLS}
          getRowId={(row) => row.sub_order_no + (row.payment_date || "") + (row.live_order_status || "")}
          rowHeight={52}
          loading={loading}
          autoHeight
          paginationMode="server"
          rowCount={data?.total ?? 0}
          paginationModel={{ page, pageSize: PAGE_SIZE }}
          onPaginationModelChange={(m) => setPage(m.page)}
          pageSizeOptions={[PAGE_SIZE]}
          disableRowSelectionOnClick
          sx={{
            border: 0,
            borderTop: `1px solid ${C.line}`,
            "& .MuiDataGrid-columnHeaders": { bgcolor: C.subtle },
            "& .MuiDataGrid-cell": { alignItems: "center" },
            "& .MuiDataGrid-overlayWrapper": { minHeight: 120 },
          }}
          localeText={{ noRowsLabel: "No mismatches found for this period" }}
 />
      </Card>
    </Stack>
  );
}
