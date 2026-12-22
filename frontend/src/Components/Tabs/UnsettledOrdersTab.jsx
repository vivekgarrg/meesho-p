import React, { useState, useEffect, useMemo } from "react";
import { Badge, C, Card, Code, MONO, R, Row, SearchInput, Stack, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { PAGE_SIZE as pageSize } from "../../lib/helper";
import { useDateFilter } from "../../contexts/DateFilterContext";

import { DataGrid } from "@mui/x-data-grid";

const PAGE_SIZE = pageSize;


// ── Main Tab ─────────────────────────────────────────────────────────────────
export function UnsettledOrdersTab() {
  const { range: activeRange, label: filterLabel } = useDateFilter();

  const [page,    setPage]    = useState(0);            // DataGrid is 0-indexed
  const [search,  setSearch]  = useState("");
  const [data,    setData]    = useState(null);
  const [loading, setLoading] = useState(true);

  // Reset to page 0 when filter or search changes
  useEffect(() => { setPage(0); }, [JSON.stringify(activeRange), search]);

  // Stable query key — prevents double fetch when page reset races activeRange change
  const queryKey = useMemo(
    () => JSON.stringify({ activeRange, page, search }),
    [activeRange, page, search]
  );

  useEffect(() => {
    setLoading(true);
    const params = { ...activeRange, page: page + 1, page_size: PAGE_SIZE }; // API is 1-indexed
    if (search) params.search = search;
    fetch(`${API}/orders/unsettled/?${new URLSearchParams(params)}`)
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, [queryKey]);

  // ── DataGrid columns ──────────────────────────────────────────────────────
  const columns = [
    {
      field: "_idx",
      headerName: "#",
      width: 60,
      sortable: false,
      renderCell: ({ api, row }) => {
        const idx = api.getRowIndexRelativeToVisibleRows(row.sub_order_no);
        return (
          <div style={{ fontSize: 12, color: C.faint }}>
            {page * PAGE_SIZE + (idx ?? 0) + 1}
          </div>
        );
      },
    },
    {
      field: "order_date",
      headerName: "Order Date",
      width: 110,
      renderCell: ({ value }) => (
        <div style={{ color: C.ink2, fontSize: 12, whiteSpace: "nowrap" }}>{value}</div>
      ),
    },
    {
      field: "sub_order_no",
      headerName: "Sub Order No",
      width: 160,
      renderCell: ({ value }) => (
        <div style={{ fontFamily: MONO, fontSize: 11, color: C.info, fontWeight: 500, background: C.infoSoft, paddingInline: 6, paddingBlock: 2, borderRadius: R.md }}>
          {value}
        </div>
      ),
    },
    {
      field: "sku",
      headerName: "SKU",
      width: 120,
      renderCell: ({ value }) => (
        <Code>{value}</Code>
      ),
    },
    {
      field: "product_name",
      headerName: "Product Name",
      flex: 1,
      minWidth: 160,
      renderCell: ({ value }) => (
        <div style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {value}
        </div>
      ),
    },
    {
      field: "size",
      headerName: "Size",
      width: 70,
      renderCell: ({ value }) => (
        <div style={{ fontSize: 13 }}>{value || "—"}</div>
      ),
    },
    {
      field: "quantity",
      headerName: "Qty",
      width: 65,
      type: "number",
      renderCell: ({ value }) => (
        <div style={{ fontFamily: MONO, fontWeight: 500, fontSize: 13 }}>{value}</div>
      ),
    },
    {
      field: "supplier_discounted_price",
      headerName: "Order Value",
      width: 120,
      type: "number",
      renderCell: ({ value }) => (
        <div style={{ fontFamily: MONO, fontWeight: 500, color: C.warn, fontSize: 13 }}>
          {fmt(value)}
        </div>
      ),
    },
    {
      field: "reason_for_credit_entry",
      headerName: "Status",
      width: 140,
      renderCell: ({ value }) => (
        <Badge>{value || "—"}</Badge>
      ),
    },
    {
      field: "customer_state",
      headerName: "State",
      width: 110,
      renderCell: ({ value }) => (
        <div style={{ color: C.muted, fontSize: 12 }}>{value || "—"}</div>
      ),
    },
  ];

  return (
    <Stack gap={16}>

      {/* Header */}
      <div>
        <div style={{ fontSize: 16, fontWeight: 600, color: C.ink, marginBottom: 4 }}>
          Unsettled Orders
        </div>
        <div style={{ fontSize: 13, color: C.faint }}>
          Orders placed but not yet settled by Meesho — no payment record found.
        </div>
      </div>

      {/* Hero summary cards */}
      {data && !loading && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <Card pad={false}>
            <div style={{ padding: 18 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, display: "block", marginBottom: 8 }}>
                Unsettled Orders — {filterLabel.toUpperCase()}
              </div>
              <div style={{ fontSize: 48, fontWeight: 600, fontFamily: MONO, color: C.bad, lineHeight: 1 }}>
                {data.total.toLocaleString()}
              </div>
              <div style={{ fontSize: 13, color: C.muted, marginTop: 6 }}>
                orders with no payment record
              </div>
            </div>
          </Card>

          <Card pad={false}>
            <div style={{ padding: 18 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, display: "block", marginBottom: 8 }}>
                At-Risk Order Value
              </div>
              <div style={{ fontSize: 36, fontWeight: 600, fontFamily: MONO, color: C.warn, lineHeight: 1 }}>
                {fmt(data.total_value)}
              </div>
              <div style={{ fontSize: 13, color: C.muted, marginTop: 6 }}>
                total discounted value of unsettled orders
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* DataGrid card */}
      <Card pad={false}>
        <Row gap={12} style={{ padding: "14px 20px 10px", justifyContent: "space-between" }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>
            Unsettled Orders{data ? ` — ${data.total.toLocaleString()} total` : ""}
          </div>
          <SearchInput value={search} onChange={setSearch} placeholder="Search order no, SKU, product…" style={{ width: 260 }} />
        </Row>

        <DataGrid
          rows={data?.results ?? []}
          columns={columns}
          getRowId={(row) => row.sub_order_no}
          rowHeight={52}
          loading={loading}
          autoHeight
          // Server-side pagination
          paginationMode="server"
          rowCount={data?.total ?? 0}
          paginationModel={{ page, pageSize: PAGE_SIZE }}
          onPaginationModelChange={(model) => setPage(model.page)}
          pageSizeOptions={[PAGE_SIZE]}
          disableRowSelectionOnClick
          sx={{
            border: 0,
            borderTop: `1px solid ${C.line}`,
            "& .MuiDataGrid-columnHeaders": { bgcolor: C.subtle },
            "& .MuiDataGrid-cell": { alignItems: "center" },
            "& .MuiDataGrid-overlayWrapper": { minHeight: 120 },
          }}
          localeText={{
            noRowsLabel: search
              ? "No orders matching search"
              : "No unsettled orders for this period",
          }}
 />
      </Card>
    </Stack>
  );
}
