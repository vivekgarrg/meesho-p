import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Code, Columns, IconButton, Input, Loading, PageHeader, SearchInput, Segmented, SelectionBar, Stack,
  Stat, StatGrid, Tabs, Toolbar, num, toast,
} from "../../ui";
import { createPortal } from "react-dom";
import { API } from "../../lib/apiBase";
import { ScanBox } from "../shared/ScanDesk";
import JsBarcode from "jsbarcode";

// ── Label sizes ────────────────────────────────────────────────────────────────
const LABEL_SIZES = {
  "4in": { key: "4in", title: '4 × 2 in, for boxes', width: 4, height: 2 },
  "1in": { key: "1in", title: '1 × 1 in, for pieces', width: 1, height: 1 },
};

const stockTone = (v) => (Number(v) > 5 ? undefined : Number(v) > 0 ? "warn" : "bad");

// ── Barcode rendering (client-side, Code128, encodes the Parent SKU) ──────────
function BarcodeSVG({ value, height, width }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!ref.current || !value) return;
    try {
      JsBarcode(ref.current, value, { format: "CODE128", displayValue: false, height, width, margin: 0 });
    } catch {
      /* value has characters CODE128 can't encode — leave blank rather than crash */
    }
  }, [value, height, width]);
  return <svg ref={ref} style={{ display: "block", maxWidth: "100%" }} />;
}

function PrintLabel({ sku, sizeKey }) {
  const big = sizeKey === "4in";
  return (
    <div
      className="inv-print-label"
      style={{
        width: big ? "4in" : "1in",
        height: big ? "2in" : "1in",
        boxSizing: "border-box",
        padding: big ? "0.18in 0.3in" : "0.06in",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: big ? 8 : 2,
      }}
 >
      <div style={{
        fontSize: big ? 22 : 8, fontWeight: 800, fontFamily: "monospace",
        textAlign: "center", wordBreak: "break-all", lineHeight: 1.15,
      }}>
        {sku}
      </div>
      <BarcodeSVG value={sku} height={big ? 56 : 22} width={big ? 2.2 : 1} />
    </div>
  );
}

