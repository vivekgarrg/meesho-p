import React, { useState, useEffect, useMemo } from "react";
import { Card, Code, Count, OrderStatus, ProductCell, SearchInput, Stack, Stat, StatGrid, Toolbar, dayLabel, fmt, num } from "../../ui";
import { API } from "../../lib/apiBase";
import { PAGE_SIZE as pageSize } from "../../lib/helper";
import { useDateFilter } from "../../contexts/DateFilterContext";

import { DataGrid } from "../../ui/DataGrid";

const PAGE_SIZE = pageSize;

/** Orders placed, with no payment record from Meesho yet. */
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

  const columns = [
    { field: "order_date", headerName: "Ordered", width: 130, renderCell: ({ value }) => dayLabel(value) },
    { field: "sub_order_no", headerName: "Sub-order", width: 200, renderCell: ({ value }) => <Code>{value}</Code> },
    { field: "sku", headerName: "Product", flex: 1, minWidth: 240, renderCell: ({ row }) => <ProductCell noImage sku={row.sku} name={row.product_name} /> },
    { field: "size", headerName: "Size", width: 90, renderCell: ({ value }) => value || "—" },
    { field: "quantity", headerName: "Units", width: 80, type: "number" },
    { field: "supplier_discounted_price", headerName: "Order value", width: 130, type: "number", renderCell: ({ value }) => fmt(value) },
    { field: "reason_for_credit_entry", headerName: "Status", width: 150, renderCell: ({ value }) => <OrderStatus status={value} /> },
    { field: "customer_state", headerName: "State", width: 150, renderCell: ({ value }) => value || "—" },
  ];

  return (
    <Stack>
      <StatGrid>
        <Stat label="Orders with no payment" value={num(data?.total)} sub={`Placed in ${filterLabel}, with nothing from Meesho yet`} loading={!data} tone={data?.total ? "warn" : undefined} />
        <Stat label="What they're worth" value={fmt(data?.total_value)} sub="At the price sold" loading={!data} />
      </StatGrid>
      <Card pad={false} title={<>Unsettled orders {data && <Count>{num(data.total)}</Count>}</>}>
        <Toolbar inCard><SearchInput value={search} onChange={setSearch} placeholder="Sub-order, SKU or product" aria-label="Search unsettled orders" /></Toolbar>
        <DataGrid
          rows={data?.results ?? []} columns={columns} getRowId={(row) => row.sub_order_no} loading={loading} autoHeight
          paginationMode="server" rowCount={data?.total ?? 0} paginationModel={{ page, pageSize: PAGE_SIZE }}
          onPaginationModelChange={(model) => setPage(model.page)} pageSizeOptions={[PAGE_SIZE]}
          localeText={{ noRowsLabel: search ? "No order matches that search." : `Every order in ${filterLabel} has a payment.` }}
 />
      </Card>
    </Stack>
  );
}
