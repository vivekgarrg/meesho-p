import React, { useState, useEffect, useMemo } from "react";
import { C, Icon, MONO, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import {
  Box, Card, CardContent, Chip, Paper,
  TextField, Typography, InputAdornment, ToggleButton, ToggleButtonGroup,
} from "@mui/material";
import { DataGrid } from "@mui/x-data-grid";
import { PAGE_SIZE as pageSize } from "../../lib/helper";
import { useDateFilter } from "../../contexts/DateFilterContext";

const PAGE_SIZE = pageSize;

// ── Summary card ──────────────────────────────────────────────────────────────
function SummaryCard({ title, count, value, valueLabel, color }) {
  return (
    <Card variant="outlined" sx={{ flex: "1 1 240px" }}>
      <CardContent>
        <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary", display: "block", mb: 1 }}>
          {title}
        </Typography>
        <Typography sx={{ fontSize: 40, fontWeight: 600, fontFamily: MONO, color, lineHeight: 1 }}>
          {(count ?? 0).toLocaleString()}
        </Typography>
        <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.75 }}>
          {valueLabel}: {fmt(value ?? 0)}
        </Typography>
      </CardContent>
    </Card>
  );
}

// ── Orders-without-payment columns ────────────────────────────────────────────
const ORDER_COLS = [
  {
    field: "order_date", headerName: "Date", width: 110,
    renderCell: ({ value }) => <Typography sx={{ fontSize: 12, color: C.muted }}>{value}</Typography>,
  },
  {
    field: "sub_order_no", headerName: "Sub Order No", width: 160,
    renderCell: ({ value }) => (
      <Typography sx={{ fontFamily: MONO, fontSize: 11, color: C.info, fontWeight: 500, bgcolor: C.infoSoft, px: 0.75, py: 0.25, borderRadius: 1 }}>
        {value}
      </Typography>
    ),
  },
  {
    field: "sku", headerName: "SKU", width: 120,
    renderCell: ({ value }) => value ? (
      <Chip label={value} size="small" sx={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, bgcolor: C.brandSoft, color: C.brand }} />
    ) : <Typography sx={{ color: C.lineStrong }}>—</Typography>,
  },
  {
    field: "product_name", headerName: "Product", flex: 1, minWidth: 160,
    renderCell: ({ value }) => <Typography variant="body2" noWrap sx={{ color: C.ink2, fontSize: 12 }}>{value || "—"}</Typography>,
  },
  {
    field: "reason_for_credit_entry", headerName: "Status", width: 130,
    renderCell: ({ value }) => (
      <Chip label={value || "—"} size="small"
        sx={{
          fontWeight: 500, fontSize: 11,
          bgcolor: value === "DELIVERED" ? C.goodLine : value === "SHIPPED" ? C.infoSoft : C.badSoft,
          color:   value === "DELIVERED" ? C.good : value === "SHIPPED" ? C.info : C.bad,
        }} />
    ),
  },
  {
    field: "supplier_discounted_price", headerName: "Order Value", width: 120, type: "number",
    renderCell: ({ value }) => (
      <Typography sx={{ fontFamily: MONO, fontWeight: 500, color: "warning.main", fontSize: 13 }}>{fmt(value)}</Typography>
    ),
  },
  {
    field: "customer_state", headerName: "State", width: 110,
    renderCell: ({ value }) => <Typography sx={{ fontSize: 12, color: C.muted }}>{value || "—"}</Typography>,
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
      <Typography sx={{ fontFamily: MONO, fontSize: 11, color: C.info, fontWeight: 500, bgcolor: C.infoSoft, px: 0.75, py: 0.25, borderRadius: 1 }}>
        {value}
      </Typography>
    ),
  },
  {
    field: "supplier_sku", headerName: "SKU", width: 120,
    renderCell: ({ value }) => value ? (
      <Chip label={value} size="small" sx={{ fontFamily: MONO, fontSize: 11, fontWeight: 500, bgcolor: C.brandSoft, color: C.brand }} />
    ) : <Typography sx={{ color: C.lineStrong }}>—</Typography>,
  },
  {
    field: "product_name", headerName: "Product", flex: 1, minWidth: 160,
    renderCell: ({ value }) => <Typography variant="body2" noWrap sx={{ color: C.ink2, fontSize: 12 }}>{value || "—"}</Typography>,
  },
  {
    field: "live_order_status", headerName: "Status", width: 130,
    renderCell: ({ value }) => <Chip label={value || "—"} size="small" sx={{ fontWeight: 500, fontSize: 11 }} />,
  },
  {
    field: "final_settlement_amount", headerName: "Settlement", width: 120, type: "number",
    renderCell: ({ value }) => {
      const n = Number(value || 0);
      return <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: n < 0 ? C.bad : C.good }}>{fmt(n)}</Typography>;
    },
  },
  {
    field: "total_sale_amount", headerName: "Sale Amount", width: 120, type: "number",
    renderCell: ({ value }) => <Typography sx={{ fontFamily: MONO, fontSize: 13 }}>{fmt(value)}</Typography>,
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
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      {/* Header */}
      <Box>
        <Typography variant="h6" sx={{ fontWeight: 600, color: C.ink, mb: 0.5 }}>
          Payment ↔ Order Mismatch
        </Typography>
        <Typography variant="body2" sx={{ color: C.faint }}>
          Identify gaps: orders with no payment record, and payments with no matching order.
        </Typography>
      </Box>

      {/* Summary cards */}
      {data && (
        <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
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
        </Box>
      )}

      {/* View toggle + search */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
        <ToggleButtonGroup exclusive size="small" value={view} onChange={(_, v) => v && setView(v)}>
          <ToggleButton value="orders">
            Orders without Payment ({data?.orders_no_payment?.count ?? "…"})
          </ToggleButton>
          <ToggleButton value="payments">
            Payments without Order ({data?.payments_no_order?.count ?? "…"})
          </ToggleButton>
        </ToggleButtonGroup>
        <TextField
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search order no, SKU…"
          size="small"
          sx={{ width: 260 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon name="search" size={18} style={{ color: "text.disabled" }} />
              </InputAdornment>
            ),
          }}
 />
      </Box>

      {/* DataGrid */}
      <Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden" }}>
        <Box sx={{ p: "10px 20px 8px", borderBottom: `1px solid ${C.line}` }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 600, color: C.ink }}>
            {view === "orders" ? "Orders without Payment" : "Payments without Order"}
            {" — "}{filterLabel}
            {data ? ` — ${data.total.toLocaleString()} total` : ""}
          </Typography>
        </Box>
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
      </Paper>
    </Box>
  );
}
