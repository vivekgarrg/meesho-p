import React, { useState, useEffect, useMemo } from "react";
import { Card, Code, Count, Money, OrderStatus, ProductCell, SearchInput, Stack, Stat, StatGrid, Toolbar, dayLabel, fmt, num } from "../../ui";
import { API } from "../../lib/apiBase";
import { DataGrid } from "../../ui/DataGrid";
import { PAGE_SIZE as pageSize } from "../../lib/helper";
import { useDateFilter } from "../../contexts/DateFilterContext";

const PAGE_SIZE = pageSize;

const COMMON = [
  { field: "order_date", headerName: "Ordered", width: 130, renderCell: ({ value }) => dayLabel(value) },
  { field: "sub_order_no", headerName: "Sub-order", width: 200, renderCell: ({ value }) => <Code>{value}</Code> },
];
// Orders with no payment.
const ORDER_COLS = [
  ...COMMON,
  { field: "sku", headerName: "Product", flex: 1, minWidth: 240, renderCell: ({ row }) => <ProductCell noImage sku={row.sku || "—"} name={row.product_name} /> },
  { field: "reason_for_credit_entry", headerName: "Status", width: 150, renderCell: ({ value }) => <OrderStatus status={value} /> },
  { field: "supplier_discounted_price", headerName: "Order value", width: 130, type: "number", renderCell: ({ value }) => fmt(value) },
  { field: "customer_state", headerName: "State", width: 150, renderCell: ({ value }) => value || "—" },
];
// Payments with no order.
const PAYMENT_COLS = [
  ...COMMON,
  { field: "supplier_sku", headerName: "Product", flex: 1, minWidth: 240, renderCell: ({ row }) => <ProductCell noImage sku={row.supplier_sku || "—"} name={row.product_name} /> },
  { field: "live_order_status", headerName: "Status", width: 150, renderCell: ({ value }) => <OrderStatus status={value} /> },
  { field: "total_sale_amount", headerName: "Sale", width: 130, type: "number", renderCell: ({ value }) => fmt(value) },
  { field: "final_settlement_amount", headerName: "Payment", width: 140, type: "number", renderCell: ({ value }) => <Money value={value} /> },
];

/** Orders with no payment, and payments with no order. */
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

  const a = data?.orders_no_payment, b = data?.payments_no_order;
  return (
    <Stack>
      <StatGrid>
        <Stat label="Orders without a payment" value={num(a?.count ?? 0)} sub={`Worth ${fmt(a?.total_value ?? 0)}`} loading={!data} tone={a?.count ? "warn" : undefined}
          active={view === "orders"} onClick={() => setView("orders")} />
        <Stat label="Payments without an order" value={num(b?.count ?? 0)} sub={`${fmt(b?.total_settlement ?? 0)} paid`} loading={!data} tone={b?.count ? "warn" : undefined}
          active={view === "payments"} onClick={() => setView("payments")} />
      </StatGrid>
      <Card pad={false} title={<>{view === "orders" ? "Orders without a payment" : "Payments without an order"} {data && <Count>{num(data.total)}</Count>}</>}
        desc={view === "orders" ? "In the orders you uploaded or synced, with no payment record." : "Paid by Meesho, but the order isn't here. Upload that month's orders to match them."}>
        <Toolbar inCard><SearchInput value={search} onChange={setSearch} placeholder="Sub-order or SKU" aria-label="Search" /></Toolbar>
        <DataGrid
          rows={data?.results ?? []} columns={view === "orders" ? ORDER_COLS : PAYMENT_COLS}
          getRowId={(row) => row.sub_order_no + (row.payment_date || "") + (row.live_order_status || "")} loading={loading} autoHeight
          paginationMode="server" rowCount={data?.total ?? 0} paginationModel={{ page, pageSize: PAGE_SIZE }}
          onPaginationModelChange={(m) => setPage(m.page)} pageSizeOptions={[PAGE_SIZE]}
          localeText={{ noRowsLabel: search ? "Nothing matches that search." : `Everything matches in ${filterLabel}.` }}
 />
      </Card>
    </Stack>
  );
}
