import React, { useEffect, useState } from "react";
import { Alert, Badge, Button, Card, Code, Columns, FilterChips, Loading, Toolbar, dayLabel, num } from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * BREACHED ORDERS
 *
 * "Breached" = still Ready to Ship, more than the configured number of days
 * (see backend BREACH_DAYS) after order_date, with no resolution
 * (Delivered/RTO/Cancelled/etc.) yet. There's no real pickup-confirmation
 * event anywhere in this app's data, so this is deliberately an inference
 * off what Meesho's own Orders export already reports — see
 * backend/meesho_app/views.py's breached_orders_list docstring.
 *
 * The export button downloads a .xlsx in the exact shape of Meesho's own
 * "orders not picked up" bulk-action template (one "Sub Order Num" column),
 * so it can be uploaded straight back to Meesho with no editing.
 */

export function BreachedOrdersTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [courier, setCourier] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");

  const load = () => {
    setLoading(true);
    const p = new URLSearchParams(courier ? { courier } : {});
    fetch(`${API}/orders/breached/?${p}`)
      .then((r) => r.json())
      .then((d) => setData(d))
      .catch(() => setError("Could not reach the server — is the backend running?"))
      .finally(() => setLoading(false));
  };

  useEffect(load, [courier]); // eslint-disable-line

  const download = async () => {
    setDownloading(true); setError("");
    try {
      const p = new URLSearchParams(courier ? { courier } : {});
      const res = await fetch(`${API}/orders/breached/export/?${p}`);
      if (!res.ok) { setError("Could not generate that file."); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "My-orders-are-not-picked-up-yet.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError("Network error while downloading.");
    } finally {
      setDownloading(false);
    }
  };

  const rows = data?.results || [];
  const couriers = Object.keys(data?.by_courier || {}).sort((a, b) => (data.by_courier[b] - data.by_courier[a]));

  return (
    <Card pad={false} title={`Not picked up in time${data ? ` (${num(rows.length)})` : ""}`}
      desc={`Still “Ready to ship” ${data?.breach_days ?? 2} or more days after the order date. Download the sheet and upload it to Meesho as it is: it's their own “orders not picked up” template.`}
      actions={<Button variant="primary" icon="download" onClick={download} loading={downloading} disabled={!rows.length}>{`Download ${courier ? `${courier} ` : ""}sheet`}</Button>}>
      {error && <div className="ui-pad"><Alert tone="bad" onClose={() => setError("")}>{error}</Alert></div>}
      {couriers.length > 0 && (
        <Toolbar inCard>
          <FilterChips value={courier} onChange={setCourier} options={[{ value: "", label: "All couriers" }, ...couriers.map((c) => ({ value: c, label: c, count: data.by_courier[c] }))]} />
        </Toolbar>
      )}
      {loading ? <Loading /> : (
        <Columns maxHeight={520} minWidth={860} rows={rows} rowKey={(r) => r.sub_order_no} empty="Nothing is late right now."
          cols={[
            { label: "Order", render: (r) => <Code>{r.sub_order_no}</Code> },
            { label: "Ordered", nowrap: true, render: (r) => dayLabel(r.order_date) },
            { label: "Days late", num: true, render: (r) => <Badge tone="bad">{r.days_breached}</Badge> },
            { label: "SKU", render: (r) => (r.sku ? <Code>{r.sku}</Code> : "—") },
            { label: "Product", render: (r) => r.product_name || "—" },
            { label: "Courier", render: (r) => r.courier_name || <span className="ui-faint">Unknown</span> },
            { label: "State", render: (r) => r.customer_state || "—" },
          ]} />
      )}
    </Card>
  );
}
