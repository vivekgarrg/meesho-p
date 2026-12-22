import React, { useState } from "react";
import { Alert, Badge, Button, C, Card, Chip, MONO, R, Row, Stack, Table, Td, Th } from "../../ui";
import { API } from "../../lib/apiBase";
import { TabbedPage } from "../shared/TabbedPage";
import { ClaimSheetTab } from "./ClaimSheetTab";
import Box from "@mui/material/Box";

/**
 * One drop zone. The card owns the outer spacing; this component only fills the
 * space it is given, so both cards line up whatever their content does.
 */
function UploadSection({ title, subtitle, icon, accept, endpoint, isOrders, summarize }) {
  const [dragging, setDragging] = useState(false);
  const [loading,  setLoading]  = useState(false);
  const [msg,      setMsg]      = useState(null);

  const handleFile = async (file) => {
    if (!file) return;
    setLoading(true); setMsg(null);
    const fd = new FormData(); fd.append("file", file);
    try {
      const res = await fetch(`${API}${endpoint}`, { method: "POST", body: fd });
      const d   = await res.json();
      if (res.ok) setMsg({ type: "ok", data: summarize ? summarize(d) : isOrders ? d : d.results, scan: d.scan_check });
      else        setMsg({ type: "err", text: d.error || "Upload failed" });
    } catch {
      setMsg({ type: "err", text: "Network error — is Django running on port 8000?" });
    }
    setLoading(false);
  };

  return (
    <Stack gap={16} style={{ minWidth: 0 }}>
      <div onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]); }} style={{ border: `2px dashed ${dragging ? C.brand : C.lineStrong}`, borderRadius: R.lg, paddingInline: 24, paddingBlock: 32, textAlign: "center", background: dragging ? C.brandSoft : "grey.50", cursor: "pointer", minWidth: 0 }}>
        <div aria-hidden style={{ fontSize: 38, lineHeight: 1, marginBottom: 12 }}>
          {icon}
        </div>

        <div style={{ fontWeight: 600, marginBottom: 6, lineHeight: 1.3, fontSize: 16 }}>
          {title}
        </div>

        {/* Filenames are long and unbreakable — let them wrap rather than
            stretch the card wider than its column. */}
        <div style={{ color: C.muted, marginBottom: 20, fontFamily: MONO, fontSize: 12, overflowWrap: "anywhere" }}>
          {subtitle}
        </div>

        <Button variant="primary" as="label" disabled={loading}>
          {loading ? "Uploading…" : "Choose File"}
          <input type="file" accept={accept} hidden onChange={e => handleFile(e.target.files[0])} disabled={loading} />
        </Button>
      </div>

      {msg?.type === "ok" && (
        <Alert tone="good">
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Upload successful — data saved to DB</div>
          {Object.entries(msg.data).map(([k, v]) => (
            <div key={k} style={{ display: "flex", flexWrap: "wrap", gap: 4, justifyContent: "space-between", alignItems: "baseline", paddingBlock: 4, borderBottom: "1px solid rgba(0,0,0,0.08)", minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 500, overflowWrap: "anywhere" }}>
                {k}{isOrders ? `: ${v}` : ""}
              </div>
              {!isOrders && (
                <div style={{ fontFamily: MONO, color: C.good, fontSize: 12, overflowWrap: "anywhere" }}>
                  {Object.entries(v).map(([kk, vv]) => `${kk}: ${vv}`).join(", ")}
                </div>
              )}
            </div>
          ))}
        </Alert>
      )}
      {msg?.type === "ok" && msg.scan && <ScanCheck s={msg.scan} />}
      {msg?.type === "err" && <Alert tone="bad">{msg.text}</Alert>}
    </Stack>
  );
}

/**
 * What an orders sheet says about the parcels we scanned: of the ones marked
 * dispatched at the packing desk, how many the marketplace now shows shipped,
 * and which are still waiting.
 */
