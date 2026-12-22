import React, { useState } from "react";
import {
  Alert, Button, Card, Code, Columns, EmptyState, FileDrop, FilterChips, Grid, List, ListRow, Loading, SectionTitle, Select, Stack, Toolbar,
  confirm, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { TabbedPage } from "../shared/TabbedPage";
import { ClaimSheetTab } from "./ClaimSheetTab";

const Lines = ({ rows }) => <dl className="ui-lines">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;

/** One report: what it is, where to drop it, and what the last upload did. */
function UploadSection({ title, desc, hint, drop, accept, endpoint, isOrders, summarize }) {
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
      setMsg({ type: "err", text: "Couldn't reach the server. Check your connection and try again." });
    }
    setLoading(false);
  };

  return (
    <Card title={title} desc={desc}>
      <Stack gap={12}>
        <FileDrop title={drop} hint={hint} accept={accept} busy={loading} onFiles={([f]) => handleFile(f)} />
        {msg?.type === "ok" && (
          <Alert tone="good" title="Uploaded and saved">
            <Lines rows={Object.entries(msg.data).map(([k, v]) => [k, isOrders ? num(v) : Object.entries(v).map(([kk, vv]) => `${kk}: ${vv}`).join(", ")])} />
          </Alert>
        )}
        {msg?.type === "ok" && msg.scan && <ScanCheck s={msg.scan} />}
        {msg?.type === "err" && <Alert tone="bad">{msg.text}</Alert>}
      </Stack>
    </Card>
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
    return <Alert tone="info">None of the orders in this file were scanned at Order scan.</Alert>;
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
    <Alert tone={waiting || s.dispatched_cancelled ? "warn" : "good"} title={`Order scan check: ${s.dispatched_shipped} of ${s.dispatched} dispatched parcels shipped`}>
      <Lines rows={rows} />
      {s.waiting?.length > 0 && (
        <>
          <Button size="sm" icon={open ? "up" : "down"} onClick={() => setOpen((v) => !v)}>
            {open ? "Hide" : "Show"} dispatched but not shipped{waiting > s.waiting.length ? ` (first ${s.waiting.length})` : ""}
          </Button>
          {open && <ul className="ui-notes">{s.waiting.map((w) => <li key={w.order}><Code wrap>{w.order}</Code> {[w.awb, w.courier, w.status].filter(Boolean).join(", ")}</li>)}</ul>}
        </>
      )}
    </Alert>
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

const fmtWhen = (iso) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/**
 * Every payment / order upload, by when it was made, with what it added — and
 * a way for an admin to remove the rows one upload added.
 */
function CleanupPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dataset, setDataset] = useState("");
  const [days, setDays] = useState(90);
  const [busy, setBusy] = useState(null);   // key of the upload being removed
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

  const key = (u) => `${u.dataset}-${u.start}`;
  const remove = async (u) => {
    const sure = await confirm({ title: `Remove ${num(u.rows)} rows?`, body: `Everything the ${u.dataset_label} uploaded ${fmtWhen(u.start)} added is removed. This can't be undone.`, action: "Remove", danger: true });
    if (!sure) return;
    setBusy(key(u)); setMsg(null);
    try {
      const res = await fetch(`${API}/upload-cleanup/delete/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset: u.dataset, start: u.start, end: u.end }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg({ type: "ok", text: `Removed ${num(d.rows)} rows from the ${d.dataset_label} uploaded ${fmtWhen(u.start)}.` });
        await load();
      } else setMsg({ type: "err", text: d.error || "Could not remove that upload." });
    } catch { setMsg({ type: "err", text: "Network error. Nothing was removed." }); }
    setBusy(null);
  };

  return (
    <Card pad={false} title="Clean up an upload"
      desc="Uploaded the wrong file? Find it by when it was uploaded and remove the rows it added. Rows it only updated (orders already in the system) keep their values: upload the correct file again to put those right.">
      <Toolbar inCard right={<Select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"], [365, "Last year"], [730, "Last 2 years"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>}>
        <FilterChips label="Kind of upload" value={dataset} onChange={setDataset} options={[{ value: "", label: "All uploads" }, ...(data?.datasets || []).map((d) => ({ value: d.key, label: d.label }))]} />
      </Toolbar>
      {(msg || (data && !data.can_delete)) && (
        <Stack gap={8} className="ui-pad">
          {msg && <Alert tone={msg.type === "ok" ? "good" : "bad"} onClose={() => setMsg(null)}>{msg.text}</Alert>}
          {data && !data.can_delete && <Alert tone="info">Only an admin can remove uploaded data. Ask an admin to clean up.</Alert>}
        </Stack>
      )}
      {loading && !data ? <Loading /> : !data?.uploads.length ? <EmptyState compact icon="history" title="No uploads in this period" /> : (
        <List maxHeight={460}>
          {data.uploads.map((u) => (
            <ListRow key={key(u)} title={u.dataset_label}
              sub={<>Uploaded {fmtWhen(u.start)}<div>{u.counts.map((c) => `${num(c.rows)} ${c.label.toLowerCase()}`).join(", ")}{u.dates ? `; ${u.date_field} ${fmtDate(u.dates.from)}${u.dates.to !== u.dates.from ? ` to ${fmtDate(u.dates.to)}` : ""}` : ""}</div></>}
              actions={data.can_delete && <Button variant="danger" size="sm" loading={busy === key(u)} disabled={!!busy} onClick={() => remove(u)}>Remove</Button>} />
          ))}
        </List>
      )}
    </Card>
  );
}

const SAVED = [
  ["Order Payments",         "order_payments",        "sub_order_no",        "Updates existing rows. Safe to upload again."],
  ["Ads Cost",               "ads_cost",              "id (auto-increment)", "Always adds new rows"],
  ["Referral Payments",      "referral_payments",     "reward_id",           "Updates existing rows"],
  ["Compensation & Recovery", "compensation_recovery", "id (auto-increment)", "Always adds new rows"],
  ["Flipkart settlement: orders", "flipkart_order_payments", "order_item_id + neft_id", "Updates existing rows. Safe to upload again."],
  ["Flipkart settlement: ads, fines, SPF", "flipkart_other_charges", "sheet + neft_id + reference", "Updates existing rows"],
  ["Flipkart Orders report", "flipkart_orders", "order_item_id", "Updates existing rows, so statuses refresh"],
];

function UploadFiles() {
  const [cleanup, setCleanup] = useState(false);
  return (
    <Stack>
      <SectionTitle actions={<Button icon={cleanup ? "close" : "clean"} onClick={() => setCleanup((v) => !v)} aria-expanded={cleanup}>{cleanup ? "Close clean up" : "Clean up an upload"}</Button>}
        desc="The payment report and the orders CSV, as Meesho's panel gives them.">Meesho</SectionTitle>
      {cleanup && <CleanupPanel />}
      <Grid min={320}>
        <UploadSection title="Payment report" desc="The .xlsx, or the .zip straight from the panel, unopened." drop="Drop the payment report here, or choose it"
          hint="SP_ORDER_ADS_REFERRAL_PAYMENT_FILE_….xlsx or .zip" accept=".xlsx,.xls,.zip" endpoint="/upload/" isOrders={false} />
        <UploadSection title="Orders" desc="Every order and its status." drop="Drop the orders CSV here, or choose it"
          hint="Orders….csv" accept=".csv" endpoint="/upload-orders/" isOrders summarize={meeshoOrdersSummary} />
      </Grid>
      <SectionTitle desc="Two .xlsx files from the Flipkart Seller Hub. Profit uses the same SKU pricing as Meesho.">Flipkart</SectionTitle>
      <Grid min={320}>
        <UploadSection title="Settlement report" desc="What was paid: order items, ads, fines and other charges." drop="Drop the settlement report here, or choose it"
          hint="An .xlsx with the Orders, Ads and Fines sheets" accept=".xlsx,.xls" endpoint="/flipkart-profit/upload/" isOrders summarize={flipkartPaymentsSummary} />
        <UploadSection title="Orders report" desc="Every order and its status." drop="Drop the orders report here, or choose it"
          hint="An .xlsx with order_item_id, order_item_status and sku" accept=".xlsx,.xls" endpoint="/flipkart-orders/upload/" isOrders summarize={flipkartOrdersSummary} />
      </Grid>
      <Card pad={false} title="What happens when you upload a file again" desc="Which table each sheet is saved in, and what a row is matched by.">
        <Columns rows={SAVED} rowKey={(r) => r[1]} minWidth={680} cols={[
          { label: "Sheet", strong: true, render: (r) => r[0] },
          { label: "If uploaded again", render: (r) => r[3] },
          { label: "Saved in", render: (r) => <Code muted>{r[1]}</Code> },
          { label: "Matched by", render: (r) => <Code muted>{r[2]}</Code> },
        ]} />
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
