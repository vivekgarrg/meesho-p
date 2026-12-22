import React, { useState, useEffect, useCallback, useRef } from "react";
import { Badge, Button as UiButton, C, Card, Icon, Input, Loading, MONO, R, Spinner, Stat, StatGrid, Table as UiTable, Td, confirm } from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { Dialog, DialogTitle, DialogContent, DialogActions, Button, TextField, IconButton, MenuItem, Table, TableHead, TableBody, TableRow, TableCell, Tooltip } from "@mui/material";

const todayStr = () => new Date().toISOString().slice(0, 10);

const fmt2 = (n) =>
  n === null || n === undefined || n === ""
    ? "₹0.00"
    : `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const CATEGORIES = [
  { value: "packaging", label: "Packaging Material" },
  { value: "other", label: "Other Expense" },
];

const emptyItem = () => ({ description: "", category: "packaging", quantity: "1", unit_rate: "", gst_percent: "" });
const emptyInvoice = () => ({ invoice_no: "", vendor: "", title: "", date: todayStr(), notes: "", items: [emptyItem()] });

function lineAmount(it) {
  return (Number(it.quantity) || 0) * (Number(it.unit_rate) || 0);
}
function lineTotal(it) {
  const amt = lineAmount(it);
  return amt + (amt * (Number(it.gst_percent) || 0)) / 100;
}
function invoiceTotal(items) {
  return items.reduce((s, it) => s + lineTotal(it), 0);
}

// ── Invoice create/edit dialog ──
function InvoiceDialog({ open, initial, onClose, onSaved }) {
  const [form, setForm] = useState(emptyInvoice());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (open) { setForm(initial || emptyInvoice()); setErr(""); }
  }, [open, initial]);

  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setItem = (i, k, v) => setForm((f) => ({ ...f, items: f.items.map((it, j) => (j === i ? { ...it, [k]: v } : it)) }));
  const addItem = () => setForm((f) => ({ ...f, items: [...f.items, emptyItem()] }));
  const removeItem = (i) => setForm((f) => ({ ...f, items: f.items.filter((_, j) => j !== i) }));

  const total = invoiceTotal(form.items);

  const save = async () => {
    if (!form.date) return setErr("Date is required.");
    const items = form.items.filter((it) => (it.description || "").trim());
    if (items.length === 0) return setErr("Add at least one line item with a description.");
    setSaving(true); setErr("");
    try {
      const isEdit = !!(initial && initial.id);
      const url = isEdit ? `${API}/expenses/invoices/${initial.id}/` : `${API}/expenses/invoices/`;
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, items }),
      });
      if (!res.ok) throw new Error("save failed");
      onSaved();
      onClose();
    } catch {
      setErr("Could not save the invoice.");
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle sx={{ fontWeight: 600 }}>{initial && initial.id ? "Edit Invoice" : "New Expense Invoice"}</DialogTitle>
      <DialogContent dividers>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
          <TextField label="Date" type="date" size="small" value={form.date} onChange={(e) => setField("date", e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField label="Vendor" size="small" value={form.vendor} onChange={(e) => setField("vendor", e.target.value)} sx={{ flex: 1, minWidth: 160 }} />
          <TextField label="Invoice No (optional)" size="small" value={form.invoice_no} onChange={(e) => setField("invoice_no", e.target.value)} />
          <TextField label="Title (optional)" size="small" value={form.title} onChange={(e) => setField("title", e.target.value)} sx={{ flex: 1, minWidth: 160 }} />
        </div>

        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell sx={{ fontWeight: 600 }}>Description</TableCell>
              <TableCell sx={{ fontWeight: 600, width: 160 }}>Category</TableCell>
              <TableCell sx={{ fontWeight: 600, width: 90 }} align="right">Qty</TableCell>
              <TableCell sx={{ fontWeight: 600, width: 110 }} align="right">Rate</TableCell>
              <TableCell sx={{ fontWeight: 600, width: 90 }} align="right">GST %</TableCell>
              <TableCell sx={{ fontWeight: 600, width: 120 }} align="right">Amount</TableCell>
              <TableCell sx={{ width: 44 }} />
            </TableRow>
          </TableHead>
          <TableBody>
            {form.items.map((it, i) => (
              <TableRow key={i}>
                <TableCell><TextField fullWidth size="small" placeholder="e.g. Bubble wrap" value={it.description} onChange={(e) => setItem(i, "description", e.target.value)} /></TableCell>
                <TableCell>
                  <TextField select fullWidth size="small" value={it.category} onChange={(e) => setItem(i, "category", e.target.value)}>
                    {CATEGORIES.map((c) => <MenuItem key={c.value} value={c.value}>{c.label}</MenuItem>)}
                  </TextField>
                </TableCell>
                <TableCell align="right"><TextField size="small" type="number" value={it.quantity} onChange={(e) => setItem(i, "quantity", e.target.value)} inputProps={{ style: { textAlign: "right" } }} /></TableCell>
                <TableCell align="right"><TextField size="small" type="number" value={it.unit_rate} onChange={(e) => setItem(i, "unit_rate", e.target.value)} inputProps={{ style: { textAlign: "right" } }} /></TableCell>
                <TableCell align="right"><TextField size="small" type="number" value={it.gst_percent} onChange={(e) => setItem(i, "gst_percent", e.target.value)} inputProps={{ style: { textAlign: "right" } }} /></TableCell>
                <TableCell align="right" sx={{ fontFamily: MONO, fontWeight: 600 }}>{fmt2(lineTotal(it))}</TableCell>
                <TableCell><IconButton size="small" onClick={() => removeItem(i)} disabled={form.items.length === 1}><Icon name="trash" size={18} /></IconButton></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12 }}>
          <Button startIcon={<Icon name="add" />} onClick={addItem} size="small">Add line</Button>
          <div style={{ fontSize: 16, fontWeight: 600 }}>Total: <span style={{ color: C.good }}>{fmt2(total)}</span></div>
        </div>

        <TextField label="Notes" fullWidth multiline minRows={2} size="small" value={form.notes} onChange={(e) => setField("notes", e.target.value)} sx={{ mt: 2 }} />
        {err && <div style={{ color: C.bad, fontSize: 13, marginTop: 10, fontWeight: 500 }}>{err}</div>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save Invoice"}</Button>
      </DialogActions>
    </Dialog>
  );
}

// ── Main ──
export function ExpensesTab() {
  const { range, label: periodLabel } = useDateFilter();
  const [invoices, setInvoices] = useState([]);
  const [invMeta, setInvMeta] = useState({ grand_total: "0", by_category: {} });
  const [transport, setTransport] = useState([]);
  const [transportTotal, setTransportTotal] = useState("0");
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);

  const [tForm, setTForm] = useState({ date: todayStr(), amount: "", note: "" });
  const [tSaving, setTSaving] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sheetMsg, setSheetMsg] = useState(null);
  const fileRef = useRef(null);

  const dateParam = (() => {
    const p = new URLSearchParams();
    if (range.date_from) p.set("date_from", range.date_from);
    if (range.date_to) p.set("date_to", range.date_to);
    const s = p.toString();
    return s ? `?${s}` : "";
  })();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [invR, trR, smR] = await Promise.all([
        fetch(`${API}/expenses/invoices/${dateParam}`).then((r) => r.json()),
        fetch(`${API}/expenses/transport/${dateParam}`).then((r) => r.json()),
        fetch(`${API}/expenses/summary/${dateParam}`).then((r) => r.json()),
      ]);
      setInvoices(invR.results || []);
      setInvMeta({ grand_total: invR.grand_total || "0", by_category: invR.by_category || {} });
      setTransport(trR.results || []);
      setTransportTotal(trR.total_amount || "0");
      setSummary(smR);
    } finally { setLoading(false); }
  }, [dateParam]);

  useEffect(() => { load(); }, [load]);

  // Fetched as a blob rather than navigating to the URL: auth is a JWT held in
  // JS, and a plain link navigation wouldn't carry the Authorization header.
  const handleExport = async () => {
    setExporting(true);
    setSheetMsg(null);
    try {
      const res = await fetch(`${API}/expenses/export/${dateParam}`);
      if (!res.ok) {
        setSheetMsg({ type: "error", text: "Could not export the expense sheet." });
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const named = /filename="?([^"]+)"?/.exec(cd);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = named ? named[1] : "expenses.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      const n = res.headers.get("X-Expense-Rows");
      const t = res.headers.get("X-Transport-Rows");
      setSheetMsg({
        type: "success",
        text: `Exported ${n ?? "?"} expense line(s) and ${t ?? "?"} transport charge(s) for ${periodLabel}.`,
      });
    } catch {
      setSheetMsg({ type: "error", text: "Could not export the expense sheet." });
    } finally {
      setExporting(false);
    }
  };

  const handleImport = async (file) => {
    if (!file) return;
    setImporting(true);
    setSheetMsg(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${API}/expenses/import/`, { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSheetMsg({ type: "error", text: data.error || "Import failed." });
        return;
      }
      const bits = [
        `${data.invoices_created} invoice(s) added`,
        `${data.invoices_updated} updated`,
        `${data.items_written} line item(s) written`,
        `${data.transport_created} transport charge(s) added`,
        `${data.transport_updated} updated`,
      ];
      if (data.skipped_rows) bits.push(`${data.skipped_rows} row(s) skipped`);
      setSheetMsg({ type: "success", text: `Imported — ${bits.join(", ")}.`, warnings: data.warnings });
      load();
    } catch {
      setSheetMsg({ type: "error", text: "Network error during import." });
    } finally {
      setImporting(false);
    }
  };

  const deleteInvoice = async (id) => {
    if (!(await confirm("Delete this invoice?"))) return;
    await fetch(`${API}/expenses/invoices/${id}/`, { method: "DELETE" });
    load();
  };

  const addTransport = async () => {
    if (!tForm.date || !tForm.amount) return;
    setTSaving(true);
    try {
      await fetch(`${API}/expenses/transport/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: tForm.date, amount: tForm.amount, note: tForm.note }),
      });
      setTForm({ date: tForm.date, amount: "", note: "" });
      load();
    } finally { setTSaving(false); }
  };

  const deleteTransport = async (id) => {
    await fetch(`${API}/expenses/transport/${id}/`, { method: "DELETE" });
    load();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink, margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
            <Icon name="receipt" style={{ color: C.brand }} /> Expenses
          </h1>
          <p style={{ color: C.faint, fontSize: 13, margin: "4px 0 0" }}>
            Packaging material, other business costs and daily transportation — track actual cost with totals.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, color: C.faint }}>{periodLabel}</span>
          <Tooltip title="Download the current period as an Excel sheet you can edit and re-import">
            <span>
              <UiButton onClick={handleExport} disabled={exporting} variant="soft">
                {exporting
                  ? <Spinner size={13} />
                  : <Icon name="download" size={16} style={{ verticalAlign: "-3px" }} />}
                &nbsp;Export sheet
              </UiButton>
            </span>
          </Tooltip>
          <Tooltip title="Upload an edited export — rows keep their IDs, so they update instead of duplicating">
            <span>
              <UiButton onClick={() => fileRef.current?.click()} disabled={importing} >
                {importing
                  ? <Spinner size={13} />
                  : <Icon name="upload" size={16} style={{ verticalAlign: "-3px" }} />}
                &nbsp;Import sheet
              </UiButton>
            </span>
          </Tooltip>
          <input
            ref={fileRef} type="file" accept=".xlsx,.xls" style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; handleImport(f); }}
 />
          <UiButton icon="add" onClick={() => { setEditing(null); setDialogOpen(true); }} variant="primary">New Invoice</UiButton>
        </div>
      </div>

      {/* Export / import result */}
      {sheetMsg && (
        <div style={{
          padding: "12px 18px", borderRadius: R.md, fontSize: 13, fontWeight: 500,
          background: sheetMsg.type === "success" ? C.goodSoft : C.badSoft,
          color:      sheetMsg.type === "success" ? C.good : C.bad,
          border: `1px solid ${sheetMsg.type === "success" ? C.goodLine : C.badLine}`,
          display: "flex", alignItems: "flex-start", gap: 8,
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {sheetMsg.text}
            {!!sheetMsg.warnings?.length && (
              <ul style={{ margin: "6px 0 0 18px", fontWeight: 400 }}>
                {sheetMsg.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
          </div>
          <button onClick={() => setSheetMsg(null)}
            style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: 16, lineHeight: 1 }}>×</button>
        </div>
      )}

      {/* Summary cards */}
      {summary && (
        <StatGrid>
          <Stat label="Packaging Material" value={fmt2(summary.packaging)} />
          <Stat label="Other Expenses" value={fmt2(summary.other)} tone="warn" />
          <Stat label="Transportation" value={fmt2(summary.transport)} sub={`${transport.length} day(s)`} />
          <Stat label="Grand Total" value={fmt2(summary.grand_total)} sub={periodLabel} tone="good" />
        </StatGrid>
      )}

      {loading ? (
        <Loading />
      ) : (
        <>
          {/* Invoices */}
          <Card pad={false}>
            <div style={{ padding: "12px 20px", borderBottom: `1px solid ${C.sunken}`, display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>Expense Invoices</span>
              <Badge>{invoices.length}</Badge>
              <span style={{ marginLeft: "auto", fontSize: 13, fontWeight: 600, color: C.ink2 }}>Total: <span >{fmt2(invMeta.grand_total)}</span></span>
            </div>

              <UiTable>
                <thead>
                  <tr>{["Date", "Vendor / Title", "Invoice No", "Lines", "Categories", "Amount", ""].map((h) => (
                    <th key={h}>{h}</th>
                  ))}</tr>
                </thead>
                <tbody>
                  {invoices.length === 0 ? (
                    <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>No invoices for this period. Click “+ New Invoice” to add one.</Td></tr>
                  ) : invoices.map((inv, idx) => (
                    <tr key={inv.id}>
                      <Td nowrap muted>{inv.date}</Td>
                      <td>
                        <div style={{ fontWeight: 500, color: C.ink2 }}>{inv.vendor || "—"}</div>
                        {inv.title && <div style={{ fontSize: 11, color: C.faint }}>{inv.title}</div>}
                      </td>
                      <Td muted>{inv.invoice_no || "—"}</Td>
                      <td style={{ textAlign: "center" }}>{inv.items.length}</td>
                      <td>
                        {Object.entries(inv.by_category).map(([k, v]) => (
                          <Badge key={k} tone={k === "packaging" ? "info" : "warn"} style={{ marginRight: 6 }}>
                            {k}: {fmt2(v)}
                          </Badge>
                        ))}
                      </td>
                      <Td num strong>{fmt2(inv.total_amount)}</Td>
                      <Td nowrap>
                        <Tooltip title="Edit"><IconButton size="small" onClick={() => { setEditing({ ...inv, items: inv.items.map((it) => ({ description: it.description, category: it.category, quantity: it.quantity, unit_rate: it.unit_rate, gst_percent: it.gst_percent })) }); setDialogOpen(true); }}><Icon name="edit" size={18} /></IconButton></Tooltip>
                        <Tooltip title="Delete"><IconButton size="small" onClick={() => deleteInvoice(inv.id)}><Icon name="trash" size={18} /></IconButton></Tooltip>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </UiTable>

          </Card>

          {/* Transport daily log */}
          <Card pad={false}>
            <div style={{ padding: "12px 20px", borderBottom: `1px solid ${C.sunken}`, display: "flex", alignItems: "center", gap: 10 }}>
              <Icon name="truck" size={20} style={{ color: C.brand }} />
              <span style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>Daily Transportation Charges</span>
              <span style={{ marginLeft: "auto", fontSize: 13, fontWeight: 600, color: C.ink2 }}>Total: <span style={{ color: C.brand }}>{fmt2(transportTotal)}</span></span>
            </div>
            {/* Add row */}
            <div style={{ display: "flex", gap: 10, padding: "12px 20px", borderBottom: `1px solid ${C.sunken}`, flexWrap: "wrap", alignItems: "center" }}>
              <Input type="date" value={tForm.date} onChange={(e) => setTForm((f) => ({ ...f, date: e.target.value }))} style={{ width: 150 }} />
              <Input type="number" placeholder="Amount ₹" value={tForm.amount} onChange={(e) => setTForm((f) => ({ ...f, amount: e.target.value }))} style={{ width: 130 }} />
              <Input placeholder="Note (e.g. Tempo to hub)" value={tForm.note} onChange={(e) => setTForm((f) => ({ ...f, note: e.target.value }))} style={{ flex: 1, minWidth: 180 }} />
              <UiButton icon="add" onClick={addTransport} disabled={tSaving || !tForm.amount} variant="primary" size="sm">Add charge</UiButton>
            </div>

              <UiTable>
                <thead><tr>{["Date", "Amount", "Note", ""].map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>
                  {transport.length === 0 ? (
                    <tr><Td colSpan={4} muted style={{ textAlign: "center" }}>No transport charges logged for this period.</Td></tr>
                  ) : transport.map((t, idx) => (
                    <tr key={t.id}>
                      <Td nowrap muted>{t.date}</Td>
                      <Td strong>{fmt2(t.amount)}</Td>
                      <td>{t.note || "—"}</td>
                      <td><IconButton size="small" onClick={() => deleteTransport(t.id)}><Icon name="trash" size={18} /></IconButton></td>
                    </tr>
                  ))}
                </tbody>
              </UiTable>

          </Card>
        </>
      )}

      <InvoiceDialog open={dialogOpen} initial={editing} onClose={() => setDialogOpen(false)} onSaved={load} />
    </div>
  );
}
