import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Button, Card, Columns, Count, Field, FieldGrid, FileButton, IconButton, Input, Loading, Modal, PageHeader, Select, Stack,
  Stat, StatGrid, Table, Td, Textarea, Th, confirm, dayLabel, fmt,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";

const todayStr = () => new Date().toISOString().slice(0, 10);

const fmt2 = (n) => fmt(n || 0);

const CATEGORIES = [
  { value: "packaging", label: "Packaging material" },
  { value: "other", label: "Other expense" },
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

  const amount = (i, k) => ({ type: "number", inputMode: "decimal", value: form.items[i][k], onChange: (e) => setItem(i, k, e.target.value), style: { textAlign: "right" } });

  return (
    <Modal open={open} onClose={onClose} title={initial && initial.id ? "Edit invoice" : "New expense invoice"} size="xl"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} loading={saving}>Save invoice</Button></>}>
      <Stack>
        <FieldGrid min={180}>
          <Field label="Date" required><Input type="date" value={form.date} onChange={(e) => setField("date", e.target.value)} /></Field>
          <Field label="Vendor"><Input value={form.vendor} onChange={(e) => setField("vendor", e.target.value)} /></Field>
          <Field label="Invoice no." optional><Input value={form.invoice_no} onChange={(e) => setField("invoice_no", e.target.value)} /></Field>
          <Field label="Title" optional><Input value={form.title} onChange={(e) => setField("title", e.target.value)} /></Field>
        </FieldGrid>
        <Table dense minWidth={820}>
          <thead>
            <tr>
              <Th>Description</Th>
              <Th style={{ width: 170 }}>Category</Th>
              <Th num style={{ width: 86 }}>Quantity</Th>
              <Th num style={{ width: 106 }}>Rate</Th>
              <Th num style={{ width: 86 }}>GST %</Th>
              <Th num style={{ width: 112 }}>Amount</Th>
              <Th style={{ width: 44 }} />
            </tr>
          </thead>
          <tbody>
            {form.items.map((it, i) => (
              <tr key={i}>
                <Td><Input aria-label="Description" value={it.description} placeholder="e.g. Bubble wrap" onChange={(e) => setItem(i, "description", e.target.value)} /></Td>
                <Td><Select aria-label="Category" value={it.category} onChange={(e) => setItem(i, "category", e.target.value)}>{CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select></Td>
                <Td num><Input aria-label="Quantity" {...amount(i, "quantity")} /></Td>
                <Td num><Input aria-label="Rate" {...amount(i, "unit_rate")} /></Td>
                <Td num><Input aria-label="GST percent" {...amount(i, "gst_percent")} /></Td>
                <Td num strong>{fmt2(lineTotal(it))}</Td>
                <Td><IconButton icon="trash" label="Remove this line" size="sm" onClick={() => removeItem(i)} disabled={form.items.length === 1} /></Td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><Td colSpan={5}><Button variant="quiet" size="sm" icon="add" onClick={addItem}>Add line</Button></Td><Td num strong>{fmt2(total)}</Td><Td /></tr></tfoot>
        </Table>
        <Field label="Notes" optional><Textarea value={form.notes} onChange={(e) => setField("notes", e.target.value)} rows={2} /></Field>
        {err && <Alert tone="bad">{err}</Alert>}
      </Stack>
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
        text: `Exported ${n ?? "?"} expense lines and ${t ?? "?"} transport charges for ${periodLabel}.`,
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
        `${data.invoices_created} invoices added`,
        `${data.invoices_updated} updated`,
        `${data.items_written} lines written`,
        `${data.transport_created} transport charges added`,
        `${data.transport_updated} updated`,
      ];
      if (data.skipped_rows) bits.push(`${data.skipped_rows} rows skipped`);
      setSheetMsg({ type: "success", text: `Imported: ${bits.join(", ")}.`, warnings: data.warnings });
      load();
    } catch {
      setSheetMsg({ type: "error", text: "Network error during import." });
    } finally {
      setImporting(false);
    }
  };

  const deleteInvoice = async (id) => {
    if (!(await confirm({ title: "Delete this invoice?", action: "Delete", danger: true }))) return;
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

  const deleteTransport = async (t) => {
    if (!(await confirm({ title: "Delete this charge?", body: `${dayLabel(t.date)}, ${fmt2(t.amount)}${t.note ? `, ${t.note}` : ""}`, action: "Delete", danger: true }))) return;
    await fetch(`${API}/expenses/transport/${t.id}/`, { method: "DELETE" });
    load();
  };

  const edit = (inv) => {
    setEditing({ ...inv, items: inv.items.map((it) => ({ description: it.description, category: it.category, quantity: it.quantity, unit_rate: it.unit_rate, gst_percent: it.gst_percent })) });
    setDialogOpen(true);
  };
  const days = transport.length;

  return (
    <Stack>
      <PageHeader title="Expenses" desc="Packaging material, other business costs and daily transport."
        actions={(
          <>
            <Button icon="download" onClick={handleExport} loading={exporting} title="Download this period as an Excel sheet you can edit and import again">Export sheet</Button>
            <FileButton icon="upload" accept=".xlsx,.xls" loading={importing} onFiles={([f]) => handleImport(f)} title="Import an edited export. Rows keep their ids, so they update instead of doubling up.">Import sheet</FileButton>
            <Button variant="primary" icon="add" onClick={() => { setEditing(null); setDialogOpen(true); }}>New invoice</Button>
          </>
        )} />

      {sheetMsg && (
        <Alert tone={sheetMsg.type === "success" ? "good" : "bad"} onClose={() => setSheetMsg(null)}>
          {sheetMsg.text}
          {!!sheetMsg.warnings?.length && <ul className="ui-notes">{sheetMsg.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
        </Alert>
      )}

      {summary && (
        <StatGrid min={180}>
          <Stat label="Total" value={fmt2(summary.grand_total)} sub={periodLabel} />
          <Stat label="Packaging material" value={fmt2(summary.packaging)} />
          <Stat label="Other expenses" value={fmt2(summary.other)} />
          <Stat label="Transport" value={fmt2(summary.transport)} sub={`${days} ${days === 1 ? "charge" : "charges"}`} />
        </StatGrid>
      )}

      {loading ? <Card><Loading /></Card> : (
        <>
          <Card pad={false} title={<>Invoices <Count>{invoices.length}</Count></>}>
            <Columns rows={invoices} rowKey={(inv) => inv.id} minWidth={720} empty="No invoices in this period. Press New invoice to add one." cols={[
              { label: "Date", nowrap: true, muted: true, render: (inv) => dayLabel(inv.date) },
              { label: "Vendor", render: (inv) => <span className="ui-twoline"><strong>{inv.vendor || "—"}</strong>{inv.title && <small>{inv.title}</small>}</span>, foot: "Total" },
              { label: "Invoice no.", muted: true, render: (inv) => inv.invoice_no || "—" },
              { label: "Lines", num: true, render: (inv) => inv.items.length },
              { label: "What for", render: (inv) => <span className="ui-tags">{Object.entries(inv.by_category).map(([k, v]) => <Badge key={k}>{k === "packaging" ? "Packaging" : "Other"} {fmt2(v)}</Badge>)}</span> },
              { label: "Amount", num: true, strong: true, render: (inv) => fmt2(inv.total_amount), foot: fmt2(invMeta.grand_total) },
              { label: "", num: true, nowrap: true, render: (inv) => <><IconButton icon="edit" label="Edit invoice" size="sm" onClick={() => edit(inv)} /><IconButton icon="trash" label="Delete invoice" size="sm" onClick={() => deleteInvoice(inv.id)} /></> },
            ]} />
          </Card>

          <Card pad={false} title={<>Daily transport <Count>{days}</Count></>}>
            <form className="ui-pad ui-pad--line ui-inline" style={{ flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); addTransport(); }}>
              <Input type="date" aria-label="Date" value={tForm.date} onChange={(e) => setTForm((f) => ({ ...f, date: e.target.value }))} style={{ flex: "0 1 160px" }} />
              <Input type="number" inputMode="decimal" aria-label="Amount in rupees" placeholder="Amount ₹" value={tForm.amount} onChange={(e) => setTForm((f) => ({ ...f, amount: e.target.value }))} style={{ flex: "0 1 130px" }} />
              <Input aria-label="Note" placeholder="Note, e.g. tempo to the hub" value={tForm.note} onChange={(e) => setTForm((f) => ({ ...f, note: e.target.value }))} style={{ flex: "1 1 180px" }} />
              <Button type="submit" icon="add" loading={tSaving} disabled={!tForm.amount}>Add charge</Button>
            </form>
            <Columns rows={transport} rowKey={(t) => t.id} empty="No transport charges in this period." cols={[
              { label: "Date", nowrap: true, muted: true, render: (t) => dayLabel(t.date), foot: "Total" },
              { label: "Note", render: (t) => t.note || "—" },
              { label: "Amount", num: true, strong: true, render: (t) => fmt2(t.amount), foot: fmt2(transportTotal) },
              { label: "", num: true, width: 56, render: (t) => <IconButton icon="trash" label="Delete this charge" size="sm" onClick={() => deleteTransport(t)} /> },
            ]} />
          </Card>
        </>
      )}

      <InvoiceDialog open={dialogOpen} initial={editing} onClose={() => setDialogOpen(false)} onSaved={load} />
    </Stack>
  );
}
