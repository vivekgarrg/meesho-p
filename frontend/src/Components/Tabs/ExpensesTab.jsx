import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Badge, Button, Button as UiButton, C, Card, Field, Icon, IconButton, Input, Loading, MONO, Modal, R, Row, Select, Spinner, Stack, Stat,
  StatGrid, Table, Table as UiTable, Td, Textarea, Th, Tooltip, confirm,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";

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
    <Modal open={open} onClose={onClose} title={initial && initial.id ? "Edit Invoice" : "New Expense Invoice"} size="lg"
        footer={<><Button variant="quiet" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save Invoice"}</Button></>}>
<>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
          <Field label="Date"><Input type="date" value={form.date} onChange={(e) => setField("date", e.target.value)} /></Field>
          <Field label="Vendor" style={{ flex: 1, minWidth: 160 }}><Input value={form.vendor} onChange={(e) => setField("vendor", e.target.value)} /></Field>
          <Field label="Invoice No (optional)"><Input value={form.invoice_no} onChange={(e) => setField("invoice_no", e.target.value)} /></Field>
          <Field label="Title (optional)" style={{ flex: 1, minWidth: 160 }}><Input value={form.title} onChange={(e) => setField("title", e.target.value)} /></Field>
        </div>

        <Table dense>
          <thead>
            <tr>
              <Th>Description</Th>
              <Th style={{ width: 160 }}>Category</Th>
              <Th num style={{ width: 90 }}>Qty</Th>
              <Th num style={{ width: 110 }}>Rate</Th>
              <Th num style={{ width: 90 }}>GST %</Th>
              <Th num style={{ width: 120 }}>Amount</Th>
              <Th style={{ width: 44 }} />
            </tr>
          </thead>
          <tbody>
            {form.items.map((it, i) => (
              <tr key={i}>
                <Td><Input value={it.description} placeholder="e.g. Bubble wrap" onChange={(e) => setItem(i, "description", e.target.value)} /></Td>
                <Td>
                  <Select value={it.category} onChange={(e) => setItem(i, "category", e.target.value)}>
                    {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </Select>
                </Td>
                <Td num><Input type="number" value={it.quantity} {...{ style: { textAlign: "right" } }} onChange={(e) => setItem(i, "quantity", e.target.value)} /></Td>
                <Td num><Input type="number" value={it.unit_rate} {...{ style: { textAlign: "right" } }} onChange={(e) => setItem(i, "unit_rate", e.target.value)} /></Td>
                <Td num><Input type="number" value={it.gst_percent} {...{ style: { textAlign: "right" } }} onChange={(e) => setItem(i, "gst_percent", e.target.value)} /></Td>
                <Td num strong style={{ fontFamily: MONO }}>{fmt2(lineTotal(it))}</Td>
                <Td><IconButton icon="trash" label="Open" size="sm" onClick={() => removeItem(i)} disabled={form.items.length === 1} /></Td>
              </tr>
            ))}
          </tbody>
        </Table>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12 }}>
          <Button variant="quiet" size="sm" icon="add" onClick={addItem}>Add line</Button>
          <div style={{ fontSize: 16, fontWeight: 600 }}>Total: <span style={{ color: C.good }}>{fmt2(total)}</span></div>
        </div>

        <Field label="Notes" style={{ marginTop: 16 }}><Textarea value={form.notes} onChange={(e) => setField("notes", e.target.value)} rows={2} /></Field>
        {err && <div style={{ color: C.bad, fontSize: 13, marginTop: 10, fontWeight: 500 }}>{err}</div>}
      </>
      </Modal>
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
    <Stack gap={16}>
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
        <Row gap={8}>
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
        </Row>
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
                        <IconButton icon="edit" label="Edit" size="sm" onClick={() => { setEditing({ ...inv, items: inv.items.map((it) => ({ description: it.description, category: it.category, quantity: it.quantity, unit_rate: it.unit_rate, gst_percent: it.gst_percent })) }); setDialogOpen(true); }} />
                        <IconButton icon="trash" label="Delete" size="sm" onClick={() => deleteInvoice(inv.id)} />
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
            <Row gap={10} style={{ padding: "12px 20px", borderBottom: `1px solid ${C.sunken}` }}>
              <Input type="date" value={tForm.date} onChange={(e) => setTForm((f) => ({ ...f, date: e.target.value }))} style={{ width: 150 }} />
              <Input type="number" placeholder="Amount ₹" value={tForm.amount} onChange={(e) => setTForm((f) => ({ ...f, amount: e.target.value }))} style={{ width: 130 }} />
              <Input placeholder="Note (e.g. Tempo to hub)" value={tForm.note} onChange={(e) => setTForm((f) => ({ ...f, note: e.target.value }))} style={{ flex: 1, minWidth: 180 }} />
              <UiButton icon="add" onClick={addTransport} disabled={tSaving || !tForm.amount} variant="primary" size="sm">Add charge</UiButton>
            </Row>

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
                      <td><IconButton icon="trash" label="Open" size="sm" onClick={() => deleteTransport(t.id)} /></td>
                    </tr>
                  ))}
                </tbody>
              </UiTable>

          </Card>
        </>
      )}

      <InvoiceDialog open={dialogOpen} initial={editing} onClose={() => setDialogOpen(false)} onSaved={load} />
    </Stack>
  );
}
