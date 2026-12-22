import React, { useEffect, useState } from "react";
import { C, Icon, MONO, R, Spinner } from "../../ui";
import { API } from "../../lib/apiBase";
import { Alert, Box, Button, Chip, MenuItem, Paper, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";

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
    <Box sx={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: "9px" }}>
          <Icon name="alert" size={20} style={{ color: C.warn }} />
          <Typography sx={{ fontSize: 20, fontWeight: 600, color: C.ink }}>Breached Orders</Typography>
        </Box>
        <Typography sx={{ fontSize: 12, color: C.faint, mt: "3px" }}>
          Still "Ready to Ship" {data?.breach_days ?? 2}+ days after the order date — download the sheet and
          upload it straight to Meesho to raise a non-pickup escalation.
        </Typography>
      </Box>

      {error && <Alert severity="error" sx={{ borderRadius: R.md }} onClose={() => setError("")}>{error}</Alert>}

      <Paper elevation={0} sx={{ border: `1px solid ${C.line}`, borderRadius: R.lg, p: "16px 18px" }}>
        <Box sx={{ display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center" }}>
          <TextField select size="small" label="Courier" value={courier}
            onChange={(e) => setCourier(e.target.value)}
            sx={{ minWidth: 180, "& .MuiInputBase-input": { fontSize: 13 } }}>
            <MenuItem value="">All couriers ({rows.length || data?.total || 0})</MenuItem>
            {couriers.map((c) => (
              <MenuItem key={c} value={c}>{c} ({data.by_courier[c]})</MenuItem>
            ))}
          </TextField>
          <Button onClick={download} disabled={downloading || !rows.length}
            sx={{ textTransform: "none", fontWeight: 600, fontSize: 14, px: "22px", py: "9px",
                  color: C.onBrand, bgcolor: C.brand, borderRadius: R.md,
                  "&:hover": { bgcolor: C.brand, filter: "brightness(0.94)" },
                  "&.Mui-disabled": { bgcolor: C.lineStrong, color: C.onBrand } }}>
            <Icon name="download" size={20} style={{ mr: "6px" }} />
            {downloading ? "Preparing…" : `Download ${courier ? `${courier} ` : ""}sheet`}
          </Button>
          <Typography sx={{ fontSize: 11, color: C.faint }}>
            Matches Meesho's own "orders not picked up" template — one Sub Order Num column, ready to re-upload.
          </Typography>
        </Box>

        {!!couriers.length && (
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: "6px", mt: "12px" }}>
            {couriers.map((c) => (
              <Chip key={c} label={`${c}: ${data.by_courier[c]}`} size="small"
                onClick={() => setCourier(c === courier ? "" : c)}
                sx={{
                  fontSize: 12, fontWeight: 500,
                  bgcolor: c === courier ? C.brand : C.sunken,
                  color: c === courier ? C.onBrand : C.ink2,
                  cursor: "pointer",
                }} />
            ))}
          </Box>
        )}
      </Paper>

      {loading ? (
        <Box sx={{ display: "flex", justifyContent: "center", p: "40px" }}><Spinner /></Box>
      ) : (
        <Paper elevation={0} sx={{ border: `1px solid ${C.line}`, borderRadius: R.lg, overflow: "hidden" }}>
          <Box sx={{ p: "12px 16px", borderBottom: `1px solid ${C.sunken}`, fontWeight: 600, fontSize: 13, color: C.ink }}>
            Breached orders ({rows.length})
          </Box>
          <Box sx={{ overflowX: "auto", maxHeight: 480 }}>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell>Sub Order No</TableCell>
                  <TableCell>Order Date</TableCell>
                  <TableCell align="right">Days Breached</TableCell>
                  <TableCell>SKU</TableCell>
                  <TableCell>Product</TableCell>
                  <TableCell>Courier</TableCell>
                  <TableCell>State</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow><TableCell colSpan={7} align="center" sx={{ color: C.faint, py: 4 }}>
                    Nothing breached right now.
                  </TableCell></TableRow>
                ) : rows.map((r) => (
                  <TableRow key={r.sub_order_no}>
                    <TableCell sx={{ fontFamily: MONO }}>{r.sub_order_no}</TableCell>
                    <TableCell>{r.order_date}</TableCell>
                    <TableCell align="right">
                      <Chip label={r.days_breached} size="small"
                        sx={{ fontSize: 11, fontWeight: 600, bgcolor: C.badSoft, color: C.bad }} />
                    </TableCell>
                    <TableCell sx={{ fontFamily: MONO }}>{r.sku || "—"}</TableCell>
                    <TableCell sx={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {r.product_name || "—"}
                    </TableCell>
                    <TableCell>{r.courier_name || <span style={{ color: C.faint }}>Unknown</span>}</TableCell>
                    <TableCell>{r.customer_state || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        </Paper>
      )}
    </Box>
  );
}
