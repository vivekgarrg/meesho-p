import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, C, Card, Field, IconButton, Input, MONO, R, Row, Spinner, Stat, StatGrid, Table, Td, Th } from "../../ui";
import { API } from "../../lib/apiBase";
import JsBarcode from "jsbarcode";
import { Checkbox, Snackbar, Stack, ToggleButton, ToggleButtonGroup } from "@mui/material";
import QrCode2Icon from "@mui/icons-material/QrCode2";

// ── Label sizes ────────────────────────────────────────────────────────────────
const LABEL_SIZES = {
  "4in": { key: "4in", title: '4" × 2" — Carton / Box Label', width: 4, height: 2 },
  "1in": { key: "1in", title: '1" × 1" — Small Piece Sticker', width: 1, height: 1 },
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function StockChip({ value, label }) {
  const n = Number(value) || 0;
  const color = n <= 0 ? C.bad : n <= 5 ? C.warn : C.good;
  const bg = n <= 0 ? C.badSoft : n <= 5 ? C.warnSoft : C.goodSoft;
  return (
    <Badge>{`${label}: ${n}`}</Badge>
  );
}

function SectionLoader() {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", paddingBlock: 64 }}>
      <Spinner size={36} />
    </div>
  );
}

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
        fontSize: big ? 24 : 11, fontWeight: 600, fontFamily: MONO,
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

  return (
    <Stack gap={16}>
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

      <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} alignItems={{ sm: "center" }} justifyContent="space-between">
        <Input value={search} placeholder="Search SKU…" onChange={e => setSearch(e.target.value)} style={{ width: 220 }} />
        <ToggleButtonGroup exclusive size="small" value={sizeKey} onChange={(_, v) => v && setSizeKey(v)}>
          {Object.values(LABEL_SIZES).map(s => (
            <ToggleButton key={s.key} value={s.key} sx={{ textTransform: "none", fontSize: 12, fontWeight: 500, px: 1.5 }}>
              {s.title}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>

      <Row gap={8} align="center">
        <Button variant="quiet" size="sm" onClick={selectAllVisible}>Select all visible</Button>
        <Button variant="quiet" size="sm" onClick={clearSelection} disabled={selectedCount === 0}>Clear</Button>
        <div style={{ fontSize: 12, color: C.muted, flex: 1 }}>
          {selectedCount} SKU{selectedCount === 1 ? "" : "s"} selected · {totalCopies} label{totalCopies === 1 ? "" : "s"} to print
        </div>
        <Button variant="primary" icon="printer" onClick={handlePrint} disabled={totalCopies === 0}>
          Print {totalCopies || ""} Label{totalCopies === 1 ? "" : "s"}
        </Button>
      </Row>

      <Card pad={false}>
        <Table dense>
          <thead>
            <tr>
              <Th />
              {["Parent SKU (barcode value)", "Current Stock", "Packed Stock", "Copies"].map(h => (
                <Th key={h}>{h}</Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr><Td colSpan={5} muted style={{ textAlign: "center" }}>No SKUs found</Td></tr>
            ) : filtered.map(row => {
              const isSel = selected[row.sku_id] != null;
              return (
                <tr key={row.sku_id}>
                  <Td>
                    <Checkbox size="small" checked={isSel} onChange={() => toggleRow(row.sku_id)} />
                  </Td>
                  <Td strong tone="brand" style={{ fontFamily: MONO }}>{row.sku_id}</Td>
                  <Td><StockChip value={row.current_stock} label="Stock" /></Td>
                  <Td><StockChip value={row.packed_stock} label="Packed" /></Td>
                  <Td>
                    <Input type="number" value={selected[row.sku_id] ?? 1} disabled={!isSel} {...{ min: 1, style: { width: 56, padding: "4px 8px" } }} onChange={e => setQty(row.sku_id, e.target.value)} />
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>

      {printJob && (
        <div id="inv-printable-labels">
          {printJob.items.map((sku, i) => <PrintLabel key={i} sku={sku} sizeKey={printJob.size} />)}
        </div>
      )}
    </Stack>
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

  const handleKeyDown = (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } };

  const totalPacked = Object.values(packedTotals).reduce((a, b) => a + (b || 0), 0);

  return (
    <Stack gap={16}>
      <StatGrid>
        <Stat label="SKUs Labelled & Packed" value={Object.keys(packedTotals).length} />
        <Stat label="Total Units Packed" value={totalPacked} tone="good" />
      </StatGrid>

      <Card>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12, fontWeight: 700 }}>
          <QrCode2Icon fontSize="small" sx={{ verticalAlign: "middle", mr: 0.5, color: C.brand }} />
          Scan or type a printed label's code to add it to packed stock
        </div>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
          <Field label="Barcode / Parent SKU"><Input value={code} placeholder="Scan with a USB barcode scanner, or type and press Enter" autoFocus onKeyDown={handleKeyDown} ref={codeRef} onChange={e => setCode(e.target.value)} /></Field>
          <Field label="Qty"><Input type="number" value={qty} min={1} onChange={e => setQty(e.target.value)} /></Field>
          <Button variant="primary" onClick={submit} disabled={adding || !code.trim()}>
            {adding ? <Spinner size={18} /> : "Add to Packed"}
          </Button>
        </Stack>
      </Card>

      <div style={{ fontSize: 13, fontWeight: 600, fontWeight: 700 }}>Packed Stock by SKU</div>
      <Card pad={false}>
        <Table dense>
          <thead>
            <tr>
              <Th>Parent SKU</Th><Th>Current Stock</Th><Th>Packed Stock</Th><Th>Still to Pack</Th>
            </tr>
          </thead>
          <tbody>
            {merged.length === 0 ? (
              <tr><Td colSpan={4} muted style={{ textAlign: "center" }}>No SKUs yet</Td></tr>
            ) : merged.map(r => {
              const remaining = Math.max(0, (r.current_stock || 0) - (r.packed_stock || 0));
              return (
                <tr key={r.sku_id}>
                  <Td strong tone="brand" style={{ fontFamily: MONO }}>{r.sku_id}</Td>
                  <Td>{r.current_stock}</Td>
                  <Td strong tone="good">{r.packed_stock}</Td>
                  <Td>
                    {remaining > 0
                      ? <Badge tone="warn">{remaining}</Badge>
                      : <Badge tone="good">Done</Badge>}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>

      <div style={{ fontSize: 13, fontWeight: 600, fontWeight: 700 }}>Recent Scans</div>
      <Card pad={false}>
        <Table dense>
          <thead>
            <tr>
              <Th>Time</Th><Th>Parent SKU</Th><Th num>Qty</Th><Th>Notes</Th><Th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {events.length === 0 ? (
              <tr><Td colSpan={5} muted style={{ textAlign: "center" }}>No scans yet</Td></tr>
            ) : events.map(e => (
              <tr key={e.id}>
                <Td nowrap>
                  {new Date(e.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                </Td>
                <Td strong tone="brand" style={{ fontFamily: MONO }}>{e.sku_id}</Td>
                <Td num strong tone={e.quantity >= 0 ? "good" : "bad"}>
                  {e.quantity >= 0 ? `+${e.quantity}` : e.quantity}
                </Td>
                <Td muted>{e.notes || "—"}</Td>
                <Td>
                  <IconButton icon="trash" label="Undo this entry" size="sm" onClick={() => onUndo(e.id)} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </Stack>
  );
}

// ── Main InventoryLabelsTab ─────────────────────────────────────────────────────
export function InventoryLabelsTab() {
  const [section, setSection] = useState(0);
  const [stockRows, setStockRows] = useState([]);
  const [labelRows, setLabelRows] = useState([]);
  const [packedTotals, setPackedTotals] = useState({});
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState("");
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
      setToast(`+${qty} packed — ${data.sku_id} now has ${data.packed_stock} packed`);
      await loadAll();
      setAdding(false);
      return true;
    } catch {
      setErr("Failed to add"); setAdding(false); return false;
    }
  };

  const undoEvent = async (id) => {
    const res = await fetch(`${API}/inventory/packed/${id}/`, { method: "DELETE" });
    if (res.ok || res.status === 204) { setToast("Entry removed"); loadAll(); }
    else setErr("Failed to remove entry");
  };

  const sections = ["Print Labels", "Packed Stock"];

  return (
    <div style={{ padding: 24, maxWidth: 1400, marginInline: "auto" }}>
      <Row gap={0} justify="space-between" align="flex-start" style={{ marginBottom: 24 }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 600, fontWeight: 800, color: C.ink }}>Inventory Labels & Barcodes</div>
          <div style={{ fontSize: 12, color: C.muted }}>
            Print a barcode label per Parent SKU, paste it on your stock, then scan it here to track packed inventory
          </div>
        </div>
        <IconButton icon="refresh" label="Refresh" onClick={loadAll} />
      </Row>

      <Row gap={4} align="stretch" style={{ padding: 4, marginBottom: 24, background: C.sunken, borderRadius: R.lg, display: "inline-flex" }}>
        {sections.map((s, i) => (
          <Button key={s} variant="quiet" onClick={() => setSection(i)}>
            {s}
          </Button>
        ))}
      </Row>

      {err && <Alert tone="bad" onClose={() => setErr("")} style={{ marginBottom: 16 }}>{err}</Alert>}

      {loading ? <SectionLoader /> : (
        <>
          {section === 0 && <PrintLabelsSection rows={rows} />}
          {section === 1 && (
            <PackedStockSection rows={rows} packedTotals={packedTotals} events={events}
              onAdd={addPacked} onUndo={undoEvent} adding={adding} />
          )}
        </>
      )}

      <Snackbar open={!!toast} autoHideDuration={3000} onClose={() => setToast("")}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert tone="good" onClose={() => setToast("")}>{toast}</Alert>
      </Snackbar>
    </div>
  );
}