// ── Print Labels section ───────────────────────────────────────────────────────
function PrintLabelsSection({ rows }) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState({}); // sku_id -> copies
  const [sizeKey, setSizeKey] = useState("4in");
  const [printJob, setPrintJob] = useState(null); // { size, items: [sku, ...] }

  const filtered = rows.filter(r => !search || r.sku_id.toLowerCase().includes(search.toLowerCase()));

  const toggleRow = (sku_id) => {
    setSelected(prev => {
      const next = { ...prev };
      if (next[sku_id] != null) delete next[sku_id];
      else next[sku_id] = 1;
      return next;
    });
  };

  const setQty = (sku_id, qty) => {
    setSelected(prev => ({ ...prev, [sku_id]: Math.max(1, parseInt(qty, 10) || 1) }));
  };

  const selectAllVisible = () => {
    setSelected(prev => {
      const next = { ...prev };
      filtered.forEach(r => { if (next[r.sku_id] == null) next[r.sku_id] = 1; });
      return next;
    });
  };
  const clearSelection = () => setSelected({});

  const selectedCount = Object.keys(selected).length;
  const totalCopies = Object.values(selected).reduce((a, b) => a + b, 0);

  const handlePrint = () => {
    const items = [];
    Object.entries(selected).forEach(([sku, qty]) => { for (let i = 0; i < qty; i++) items.push(sku); });
    if (items.length === 0) return;
    setPrintJob({ size: sizeKey, items });
  };

  useEffect(() => {
    if (!printJob) return;
    const dims = LABEL_SIZES[printJob.size];
    const style = document.createElement("style");
    style.innerHTML = `@page { size: ${dims.width}in ${dims.height}in; margin: 0; }`;
    document.head.appendChild(style);

    const afterPrint = () => setPrintJob(null);
    window.addEventListener("afterprint", afterPrint);
    // small delay so the labels + barcodes are painted before the print dialog opens
    const t = setTimeout(() => window.print(), 150);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", afterPrint);
      style.remove();
    };
  }, [printJob]);

  const visible = filtered.map((r) => r.sku_id);
  const allOn = visible.length > 0 && visible.every((k) => selected[k] != null);

  return (
    <Card pad={false}>
      <style>{`
        #inv-printable-labels { display: none; }
        @media print {
          body * { visibility: hidden; }
          #inv-printable-labels, #inv-printable-labels * { visibility: visible; }
          #inv-printable-labels {
            display: block !important; position: absolute; left: 0; top: 0;
          }
          .inv-print-label { page-break-after: always; break-after: page; }
        }
      `}</style>
      <Toolbar inCard right={<Segmented label="Label size" value={sizeKey} onChange={setSizeKey} options={Object.values(LABEL_SIZES).map((s) => ({ value: s.key, label: s.title }))} />}>
        <SearchInput value={search} onChange={setSearch} placeholder="Search SKU" />
        <Checkbox checked={allOn} onChange={(on) => (on ? selectAllVisible() : clearSelection())} label="Select all shown" />
      </Toolbar>
      <Columns rows={filtered} rowKey={(r) => r.sku_id} empty="No SKUs found." maxHeight={620} rowActive={(r) => selected[r.sku_id] != null} cols={[
        { label: "", width: 44, render: (r) => <Checkbox checked={selected[r.sku_id] != null} onChange={() => toggleRow(r.sku_id)} aria-label={`Print labels for ${r.sku_id}`} /> },
        { label: "Parent SKU, as in the barcode", render: (r) => <Code>{r.sku_id}</Code> },
        { label: "In stock", num: true, tone: (r) => stockTone(r.current_stock), render: (r) => num(r.current_stock || 0) },
        { label: "Packed", num: true, render: (r) => num(r.packed_stock || 0) },
        { label: "Copies", num: true, width: 110, render: (r) => (
          <Input type="number" size="sm" min={1} aria-label={`Copies for ${r.sku_id}`} value={selected[r.sku_id] ?? 1} disabled={selected[r.sku_id] == null} onChange={(e) => setQty(r.sku_id, e.target.value)} style={{ width: 72, textAlign: "right" }} />
        ) },
      ]} />
      <SelectionBar count={selectedCount} note={`${num(totalCopies)} ${totalCopies === 1 ? "label" : "labels"} to print`} onClear={clearSelection}>
        <Button variant="primary" icon="printer" onClick={handlePrint}>Print {num(totalCopies)} {totalCopies === 1 ? "label" : "labels"}</Button>
      </SelectionBar>
      {/* On the page itself, not inside the scrolling content, so every label prints. */}
      {printJob && createPortal(
        <div id="inv-printable-labels">
          {printJob.items.map((sku, i) => <PrintLabel key={i} sku={sku} sizeKey={printJob.size} />)}
        </div>, document.body)}
    </Card>
  );
}

// ── Packed Stock section ────────────────────────────────────────────────────────
function PackedStockSection({ rows, packedTotals, events, onAdd, onUndo, adding }) {
  const [code, setCode] = useState("");
  const [qty, setQty] = useState(1);
  const codeRef = useRef(null);

  const merged = useMemo(() => rows
    .map(r => ({ sku_id: r.sku_id, current_stock: r.current_stock, packed_stock: packedTotals[r.sku_id] || 0 }))
    .sort((a, b) => b.packed_stock - a.packed_stock || a.sku_id.localeCompare(b.sku_id)),
    [rows, packedTotals]);

  const submit = async () => {
    const c = code.trim();
    if (!c) return;
    const ok = await onAdd(c, Math.max(1, parseInt(qty, 10) || 1));
    if (ok) { setCode(""); setQty(1); codeRef.current?.focus(); }
  };

  const totalPacked = Object.values(packedTotals).reduce((a, b) => a + (b || 0), 0);

  return (
    <Stack>
      <Card title="Add to packed stock" desc="Scan or type the code on a printed label. A USB scanner types it here by itself.">
        <div className="ui-lookup">
          <ScanBox ref={codeRef} value={code} onChange={setCode} onSubmit={submit} busy={adding} action="Add" placeholder="Barcode or parent SKU" aria-label="Barcode or parent SKU" autoFocus />
          <Input type="number" size="lg" min={1} aria-label="Pieces" title="Pieces" value={qty} onChange={(e) => setQty(e.target.value)} style={{ flex: "0 0 96px" }} />
        </div>
      </Card>
      <StatGrid>
        <Stat label="SKUs labelled and packed" value={num(Object.keys(packedTotals).length)} />
        <Stat label="Pieces packed" value={num(totalPacked)} />
      </StatGrid>
      <Card pad={false} title="Packed stock by SKU">
        <Columns rows={merged} rowKey={(r) => r.sku_id} maxHeight={480} empty="No SKUs yet." cols={[
          { label: "Parent SKU", render: (r) => <Code>{r.sku_id}</Code> },
          { label: "In stock", num: true, render: (r) => num(r.current_stock) },
          { label: "Packed", num: true, strong: true, render: (r) => num(r.packed_stock) },
          { label: "Still to pack", num: true, render: (r) => { const left = Math.max(0, (r.current_stock || 0) - (r.packed_stock || 0)); return left > 0 ? num(left) : <Badge tone="good">Done</Badge>; } },
        ]} />
      </Card>
      <Card pad={false} title="Recent scans">
        <Columns rows={events} rowKey={(e) => e.id} maxHeight={400} empty="No scans yet." cols={[
          { label: "Time", nowrap: true, muted: true, render: (e) => new Date(e.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) },
          { label: "Parent SKU", render: (e) => <Code>{e.sku_id}</Code> },
          { label: "Pieces", num: true, strong: true, tone: (e) => (e.quantity >= 0 ? "good" : "bad"), render: (e) => (e.quantity >= 0 ? `+${e.quantity}` : e.quantity) },
          { label: "Notes", muted: true, render: (e) => e.notes || "—" },
          { label: "", num: true, width: 56, render: (e) => <IconButton icon="undo" label="Undo this scan" size="sm" onClick={() => onUndo(e.id)} /> },
        ]} />
      </Card>
    </Stack>
  );
}

