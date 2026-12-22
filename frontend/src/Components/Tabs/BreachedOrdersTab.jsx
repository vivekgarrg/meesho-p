import React, { useEffect, useState } from "react";
import { Alert, Badge, Button, C, Card, Chip, Field, Icon, MONO, Select, Spinner, Table, Td, Th } from "../../ui";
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
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: "9px" }}>
          <Icon name="alert" size={20} style={{ color: C.warn }} />
          <div style={{ fontSize: 20, fontWeight: 600, color: C.ink }}>Breached Orders</div>
        </div>
        <div style={{ fontSize: 12, color: C.faint, marginTop: "3px" }}>
          Still "Ready to Ship" {data?.breach_days ?? 2}+ days after the order date — download the sheet and
          upload it straight to Meesho to raise a non-pickup escalation.
        </div>
      </div>

      {error && <Alert tone="bad" onClose={() => setError("")}>{error}</Alert>}

      <Card>
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center" }}>
          <Field label="Courier" style={{ minWidth: 180 }}><Select value={courier} onChange={(e) => setCourier(e.target.value)}>
            <option value="">All couriers ({rows.length || data?.total || 0})</option>
            {couriers.map((c) => (
              <option key={c} value={c}>{c} ({data.by_courier[c]})</option>
            ))}
          </Select></Field>
          <Button variant="quiet" onClick={download} disabled={downloading || !rows.length}>
            <Icon name="download" size={20} style={{ mr: "6px" }} />
            {downloading ? "Preparing…" : `Download ${courier ? `${courier} ` : ""}sheet`}
          </Button>
          <div style={{ fontSize: 11, color: C.faint }}>
            Matches Meesho's own "orders not picked up" template — one Sub Order Num column, ready to re-upload.
          </div>
        </div>

        {!!couriers.length && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "12px" }}>
            {couriers.map((c) => (
              <Chip key={c} active={c === courier} onClick={() => setCourier(c === courier ? "" : c)}>{`${c}: ${data.by_courier[c]}`}</Chip>
            ))}
          </div>
        )}
      </Card>

      {loading ? (
        <div style={{ display: "flex", justifyContent: "center", padding: "40px" }}><Spinner /></div>
      ) : (
        <Card pad={false}>
          <div style={{ padding: "12px 16px", borderBottom: `1px solid ${C.sunken}`, fontWeight: 600, fontSize: 13, color: C.ink }}>
            Breached orders ({rows.length})
          </div>
          <div style={{ overflowX: "auto", maxHeight: 480 }}>
            <Table dense>
              <thead>
                <tr>
                  <Th>Sub Order No</Th>
                  <Th>Order Date</Th>
                  <Th num>Days Breached</Th>
                  <Th>SKU</Th>
                  <Th>Product</Th>
                  <Th>Courier</Th>
                  <Th>State</Th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>
                    Nothing breached right now.
                  </Td></tr>
                ) : rows.map((r) => (
                  <tr key={r.sub_order_no}>
                    <Td style={{ fontFamily: MONO }}>{r.sub_order_no}</Td>
                    <Td>{r.order_date}</Td>
                    <Td num>
                      <Badge tone="bad">{r.days_breached}</Badge>
                    </Td>
                    <Td style={{ fontFamily: MONO }}>{r.sku || "—"}</Td>
                    <Td nowrap style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {r.product_name || "—"}
                    </Td>
                    <Td>{r.courier_name || <span style={{ color: C.faint }}>Unknown</span>}</Td>
                    <Td>{r.customer_state || "—"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
    </div>
  );
}