function ScanCheck({ s }) {
  const [open, setOpen] = useState(false);
  if (!s.scanned_in_file) {
    return <Alert tone="info">None of the orders in this file were scanned at the Order Scan desk.</Alert>;
  }
  const waiting = s.dispatched_not_shipped + s.dispatched_no_status;
  const pct = s.dispatched ? Math.round((s.dispatched_shipped / s.dispatched) * 100) : 0;
  const rows = [
    ["Dispatched at the desk", s.dispatched],
    ["Shipped per this sheet", `${s.dispatched_shipped}${s.dispatched ? ` (${pct}%)` : ""}`],
    ["Still not shipped", s.dispatched_not_shipped],
    ["No status in the sheet", s.dispatched_no_status],
    ["Cancelled", s.dispatched_cancelled],
    ["Packed, not dispatched yet", s.packed_not_dispatched],
    ["Newly marked shipped by this upload", s.newly_shipped],
  ];
  return (
    <Alert tone={waiting || s.dispatched_cancelled ? "warn" : "good"}>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
        Order Scan check — {s.dispatched_shipped} of {s.dispatched} dispatched parcels shipped
      </div>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 8, paddingBlock: 3.2, borderBottom: "1px solid rgba(0,0,0,0.08)" }}>
          <div style={{ fontSize: 13 }}>{k}</div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{v}</div>
        </div>
      ))}
      {s.waiting?.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <Button variant="quiet" size="sm" onClick={() => setOpen((v) => !v)}>
            {open ? "Hide" : "Show"} dispatched but not shipped{waiting > s.waiting.length ? ` (first ${s.waiting.length})` : ""}
          </Button>
          {open && s.waiting.map((w) => (
            <div key={w.order} style={{ fontFamily: MONO, fontSize: 12, overflowWrap: "anywhere" }}>
              {w.order}{w.awb ? ` · ${w.awb}` : ""}{w.courier ? ` · ${w.courier}` : ""} · {w.status}
            </div>
          ))}
        </div>
      )}
    </Alert>
  );
}

function UploadCard({ eyebrow, children }) {
  return (
    // height 100% + stretch alignment from the grid keeps both cards the same
    // height even when one shows an upload result and the other doesn't.
    <Card pad={false}>
      <div style={{ padding: 20 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: 14 }}>
          {eyebrow}
        </div>
        {children}
      </div>
    </Card>
  );
}

// What the Flipkart upload endpoints send back is a full profit summary (the
// payments one) — show just the counts that say what the file did.
const flipkartPaymentsSummary = (d) => ({
  "Order items in file": d.total_rows,
  "New": d.created,
  "Updated": d.updated,
  "Skipped (no SKU)": d.invalid_rows,
  "Ads / fines / other lines saved": (d.other_charges_created || 0) + (d.other_charges_updated || 0),
  "SKUs with no price set": (d.missing_price_skus || []).length,
});
const meeshoOrdersSummary = (d) => ({
  "Rows in file": d.total_rows,
  "New": d.created,
  "Updated": d.updated,
});
const flipkartOrdersSummary = (d) => ({
  "Order items in file": d.total_rows,
  "New": d.created,
  "Updated": d.updated,
  "Skipped": d.invalid_rows,
});

// ── Clean up a wrong upload ───────────────────────────────────────────────────

const fmtWhen = (iso) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

/**
 * Every payment / order upload, by when it was made, with what it added — and
 * a way for an admin to remove the rows one upload added.
 */
function CleanupPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dataset, setDataset] = useState("");
  const [days, setDays] = useState(90);
  const [confirming, setConfirming] = useState(null);   // upload awaiting "yes, remove"
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ days });
      if (dataset) p.set("dataset", dataset);
      const res = await fetch(`${API}/upload-cleanup/?${p}`);
      if (res.ok) setData(await res.json());
    } finally { setLoading(false); }
  }, [dataset, days]);
  React.useEffect(() => { load(); }, [load]);

  const remove = async (u) => {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`${API}/upload-cleanup/delete/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset: u.dataset, start: u.start, end: u.end }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg({ type: "ok", text: `Removed ${d.rows.toLocaleString("en-IN")} rows from the ${d.dataset_label} uploaded ${fmtWhen(u.start)}.` });
        setConfirming(null);
        await load();
      } else setMsg({ type: "err", text: d.error || "Could not remove that upload." });
    } catch { setMsg({ type: "err", text: "Network error — nothing was removed." }); }
    setBusy(false);
  };

  const key = (u) => `${u.dataset}-${u.start}`;
  return (
    <Card pad={false}>
      <Stack gap={12} style={{ padding: 20 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 16 }}>Clean up an upload</div>
          <div style={{ fontSize: 13, color: C.muted }}>
            Uploaded the wrong file? Find it by when it was uploaded and remove the rows it added. Rows it only updated
            (orders already in the system) keep their values — upload the correct file again to put those right.
          </div>
        </div>
        <Row gap={8}>
          {[{ key: "", label: "All uploads" }, ...(data?.datasets || [])].map((d) => (
            <Chip key={d.key} onClick={() => { setDataset(d.key); setConfirming(null); }}>{d.label}</Chip>
          ))}
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ marginLeft: "auto", padding: "6px 10px", borderRadius: R.lg, border: `1px solid ${C.line}`, fontSize: 13, background: C.surface }}>
            {[[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"], [365, "Last year"], [730, "Last 2 years"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Row>
        {msg && <Alert tone={msg.type === "ok" ? "good" : "bad"}>{msg.text}</Alert>}
        {data && !data.can_delete && <Alert tone="info">Only an admin can remove uploaded data — ask an admin to clean up.</Alert>}
        {loading && !data ? (
          <div style={{ fontSize: 13, color: C.muted }}>Loading uploads…</div>
        ) : !data?.uploads.length ? (
          <div style={{ fontSize: 13, color: C.muted }}>No uploads in this period.</div>
        ) : (
          <Stack gap={8}>
            {data.uploads.map((u) => {
              const asking = confirming === key(u);
              return (
                <Row key={key(u)} gap={12} style={{ border: `1px solid ${asking ? C.badLine : C.line}`, background: asking ? C.badSoft : C.surface, borderRadius: R.lg, padding: 12 }}>
                  <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>
                      {u.dataset_label} <span style={{ color: C.muted, fontWeight: 500 }}>· uploaded {fmtWhen(u.start)}</span>
                    </div>
                    <div style={{ fontSize: 13, color: C.muted, overflowWrap: "anywhere" }}>
                      {u.counts.map((c) => `${c.rows.toLocaleString("en-IN")} ${c.label.toLowerCase()}`).join(" · ")}
                      {u.dates ? ` · ${u.date_field} ${fmtDate(u.dates.from)}${u.dates.to !== u.dates.from ? ` – ${fmtDate(u.dates.to)}` : ""}` : ""}
                    </div>
                  </div>
                  {data.can_delete && (asking ? (
                    <Row gap={8}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: C.bad }}>
                        Remove {u.rows.toLocaleString("en-IN")} rows? This can't be undone.
                      </div>
                      <Button variant="dangerSolid" size="sm" onClick={() => remove(u)} disabled={busy}>
                        {busy ? "Removing…" : "Yes, remove"}
                      </Button>
                      <Button variant="quiet" size="sm" onClick={() => setConfirming(null)} disabled={busy}>Cancel</Button>
                    </Row>
                  ) : (
                    <Button variant="danger" size="sm" onClick={() => { setConfirming(key(u)); setMsg(null); }}>
                      Remove this upload
                    </Button>
                  ))}
                </Row>
              );
            })}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

function UploadFiles() {
  const [cleanup, setCleanup] = useState(false);
  const TABLE_ROWS = [
    ["Order Payments",         "order_payments",        "sub_order_no",        "Update existing rows (safe to re-upload)"],
    ["Ads Cost",               "ads_cost",              "id (auto-increment)", "Always inserts new rows"],
    ["Referral Payments",      "referral_payments",     "reward_id",           "Update existing rows"],
    ["Compensation & Recovery", "compensation_recovery", "id (auto-increment)", "Always inserts new rows"],
    ["Flipkart Settlement — Orders", "flipkart_order_payments", "order_item_id + neft_id", "Update existing rows (safe to re-upload)"],
    ["Flipkart Settlement — Ads, Fines, SPF…", "flipkart_other_charges", "sheet + neft_id + reference", "Update existing rows"],
    ["Flipkart Orders report", "flipkart_orders", "order_item_id", "Update existing rows (status refreshes)"],
  ];

  return (
    <Stack gap={16} style={{ maxWidth: 1040, marginInline: "auto", minWidth: 0 }}>

      <div style={{ display: "flex", gap: 16, alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 280px", minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 24, marginBottom: 4, lineHeight: 1.25 }}>
            Upload Data
          </div>
          <div style={{ fontSize: 13, color: C.muted }}>
            Upload the Meesho payment report — the .xlsx, or the .zip straight from the panel — and the Orders CSV.
          </div>
        </div>
        <Button onClick={() => setCleanup((v) => !v)}>
          {cleanup ? "Close clean up" : "Clean up"}
        </Button>
      </div>

      {cleanup && <CleanupPanel />}

      {/* CSS grid rather than MUI <Grid item xs>: that API was removed in MUI v6,
          so the old markup gave the two cards no width at all and they sized to
          their content instead of splitting the row evenly. */}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "repeat(2, minmax(0, 1fr))" },
          alignItems: "stretch",
          gap: { xs: 2, sm: 2.5 },
        }}
 >
        <UploadCard eyebrow="Payment Report (Excel or ZIP)">
          <UploadSection
            title="Drop the Meesho payment file here"
            subtitle="SP_ORDER_ADS_REFERRAL_PAYMENT_FILE_*.xlsx — or the .zip Meesho gives you, unopened"
            icon="chart"
            accept=".xlsx,.xls,.zip"
            endpoint="/upload/"
            isOrders={false}
 />
        </UploadCard>

        <UploadCard eyebrow="Orders CSV">
          <UploadSection
            title="Drop Orders CSV here"
            subtitle="Orders*.csv"
            icon="inventory"
            accept=".csv"
            endpoint="/upload-orders/"
            isOrders={true}
            summarize={meeshoOrdersSummary}
 />
        </UploadCard>
      </Box>

      <div>
        <div style={{ fontWeight: 600, fontSize: 19, marginBottom: 4, lineHeight: 1.25 }}>
          Flipkart
        </div>
        <div style={{ fontSize: 13, color: C.muted }}>
          Two files, both .xlsx from the Flipkart seller hub: the Settlement Report (what was paid — order items plus ads,
          fines and other charges) and the Orders report (every order and its status). Profit uses the same SKU pricing as Meesho.
        </div>
      </div>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "repeat(2, minmax(0, 1fr))" },
          alignItems: "stretch",
          gap: { xs: 2, sm: 2.5 },
        }}
 >
        <UploadCard eyebrow="Flipkart Payments (Settlement Report)">
          <UploadSection
            title="Drop the Flipkart Settlement Report here"
            subtitle="<uuid>_<timestamp>.xlsx — with the Orders, Ads, Fines… sheets"
            icon="rupee"
            accept=".xlsx,.xls"
            endpoint="/flipkart-profit/upload/"
            isOrders={true}
            summarize={flipkartPaymentsSummary}
 />
        </UploadCard>

        <UploadCard eyebrow="Flipkart Orders (Orders report)">
          <UploadSection
            title="Drop the Flipkart Orders report here"
            subtitle="<uuid>_<timestamp>.xlsx — order_item_id, order_item_status, sku…"
            icon="cart"
            accept=".xlsx,.xls"
            endpoint="/flipkart-orders/upload/"
            isOrders={true}
            summarize={flipkartOrdersSummary}
 />
        </UploadCard>
      </Box>

      <Card pad={false}>
        <div style={{ padding: 20 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: 14 }}>
            Excel Sheet → MySQL Table Mapping
          </div>
          {/* Four columns can't fit a phone; scroll the table instead of
              letting it squeeze the cells into unreadable slivers. */}
          <div style={{ overflowX: "auto", marginInline: 0, paddingInline: 0 }}>
            <Table dense minWidth={560}>
              <thead>
                <tr>
                  <Th>Excel Sheet</Th><Th>MySQL Table</Th><Th>Primary Key</Th><Th>Behaviour on Re-upload</Th>
                </tr>
              </thead>
              <tbody>
                {TABLE_ROWS.map(([sheet, table, pk, behaviour]) => (
                  <tr key={table}>
                    <Td>
                      <Badge tone="brand">{sheet}</Badge>
                    </Td>
                    <Td nowrap style={{ fontFamily: MONO }}>{table}</Td>
                    <Td nowrap tone="info" style={{ fontFamily: MONO }}>{pk}</Td>
                    <Td>
                      <div style={{ fontSize: 13, color: C.muted }}>{behaviour}</div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      </Card>
    </Stack>
  );
}

// Upload Data, and the claim sheet (?section=claims) — it was its own page.
export function UploadTab() {
  return (
    <TabbedPage title="Upload data" desc="Meesho's and Flipkart's reports, dropped here, become the numbers on every other page." tabs={[
      { key: "files", label: "Upload files", icon: "upload", Component: UploadFiles },
      { key: "claims", label: "Claim sheet", icon: "receipt", Component: ClaimSheetTab },
    ]} />
  );
}