// ── Main InventoryLabelsTab ─────────────────────────────────────────────────────
export function InventoryLabelsTab() {
  const [section, setSection] = useState("print");
  const [stockRows, setStockRows] = useState([]);
  const [labelRows, setLabelRows] = useState([]);
  const [packedTotals, setPackedTotals] = useState({});
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [invRes, labelsRes, packedRes] = await Promise.all([
        fetch(`${API}/inventory/`),
        fetch(`${API}/inventory/labels/`),
        fetch(`${API}/inventory/packed/`),
      ]);
      const [inv, labels, packed] = await Promise.all([invRes.json(), labelsRes.json(), packedRes.json()]);
      setStockRows(inv.results || []);
      setLabelRows(labels.results || []);
      const totals = {};
      (packed.totals || []).forEach(t => { totals[t.sku_id] = t.packed_stock; });
      setPackedTotals(totals);
      setEvents(packed.events || []);
    } catch {
      setErr("Failed to load inventory data.");
    }
    setLoading(false);
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  const rows = useMemo(() => {
    const map = new Map();
    stockRows.forEach(r => map.set(r.sku_id, { sku_id: r.sku_id, current_stock: r.current_stock || 0, packed_stock: 0 }));
    labelRows.forEach(r => {
      if (!map.has(r.sku_id)) map.set(r.sku_id, { sku_id: r.sku_id, current_stock: 0, packed_stock: r.packed_stock || 0 });
    });
    return Array.from(map.values()).sort((a, b) => a.sku_id.localeCompare(b.sku_id));
  }, [stockRows, labelRows]);

  const addPacked = async (code, qty) => {
    setAdding(true);
    try {
      const res = await fetch(`${API}/inventory/packed/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, quantity: qty }),
      });
      const data = await res.json();
      if (!res.ok) { setErr(data.error || "Failed to add"); setAdding(false); return false; }
      toast(`Added ${qty}. ${data.sku_id} now has ${data.packed_stock} packed`);
      await loadAll();
      setAdding(false);
      return true;
    } catch {
      setErr("Failed to add"); setAdding(false); return false;
    }
  };

  const undoEvent = async (id) => {
    const res = await fetch(`${API}/inventory/packed/${id}/`, { method: "DELETE" });
    if (res.ok || res.status === 204) { toast("Scan undone"); loadAll(); }
    else setErr("Failed to remove entry");
  };

  return (
    <Stack>
      <PageHeader title="Labels & barcodes" desc="Print a barcode label for each parent SKU, stick it on your stock, then scan it here to count what's packed."
        actions={<Button icon="refresh" onClick={loadAll} loading={loading}>Refresh</Button>} />
      <Tabs value={section} onChange={setSection} tabs={[{ key: "print", label: "Print labels", icon: "printer" }, { key: "packed", label: "Packed stock", icon: "inventory" }]} />
      {err && <Alert tone="bad" onClose={() => setErr("")}>{err}</Alert>}
      {loading && !rows.length ? <Card><Loading /></Card> : section === "print" ? <PrintLabelsSection rows={rows} /> : (
        <PackedStockSection rows={rows} packedTotals={packedTotals} events={events} onAdd={addPacked} onUndo={undoEvent} adding={adding} />
      )}
    </Stack>
  );
}
