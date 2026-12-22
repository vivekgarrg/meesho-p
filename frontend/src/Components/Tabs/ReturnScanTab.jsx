import React, { useState, useEffect, useRef, useCallback, createContext, useContext } from "react";
import {
  Alert, Badge, Button, Card, Chip, Code, EmptyState, Facts, Field, FieldGrid, FileDrop, FilterChips, Grid, Icon, IconButton, Input, List,
  ListRow, Loading, OptionCard, PageHeader, Pagination, SearchInput, SectionTitle, Stack, StatusDot, Step, Switch, Tabs, Textarea, Toolbar,
  fmt, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { useBusiness } from "../../contexts/BusinessContext";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import { PlatformToggle } from "../shared/Platform";
import { Photo, ScanBox } from "../shared/ScanDesk";

/*
 * Returns Received & Claims.
 *
 * One return at a time, in full. Two sub-tabs on tablet / desktop:
 *
 *   Scan & details — one big scan box, then everything about the scanned
 *                    return: photo, SKU, qty, reason, the claim steps, and every
 *                    detail of the parcel, order, product and money. No list.
 *   All returns    — the filtered list. Picking one opens it in Scan & details.
 *
 * Phone: Scan → the return → "Scan next", nothing else on screen.
 *
 * A parcel may belong to another of the user's businesses (one desk receives
 * for all of them). It opens and saves the same way; a banner says whose it is.
 * The server only allows that in businesses the user is assigned to.
 *
 * Meesho / Flipkart: a switch picks whose returns the list shows. Flipkart's are
 * read from Seller Hub (Sync from Flipkart), with the same claim steps — its
 * SPF claim window is shorter. The scan box finds either marketplace's parcel.
 */

const PAGE_SIZE = 30;

const CLAIM_LABELS = {
  UNREVIEWED: "Not reviewed", NOT_REQUIRED: "No claim needed", REQUIRED: "Claim required",
  RAISED: "Claim raised", APPROVED: "Claim approved", REJECTED: "Claim rejected",
};
const CLAIM_TONE = {
  UNREVIEWED: "neutral", NOT_REQUIRED: "neutral", REQUIRED: "warn", RAISED: "info", APPROVED: "good", REJECTED: "bad",
};
const URGENCY_TONE = { ok: "good", warning: "warn", last_day: "bad", expired: "bad", none: "neutral", unknown: "neutral" };

// Touch screens (iPad, phones): no auto-focus that pops the keyboard up, and a
// camera scan button. A Bluetooth / USB scanner still works — tap the box first.
const isTouch = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

/** One short line about the claim window — enough to know if it's urgent. */
function windowText(row) {
  if (isTransit(row)) return `In transit${row.expected_delivery_date ? `, expected ${fmtDay(row.expected_delivery_date)}` : ""}`;
  const cs = row.claim_status;
  if (["RAISED", "APPROVED", "REJECTED", "NOT_REQUIRED"].includes(cs)) return "";
  const left = row.days_left;
  if (row.claim_urgency === "unknown" || left == null) return "No delivered date";
  if (left < 0) return `Window missed by ${Math.abs(left)} ${left === -1 ? "day" : "days"}`;
  if (left === 0) return "Today is the last day to claim";
  return `${left} day${left === 1 ? "" : "s"} left to claim`;
}

const isRTO = (row) => (row.type_of_return || "").toLowerCase().includes("rto");
const isFk = (row) => row?.platform === "flipkart";
const market = (row) => (isFk(row) ? "Flipkart" : "Meesho");
const keyOf = (row) => `${isFk(row) ? "fk" : "m"}-${row.id}`;
const rowUrl = (row) => (isFk(row) ? `${API}/returns/flipkart/${row.id}/` : `${API}/returns/${row.id}/`);
const PLATFORM_KEY = "returns.platform";
const isTransit = (row) => row.stage === "IN_TRANSIT";
const fmtDay = (v) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : null);

// ── Hindi alongside English ───────────────────────────────────────────────────
// Every step, question and button carries a Hindi line too, for staff who read
// Hindi more easily. A toggle turns it off; the choice is remembered.
const HINDI_KEY = "returns.hindi";
const HindiCtx = createContext(true);
const readPref = (k, dflt) => { try { const v = localStorage.getItem(k); return v == null ? dflt : v === "1"; } catch { return dflt; } };
const writePref = (k, v) => { try { localStorage.setItem(k, v ? "1" : "0"); } catch { /* private mode */ } };

/** A Hindi line under English text; nothing when Hindi is turned off. */
function Hi({ children }) {
  return useContext(HindiCtx) ? <span lang="hi" className="desk-hindi">{children}</span> : null;
}

/** English label with its Hindi under it — for big buttons. */
const Two = ({ en, hi }) => <>{en}<Hi>{hi}</Hi></>;

// ── Scanner guns ─────────────────────────────────────────────────────────────
// A scanner types a whole code in a burst (a few ms per character), with or
// without pressing Enter. When a burst ends, act as if Enter was pressed, so a
// scanner set up without an Enter suffix still saves on its own. Ordinary
// typing is far slower and never triggers it.
function useScannerInput(onScan, { minLen = 5, idleMs = 220 } = {}) {
  const last = useRef(0);
  const fast = useRef(0);
  const timer = useRef(null);
  const reset = () => { fast.current = 0; last.current = 0; clearTimeout(timer.current); };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    onKeyDown: (e) => {
      if (e.key === "Enter") { reset(); return; }
      if (e.key.length !== 1) return;
      const now = performance.now();
      if (last.current && now - last.current < 45) fast.current += 1;
      last.current = now;
    },
    onValue: (value) => {
      clearTimeout(timer.current);
      const v = (value || "").trim();
      if (v.length >= minLen && fast.current >= minLen - 2) {
        timer.current = setTimeout(() => { reset(); onScan(v); }, idleMs);
      }
    },
    reset,
  };
}

// ── Pieces ───────────────────────────────────────────────────────────────────

/** What this return is: photo, SKU, pieces, reason — big enough to read at arm's length. */
function ReturnSummary({ row }) {
  const ctx = row.order_context || {};
  const shippedSku = ctx.label?.sku || ctx.payments?.supplier_sku || null;
  const shippedQty = ctx.label?.qty ?? ctx.payments?.quantity ?? null;
  const skuMismatch = shippedSku && shippedSku.trim().toLowerCase() !== (row.sku || "").trim().toLowerCase();
  const qtyMismatch = shippedQty != null && Number(row.qty) > Number(shippedQty);
  const win = windowText(row);

  return (
    <Stack>
      <div className="ui-hero">
        <Photo url={row.image_url} fallback={row.image_fallback_url} size={132} link />
        <div>
          <span className="ui-label">SKU{isFk(row) && row.return_id ? ` of return ${row.return_id}` : ""}</span>
          <strong className={`ui-hero__name desk-sku${skuMismatch ? " desk-bad" : ""}`}>{row.sku || "—"}</strong>
          {row.variation && row.variation !== "Free Size" && <span>{row.variation}</span>}
          {row.product_name && <p className="ui-small ui-muted">{row.product_name}</p>}
          <dl className="desk-qty">
            <div><dt>Pieces</dt><dd className={qtyMismatch ? "desk-bad" : undefined}>{row.qty}</dd></div>
            {row.packet_id && <div><dt>Packet ID</dt><dd className="is-code">{row.packet_id}</dd></div>}
          </dl>
        </div>
      </div>

      {(skuMismatch || qtyMismatch) && (
        <Alert tone="bad" title="Doesn't match what we shipped">
          {skuMismatch && <div>Shipped <Code wrap>{shippedSku}</Code>, the sheet says <Code wrap>{row.sku}</Code>.</div>}
          {qtyMismatch && <div>Shipped {shippedQty}, but {row.qty} came back.</div>}
        </Alert>
      )}

      <div className="ui-inset">
        <span className="ui-label">Why it was returned</span>
        <p className="desk-reason">{row.return_reason || <span className="ui-muted">No reason on the sheet</span>}</p>
        {row.detailed_return_reason && <p className="ui-small ui-muted">“{row.detailed_return_reason}”</p>}
      </div>

      <div className="ui-tags">
        {isFk(row) && <Badge tone="flipkart">Flipkart</Badge>}
        <Badge>{isRTO(row) ? "RTO" : "Customer return"}</Badge>
        <Badge tone={CLAIM_TONE[row.claim_status]}>{CLAIM_LABELS[row.claim_status]}</Badge>
        {isTransit(row) && <Badge tone="info">In transit{row.transit_status ? `, ${row.transit_status}` : ""}</Badge>}
        {row.business_name && <Badge>{row.business_name}</Badge>}
        {win && <StatusDot tone={URGENCY_TONE[row.claim_urgency]}>{win}</StatusDot>}
      </div>

      {isFk(row) && row.received_damaged && <Alert tone="warn">Marked damaged at Return scan{row.damage_note ? `: ${row.damage_note}` : ""}.</Alert>}
      {isTransit(row) && (
        <Alert tone="info" title={`${market(row)} hasn't marked this return delivered yet${row.expected_delivery_date ? ` (expected ${fmtDay(row.expected_delivery_date)})` : ""}`}>
          Check the parcel and decide on the claim now. {isFk(row) ? `Flipkart's ${row.claim_window_days}-day claim window starts once it's delivered back.` : "The 7-day claim window starts once the Delivered sheet shows it."}
          {!isFk(row) && <Hi>यह रिटर्न इन-ट्रांज़िट शीट से है — मीशो पर अभी डिलीवर नहीं दिखा। पार्सल अभी जाँचें; क्लेम के 7 दिन डिलीवर होने के बाद गिने जाएँगे।</Hi>}
        </Alert>
      )}
    </Stack>
  );
}

/**
 * The packet id on the returned parcel. It's different on every return, so when a
 * claim is required it is stored against that return — scan it (or type it) and
 * press Enter. `autoFocus` puts the cursor here so a machine scan lands in it.
 */
function PacketStep({ row, onPatch, saving, onScanPacket, onDone, autoFocus, touch }) {
  const [packet, setPacket] = useState(row.packet_id ?? "");
  const input = useRef(null);
  useEffect(() => { setPacket(row.packet_id ?? ""); }, [row.id, row.packet_id]);
  // Right after "Claim required" the cursor jumps here (iPad included), so the
  // next thing the scanner gun reads lands in this box.
  useEffect(() => {
    if (!autoFocus) return;
    const el = input.current;
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [autoFocus, row.id]);

  const saved = !!row.packet_id;
  const dup = row.packet_duplicate_of || [];
  const save = async (value) => {
    const v = (value ?? packet).trim();
    if (!v || v === (row.packet_id ?? "")) { onDone?.(); return; }
    await onPatch(row.id, { packet_id: v });
    onDone?.();
  };
  const scanner = useScannerInput((v) => save(v));

  return (
    <Alert tone={saved ? "good" : "warn"} icon={saved ? "checkCircle" : "scan"} title={<>{saved ? "Packet ID saved" : "Scan the packet ID on this parcel"}<Hi>{saved ? "पैकेट आईडी सेव हो गई" : "इस पार्सल की पैकेट आईडी स्कैन करें"}</Hi></>}>
      <Stack gap={10}>
        {touch && (
          <Button size="lg" block className="ui-btn--two" icon="camera" onClick={onScanPacket} disabled={saving}><Two en={saved ? "Scan again with the camera" : "Scan with the camera"} hi="कैमरे से स्कैन करें" /></Button>
        )}
        <div className="ui-inline">
          <Input ref={input} value={packet} mono size="lg" aria-label="Packet ID"
            onChange={(e) => { setPacket(e.target.value); scanner.onValue(e.target.value); }}
            onKeyDown={(e) => { scanner.onKeyDown(e); if (e.key === "Enter") save(); }}
            placeholder={touch ? "Scan with the gun, or type it" : "Scan it: it saves by itself"} autoComplete="off" spellCheck={false} autoCapitalize="characters" />
          <Button variant="primary" size="lg" onClick={() => save()} disabled={saving || !packet.trim()}>Save</Button>
          {saved && <Button size="lg" variant="quiet" onClick={() => onPatch(row.id, { packet_id: "" })} disabled={saving}>Clear</Button>}
        </div>
        {dup.length > 0 && <p className="desk-bad">This packet ID is already saved on {dup.join(", ")}. Every parcel's ID is different, so check you scanned the right one.</p>}
        {row.packet_check === "MISMATCH" && <p className="desk-bad">This packet doesn't match what we shipped for this sub-order. Check you're holding the right parcel.</p>}
        {row.packet_check === "MATCH" && <StatusDot tone="good">Matches what we shipped: good evidence for the claim</StatusDot>}
        {!saved && (
          <p className="ui-small">
            {market(row)} rejects claims when the packet's order or AWB can't be seen. Saving it here keeps the proof with this return.
            <Hi>पैकेट पर ऑर्डर / AWB न दिखे तो {market(row)} क्लेम रिजेक्ट कर देता है। यहाँ सेव करने से सबूत इस रिटर्न के साथ रहता है।</Hi>
          </p>
        )}
      </Stack>
    </Alert>
  );
}

/** The claim work, as numbered steps: check the parcel → decide → packet + details. */
function ClaimPanel({ row, onPatch, saving, onScanPacket, justFlagged, onPacketDone, touch }) {
  const [amount, setAmount] = useState(row.claim_amount ?? "");
  const [reference, setReference] = useState(row.claim_reference ?? "");
  const [notes, setNotes] = useState(row.claim_notes ?? "");
  useEffect(() => {
    setAmount(row.claim_amount ?? ""); setReference(row.claim_reference ?? ""); setNotes(row.claim_notes ?? "");
  }, [row.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const cs = row.claim_status;
  const decided = ["RAISED", "APPROVED", "REJECTED"].includes(cs);
  const details = { claim_amount: amount === "" ? null : amount, claim_reference: reference, claim_notes: notes };

  const big = { size: "lg", disabled: saving, className: "ui-btn--two" };
  const check = (
    <Step n={1} done={!!row.verify_result} title={<>Check the product in your hand<Hi>हाथ में मौजूद सामान जाँचें</Hi></>}>
      <div className="desk-pair">
        <Button {...big} icon="check" variant={row.verify_result === "MATCH" ? "primary" : "secondary"} aria-pressed={row.verify_result === "MATCH"} onClick={() => onPatch(row.id, { verify_result: "MATCH" })}><Two en="Correct and fine" hi="सही और ठीक" /></Button>
        <Button {...big} icon="close" variant={row.verify_result === "MISMATCH" ? "dangerSolid" : "secondary"} aria-pressed={row.verify_result === "MISMATCH"} onClick={() => onPatch(row.id, { verify_result: "MISMATCH" })}><Two en="Wrong or damaged" hi="गलत / टूटा हुआ" /></Button>
      </div>
      {row.verify_result === "MISMATCH" && cs === "UNREVIEWED" && <p className="desk-bad">Wrong or damaged usually means a claim is required.<Hi>गलत या टूटा सामान हो तो आमतौर पर क्लेम ज़रूरी होता है।</Hi></p>}
    </Step>
  );

  let decision;
  if (cs === "UNREVIEWED") {
    decision = (
      <Step n={2} title={<>Is a claim required?<Hi>क्या क्लेम करना ज़रूरी है?</Hi></>}>
        <div className="desk-pair">
          <Button {...big} variant="primary" onClick={() => onPatch(row.id, { claim_status: "REQUIRED" }, { flagged: true })}><Two en="Claim required" hi="क्लेम ज़रूरी" /></Button>
          <Button {...big} onClick={() => onPatch(row.id, { claim_status: "NOT_REQUIRED" })}><Two en="No claim" hi="क्लेम नहीं" /></Button>
        </div>
      </Step>
    );
  } else if (cs === "REQUIRED") {
    decision = (
      <Step n={2} done title={<>Claim required: fill in the details<Hi>क्लेम ज़रूरी — जानकारी भरें</Hi></>}>
        <PacketStep row={row} onPatch={onPatch} saving={saving} onScanPacket={onScanPacket} autoFocus={justFlagged} onDone={onPacketDone} touch={touch} />
        <SectionTitle small desc={<>Once it's raised on {market(row)}<Hi>({market(row)} पर क्लेम करने के बाद भरें)</Hi></>}>Claim details</SectionTitle>
        <FieldGrid min={150}>
          <Field label="Amount (₹)"><Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" /></Field>
          <Field label={isFk(row) ? "Flipkart SPF or ticket no." : "Meesho ticket no."}><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          <Field label="Notes" style={{ gridColumn: "1 / -1" }}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="What was wrong, what proof was attached" /></Field>
        </FieldGrid>
        <div className="desk-pair">
          <Button {...big} variant="primary" icon="checkCircle" onClick={() => onPatch(row.id, { claim_status: "RAISED", ...details })}><Two en={`Claim raised on ${market(row)}`} hi={`${market(row)} पर क्लेम कर दिया`} /></Button>
          <Button {...big} onClick={() => onPatch(row.id, details)}><Two en="Save details" hi="जानकारी सेव करें" /></Button>
        </div>
        <Button variant="quiet" onClick={() => onPatch(row.id, { claim_status: "NOT_REQUIRED" })} disabled={saving} style={{ alignSelf: "flex-start" }}>No claim after all</Button>
      </Step>
    );
  } else if (decided) {
    decision = (
      <Step n={2} done title={CLAIM_LABELS[cs]}>
        <Facts keepEmpty items={[["Claim amount", row.claim_amount != null ? fmt(row.claim_amount) : null], ["Reference", row.claim_reference, true], ["Raised", fmtDay(row.claim_raised_at)], ["Packet ID", row.packet_id, true]]} />
        {row.claim_notes && <Facts items={[["Notes", row.claim_notes]]} />}
        {!row.packet_id && <PacketStep row={row} onPatch={onPatch} saving={saving} onScanPacket={onScanPacket} onDone={onPacketDone} touch={touch} />}
        <div className="ui-actions">
          {cs === "RAISED" && (
            <>
              <Button size="lg" variant="primary" onClick={() => onPatch(row.id, { claim_status: "APPROVED" })} disabled={saving}>Mark approved</Button>
              <Button size="lg" variant="danger" onClick={() => onPatch(row.id, { claim_status: "REJECTED" })} disabled={saving}>Mark rejected</Button>
            </>
          )}
          <Button size="lg" variant="quiet" icon="undo" onClick={() => onPatch(row.id, { claim_status: "REQUIRED" })} disabled={saving}>Reopen</Button>
        </div>
      </Step>
    );
  } else {
    decision = (
      <Step n={2} done title="No claim needed">
        <Button size="lg" onClick={() => onPatch(row.id, { claim_status: "REQUIRED" }, { flagged: true })} disabled={saving} style={{ alignSelf: "flex-start" }}>A claim is needed after all</Button>
      </Step>
    );
  }

  return <Stack gap={22}>{check}{decision}</Stack>;
}

/** From dispatch to claim — where this return is in its life. */
function Timeline({ row }) {
  const deadline = row.days_left != null && row.claim_urgency !== "unknown"
    ? new Date(Date.now() + row.days_left * 86400000) : null;
  const steps = [
    { label: "Dispatched", date: row.dispatch_date },
    { label: "Return created", date: row.return_created_date },
    { label: "Came back", date: row.delivered_date },
    { label: "Expected back", date: !row.delivered_date ? row.expected_delivery_date : null },
    { label: "Claim raised", date: row.claim_raised_at, pending: !row.claim_raised_at && ["REQUIRED"].includes(row.claim_status) },
    { label: "Claim deadline", date: !row.claim_raised_at && deadline ? deadline : null, tone: URGENCY_TONE[row.claim_urgency] || "warn" },
  ].filter((s) => s.date || s.pending);
  if (!steps.length) return null;
  return (
    <Card title="So far">
      <ol className="desk-timeline">
        {steps.map((s) => <li key={s.label} className={[s.pending && "is-pending", s.tone && `is-${s.tone}`].filter(Boolean).join(" ")}><span>{s.label}</span><b>{s.pending ? "Not yet" : fmtDay(s.date)}</b></li>)}
      </ol>
    </Card>
  );
}

const Links = ({ links }) => (links.some(([, href]) => href) ? (
  <div className="ui-actions">{links.map(([label, href]) => href && <Button key={label} href={href} target="_blank" rel="noreferrer" iconRight="open">{label}</Button>)}</div>
) : null);

/** Every other detail of the return — all shown, nothing to expand. */
function FlipkartDetails({ row }) {
  const shipped = row.order_context?.label;
  const proofs = row.proof_images || [];
  return (
    <Stack>
      <Timeline row={row} />
      <Grid min={300}>
        <Card title="Parcel"><Facts keepEmpty items={[["AWB (tracking id)", row.awb_number, true], ["Courier", row.courier_partner], ["Type", row.type_of_return], ["Flipkart return type", row.sub_type], ["Where it is", row.transit_status],
          ["Flipkart status", row.flipkart_status], ["Packet ID", row.packet_id, true], row.expected_delivery_date && ["Expected back", fmtDay(row.expected_delivery_date)], row.received_at && ["Received at the desk", fmtDay(row.received_at)]]} /></Card>
        <Card title="Order"><Facts keepEmpty items={[["Return id", row.return_id, true], ["Order id", row.order_no, true], ["Order item", (row.order_item_ids || row.suborder_no || "").split(",").join(", "), true], ["Return requested", fmtDay(row.requested_date)],
          ["Picked up", fmtDay(row.picked_up_date)], ["Came back", fmtDay(row.delivered_date)], ["Business", row.business_name]]} /></Card>
        <Card title="Product"><Facts keepEmpty items={[["Product", row.product_name], ["SKU", row.sku, true], (row.items || []).length > 1 && ["Items", row.items.map((i) => `${i.sku || i.order_item_id} × ${i.quantity || 1}`).join(", "), true],
          shipped && ["We shipped", `${shipped.sku || "—"} × ${shipped.qty ?? "—"}`, true], shipped?.awb_number && ["Forward AWB", shipped.awb_number, true]]} /></Card>
      </Grid>
      {proofs.length > 0 && <Card title="Flipkart's delivery photos"><div className="ui-actions">{proofs.map((u) => <Photo key={u} url={u} size={110} link />)}</div></Card>}
      <Links links={[["Track the return", row.tracking_link]]} />
    </Stack>
  );
}

function FullDetails({ row }) {
  if (isFk(row)) return <FlipkartDetails row={row} />;
  const { label: shipped, payments } = row.order_context || {};
  const moving = isTransit(row) || row.transit_status;
  return (
    <Stack>
      <Timeline row={row} />
      <Grid min={300}>
        <Card title="Parcel"><Facts keepEmpty items={[["AWB", row.awb_number, true], ["Courier", row.courier_partner], ["Type", row.type_of_return], ["Sub type", row.sub_type], ["Packet ID", row.packet_id, true], ["Return price type", row.return_price_type],
          moving && ["Transit status", row.transit_status], moving && ["Expected back", fmtDay(row.expected_delivery_date)], row.delivery_attempt && ["Delivery attempt", row.delivery_attempt]]} /></Card>
        <Card title="Order"><Facts keepEmpty items={[["Sub-order", row.suborder_no, true], ["Order no.", row.order_no, true], ["Dispatched", fmtDay(row.dispatch_date)], ["Came back", fmtDay(row.delivered_date)], ["Meesho PID", row.meesho_pid, true], ["Business", row.business_name]]} /></Card>
        <Card title="Product"><Facts keepEmpty items={[["Product", row.product_name], ["Category", row.category], ["Variation", row.variation], ["SKU", row.sku, true]]} /></Card>
        {(shipped || payments) && (
          <Card title="What we shipped, and the money"><Facts keepEmpty items={[shipped && ["Label SKU × pieces", `${shipped.sku || "—"} × ${shipped.qty ?? "—"}`, true], shipped && ["Customer", [shipped.customer_name, shipped.customer_city].filter(Boolean).join(", ")],
            payments && ["Net settlement", fmt(payments.net_settlement)], payments && ["Return shipping", fmt(payments.return_shipping_charge)]]} /></Card>
        )}
      </Grid>
      <Links links={[["Track the return", row.tracking_link], ["Proof of delivery", row.proof_of_delivery]]} />
    </Stack>
  );
}

function OtherBusinessBanner({ row }) {
  const { activeBusinessId } = useBusiness();
  if (!row.business || String(row.business) === String(activeBusinessId)) return null;
  return (
    <Alert tone="info" icon="business" title={`This return belongs to ${row.business_name}`}>
      You can still check it, mark the claim and fill in the packet ID here. It's saved to {row.business_name}.
    </Alert>
  );
}

/** One return, in full — the phone result screen and the tablet/desktop detail view. */
function ReturnDetail({ row, onPatch, saving, onScanPacket, justFlagged, onPacketDone, touch, onClose }) {
  return (
    <Stack>
      <OtherBusinessBanner row={row} />
      <Grid min={360} style={{ alignItems: "start" }}>
        <Card title="The return" actions={onClose && <IconButton size="sm" icon="close" label="Close" onClick={onClose} />}><ReturnSummary row={row} /></Card>
        <Card title="The claim">
          <ClaimPanel row={row} onPatch={onPatch} saving={saving} onScanPacket={onScanPacket}
            justFlagged={justFlagged} onPacketDone={onPacketDone} touch={touch} />
        </Card>
      </Grid>
      <FullDetails row={row} />
    </Stack>
  );
}

// ── Shared behaviour: lookup, save, list ──────────────────────────────────────

function useReturnsDesk(platform) {
  const [active, setActiveState] = useState(null);
  const activeRef = useRef(null);
  const setActive = (v) => setActiveState((p) => { const n = typeof v === "function" ? v(p) : v; activeRef.current = n; return n; });
  const [matches, setMatches] = useState([]);
  const [saving, setSaving] = useState(false);
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState(null);
  const [justFlagged, setJustFlagged] = useState(null);   // id of the return just marked "claim required"
  const [recent, setRecent] = useState([]);                // this session's scans, newest first
  const [savedAt, setSavedAt] = useState(null);

  const lookup = async (codeRaw) => {
    const code = (codeRaw ?? "").trim();
    if (!code) return { found: false };
    setLooking(true); setError(null);
    try {
      const res = await fetch(`${API}/returns/lookup/?q=${encodeURIComponent(code)}${platform === "flipkart" ? "&platform=flipkart" : ""}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.found) {
        setError(data.message || data.error || "No matching return found.");
        return { found: false };
      }
      setMatches(data.matches);
      setActive(data.matches[0]);
      setJustFlagged(null);
      setRecent((prev) => [data.matches[0], ...prev.filter((r) => keyOf(r) !== keyOf(data.matches[0]))].slice(0, 12));
      return { found: true, row: data.matches[0], data };
    } catch {
      setError("Network error. Couldn't look that up.");
      return { found: false };
    } finally {
      setLooking(false);
    }
  };

  // A row opened from the list comes without the shipped/settlement context —
  // fetch the full record so it reads exactly as a scan would.
  const open = async (row) => {
    setError(null); setJustFlagged(null); setActive(row); setMatches([row]);
    try {
      const res = await fetch(rowUrl(row));
      if (!res.ok) return;
      const data = await res.json();
      setActive((p) => (p && keyOf(p) === keyOf(data) ? data : p));
      setMatches((p) => p.map((m) => (keyOf(m) === keyOf(data) ? data : m)));
    } catch { /* the list row is already on screen */ }
  };

  // Every save is on the return open on screen (its claim steps, its packet id).
  const patch = async (id, payload, opts = {}) => {
    const row = activeRef.current?.id === id ? activeRef.current : { id, platform };
    setSaving(true);
    try {
      const res = await fetch(rowUrl(row), {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error || data.detail || "Could not save."); return null; }
      setActive(data);
      setMatches((p) => p.map((m) => (keyOf(m) === keyOf(data) ? data : m)));
      setRecent((p) => p.map((m) => (keyOf(m) === keyOf(data) ? { ...m, ...data } : m)));
      if (opts.flagged) setJustFlagged(data.id);
      setSavedAt(Date.now());
      return data;
    } catch {
      setError("Network error. Couldn't save.");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const clear = () => { setActive(null); setMatches([]); setJustFlagged(null); };
  // A link from Return Scan (?q=…) opens that return.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const q = new URLSearchParams(window.location.search).get("q");
    if (q) lookup(q);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { platform, active, setActive, matches, saving, looking, error, setError, justFlagged, recent, savedAt, lookup, open, patch, clear };
}

function SavedToast({ at }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!at) return undefined;
    setShow(true);
    const t = setTimeout(() => setShow(false), 1600);
    return () => clearTimeout(t);
  }, [at]);
  if (!show) return null;
  return <div role="status" className="desk-saved"><Icon name="check" size={18} />Saved</div>;
}

const STATE_DOT = { REQUIRED: "warn", RAISED: "info", APPROVED: "good", REJECTED: "bad" };

function RecentStrip({ recent, activeId, onOpen }) {
  if (!recent.length) return null;
  return (
    <div className="ui-chips">
      <span className="ui-small ui-muted">Scanned today</span>
      {recent.map((r) => <Chip key={keyOf(r)} active={keyOf(r) === activeId} onClick={() => onOpen(r)} tone={STATE_DOT[r.claim_status]} title={CLAIM_LABELS[r.claim_status]}>{r.sku} × {r.qty}</Chip>)}
    </div>
  );
}

const Matches = ({ matches, active, onPick }) => (matches.length > 1 ? (
  <div className="ui-chips"><span className="ui-small ui-muted">{matches.length} returns match</span>{matches.map((m) => <Chip key={keyOf(m)} active={keyOf(active) === keyOf(m)} onClick={() => onPick(m)}>{m.sku} × {m.qty}</Chip>)}</div>
) : null);

/** The one thing to do next, always in reach. */
const NextBar = ({ onDone, onNext }) => (
  <div className="desk-next">
    <Button size="lg" className="ui-btn--two" onClick={onDone}><Two en="Done" hi="हो गया" /></Button>
    <Button size="lg" className="ui-btn--two" variant="primary" icon="scan" onClick={onNext}><Two en="Scan next" hi="अगला स्कैन करें" /></Button>
  </div>
);

const Cameras = ({ desk, camera, setCamera, packetFor, setPacketFor, onScan }) => (
  <>
    {camera && <BarcodeScanner title="Scan the return" hint="Scan the label on the returned parcel" busy={desk.looking} onDetected={(code) => { setCamera(false); onScan(code); }} onClose={() => setCamera(false)} />}
    {packetFor && (
      <BarcodeScanner title="Scan the packet ID" hint="The order or AWB on the parcel's own waybill"
        onDetected={(code) => { const id = packetFor; setPacketFor(null); desk.patch(id, { packet_id: code }); }} onClose={() => setPacketFor(null)} />
    )}
  </>
);

/** A return in a list: photo, SKU and pieces, why it came back, and where its claim is. */
function ReturnItem({ r, active, onPick }) {
  const win = windowText(r);
  return (
    <ListRow active={active} onClick={() => onPick(r)} lead={<Photo url={r.image_url} fallback={r.image_fallback_url} size={52} />}
      title={<><Code wrap>{r.sku || "—"}</Code> × {r.qty} {isFk(r) && <Badge tone="info">{isTransit(r) ? "On the way" : r.delivered_date ? `Back ${fmtDay(r.delivered_date)}` : r.flipkart_status || "Flipkart"}</Badge>}</>}
      sub={<>{r.return_reason || "No reason on the sheet"}{isFk(r) && <div>{[r.awb_number, r.order_no].filter(Boolean).join(", ")}</div>}</>}
      right={<span className="desk-claim"><Badge tone={CLAIM_TONE[r.claim_status]}>{CLAIM_LABELS[r.claim_status]}</Badge>{win && <StatusDot tone={URGENCY_TONE[r.claim_urgency]}>{win}</StatusDot>}</span>} />
  );
}

// ── Phone ─────────────────────────────────────────────────────────────────────

function MobileReturns({ desk }) {
  const { active, matches, setActive, saving, looking, error, setError, justFlagged, recent, savedAt, lookup, open, patch, clear } = desk;
  const [camera, setCamera] = useState(false);
  const [packetFor, setPacketFor] = useState(null);
  const [typed, setTyped] = useState("");
  const find = (code) => lookup(code).then((r) => r.found && setTyped(""));
  const scanner = useScannerInput(find);

  const flagAndScan = async (id, payload, opts) => {
    const data = await patch(id, payload, opts);
    // Claim required → straight into scanning the packet id.
    if (data && payload.claim_status === "REQUIRED" && !data.packet_id) setPacketFor(id);
    return data;
  };

  return (
    <Stack>
      <Cameras desk={desk} camera={camera} setCamera={setCamera} packetFor={packetFor} setPacketFor={setPacketFor} onScan={lookup} />
      <SavedToast at={savedAt} />

      {!active && (
        <>
          <PageHeader title="Returns & claims" desc={<>Scan a returned parcel to see everything about it.<Hi>लौटा हुआ पार्सल स्कैन करें — उसकी पूरी जानकारी दिखेगी।</Hi></>} actions={<PlatformSwitch />} />
          <DeskToolbar />
          <Card>
            <Stack gap={12}>
              <Button variant="primary" size="lg" block className="ui-btn--two" icon="camera" onClick={() => { setError(null); setCamera(true); }}><Two en="Scan a return" hi="रिटर्न स्कैन करें" /></Button>
              <ScanBox value={typed} onChange={(v) => { setTyped(v); scanner.onValue(v); }} onSubmit={() => find(typed)} busy={looking} action="Find" small
                placeholder={desk.platform === "flipkart" ? "Or type AWB, order id or return id" : "Or type AWB, sub-order or packet ID"} aria-label="Type a code" onKeyDown={scanner.onKeyDown} />
              {error && <Alert tone="bad">{error}</Alert>}
            </Stack>
          </Card>
          {recent.length > 0 && <Card pad={false} title="Scanned this session"><List>{recent.map((r) => <ReturnItem key={keyOf(r)} r={r} onPick={open} />)}</List></Card>}
        </>
      )}

      {active && (
        <>
          <Matches matches={matches} active={active} onPick={setActive} />
          {error && <Alert tone="bad">{error}</Alert>}
          <ReturnDetail row={active} touch saving={saving} onPatch={flagAndScan} onScanPacket={() => setPacketFor(active.id)} justFlagged={justFlagged === active.id} />
          <NextBar onDone={clear} onNext={() => { clear(); setError(null); setCamera(true); }} />
        </>
      )}
    </Stack>
  );
}

// ── Tablet & desktop ──────────────────────────────────────────────────────────

const FILTERS = [
  { key: "all",       label: "All",              claim: "",           urgency: "" },
  { key: "review",    label: "Needs a decision", claim: "",           urgency: "unreviewed" },
  { key: "required",  label: "Claim required",   claim: "REQUIRED",   urgency: "" },
  { key: "attention", label: "Closing soon",     claim: "",           urgency: "attention" },
  { key: "raised",    label: "Raised",           claim: "RAISED",     urgency: "" },
  { key: "transit",   label: "In transit",       claim: "",           urgency: "", stage: "in_transit" },
];

function ReturnsList({ onPick, activeId, touch, platform }) {
  const { range, label: periodLabel } = useDateFilter();
  const [query, setQuery] = useState("");
  const [listQuery, setListQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);

  const f = FILTERS.find((x) => x.key === filter);
  // "Closing soon" and "Needs decision" are all-time: an expiring claim must never
  // be hidden by whichever period the global date bar happens to show.
  // In transit has no delivered date for the period to apply to.
  const ignorePeriod = !!f.urgency || !!f.stage;

  useEffect(() => {
    const t = setTimeout(() => setListQuery(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => { setPage(1); }, [listQuery, filter, range.date_from, range.date_to, platform]);

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ page, page_size: PAGE_SIZE });
      if (platform === "flipkart") p.set("platform", "flipkart");
      if (listQuery) p.set("q", listQuery);
      if (f.claim) p.set("claim_status", f.claim);
      if (f.urgency) p.set("urgency", f.urgency);
      if (f.stage) p.set("stage", f.stage);
      if (!ignorePeriod) {
        if (range.date_from) p.set("date_from", range.date_from);
        if (range.date_to) p.set("date_to", range.date_to);
      }
      const res = await fetch(`${API}/returns/?${p}`);
      const data = await res.json();
      setRows(data.results || []); setTotal(data.total ?? 0); setStats(data.stats || null);
    } finally { setLoading(false); }
  }, [page, listQuery, f.claim, f.urgency, f.stage, ignorePeriod, range.date_from, range.date_to, platform]);
  useEffect(() => { fetchList(); }, [fetchList]);

  const counts = {
    all: stats?.total, review: stats?.unreviewed, required: stats?.claim_required,
    attention: stats?.needs_attention, raised: stats?.claim_raised, transit: stats?.in_transit,
  };
  return (
    <Card pad={false}>
      <Toolbar inCard right={<span className="ui-small ui-muted">{ignorePeriod ? "All dates" : periodLabel}{(stats?.expired ?? 0) > 0 && <span className="desk-bad">, {stats.expired} claim {stats.expired === 1 ? "window" : "windows"} missed</span>}</span>}>
        <SearchInput value={query} onChange={setQuery} autoFocus={!touch} autoComplete="off" spellCheck={false}
          placeholder={platform === "flipkart" ? "Search SKU, AWB, order, return id or product" : "Search SKU, sub-order, AWB, packet ID or product"} />
        <FilterChips label="Returns by claim" value={filter} onChange={setFilter} options={FILTERS.map((x) => ({ value: x.key, label: x.label, count: counts[x.key], tone: x.key === "attention" && counts.attention > 0 ? "bad" : undefined }))} />
      </Toolbar>
      {loading && !rows.length ? <Loading /> : rows.length === 0 ? (
        stats?.total ? <EmptyState compact icon="search" title="No returns match" /> : (
          <EmptyState icon="returns" title={platform === "flipkart" ? "No Flipkart returns yet" : "No returns yet"}>
            {platform === "flipkart" ? "Press Sync from Flipkart. Flipkart Seller Hub must be logged in." : "Upload Meesho's returns export to get started."}</EmptyState>
        )
      ) : <List>{rows.map((r) => <ReturnItem key={keyOf(r)} r={r} active={activeId === keyOf(r)} onPick={onPick} />)}</List>}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
    </Card>
  );
}

function EmptyScan() {
  return (
    <Card title={<>Scan a returned parcel<Hi>लौटा हुआ पार्सल स्कैन करें</Hi></>} desc={<>Its full details open right here.<Hi>उसकी पूरी जानकारी यहीं खुलेगी।</Hi></>}>
      <Grid min={220}>
        <Step n={1} title={<>Scan<Hi>स्कैन करें</Hi></>}><p className="ui-muted">Scan the label on the returned parcel, or type its AWB, sub-order or packet ID.<Hi>लौटे हुए पार्सल का लेबल स्कैन करें — या उसका AWB, सब-ऑर्डर या पैकेट आईडी टाइप करें।</Hi></p></Step>
        <Step n={2} title={<>Check<Hi>जाँचें</Hi></>}><p className="ui-muted">Compare the photo, SKU and pieces with what's in your hand.<Hi>फ़ोटो, SKU और मात्रा को अपने हाथ में मौजूद सामान से मिलाएँ।</Hi></p></Step>
        <Step n={3} title={<>Decide<Hi>फ़ैसला करें</Hi></>}><p className="ui-muted">Mark if a claim is required, then scan the packet ID and fill in the claim.<Hi>क्लेम ज़रूरी है तो चुनें, फिर पैकेट आईडी स्कैन करें और क्लेम की जानकारी भरें।</Hi></p></Step>
      </Grid>
    </Card>
  );
}

function DesktopReturns({ desk }) {
  const { active, matches, setActive, saving, looking, error, setError, justFlagged, recent, savedAt, lookup, open, patch, clear, platform } = desk;
  const touch = isTouch();
  const fk = platform === "flipkart";
  const [tab, setTab] = useState("scan");
  const [query, setQuery] = useState("");
  const [camera, setCamera] = useState(false);
  const [packetFor, setPacketFor] = useState(null);
  const [showUpload, setShowUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState(null);
  const [total, setTotal] = useState(null);
  const search = useRef(null);
  // Which Meesho returns export is being uploaded.
  const [sheetKind, setSheetKind] = useState("delivered");
  const { gun, full } = useContext(DeskCtx);

  // With a scanner gun the cursor lives in the scan box. Off by default on touch
  // screens, where focusing pops the on-screen keyboard up — switch "Scanner gun"
  // on for an iPad with a Bluetooth gun.
  const refocus = useCallback(() => { if (gun) setTimeout(() => search.current?.focus({ preventScroll: true }), 0); }, [gun]);
  useEffect(() => { if (tab === "scan") refocus(); }, [tab, refocus]);
  // Counted again after each upload.
  const [uploads, setUploads] = useState(0);
  useEffect(() => {
    setTotal(null);
    fetch(`${API}/returns/?page_size=1${fk ? "&platform=flipkart" : ""}`).then((r) => r.json()).then((d) => setTotal(d.stats?.total ?? d.total ?? null)).catch(() => {});
  }, [uploads, fk]);

  const onEnter = async (code) => {
    const c = (code ?? query).trim();
    if (!c) return;
    const r = await lookup(c);
    if (r.found) setQuery("");
    refocus();
  };
  const scanner = useScannerInput((v) => onEnter(v));

  const save = async (id, payload, opts) => {
    const data = await patch(id, payload, opts);
    // After a decision the cursor goes back to the scan box — except right after
    // "Claim required", where the packet ID box takes it (on iPad too), so the
    // next scan is the packet ID.
    if (!opts?.flagged) refocus();
    return data;
  };

  const pick = (row) => { open(row); setTab("scan"); window.scrollTo?.({ top: 0, behavior: "smooth" }); };

  const handleFile = async (file) => {
    if (!file) return;
    const form = new FormData(); form.append("file", file); form.append("kind", sheetKind);
    setUploading(true); setUploadMsg(null);
    try {
      const res = await fetch(`${API}/returns/upload/`, { method: "POST", body: form });
      const data = await res.json();
      const transit = data.kind === "in_transit";
      setUploadMsg(data.success
        ? { ok: true, text: `${transit ? "In transit sheet uploaded" : "Uploaded"}: ${data.created} new, ${data.updated} updated, ${data.skipped} skipped.`
            + (transit && data.already_delivered ? ` ${data.already_delivered} were already delivered and stay that way.` : "")
            + (transit ? " These returns can now be scanned and checked before they're marked delivered." : "") }
        : { ok: false, text: data.error || "Upload failed." });
      if (data.success) setUploads((n) => n + 1);
    } catch { setUploadMsg({ ok: false, text: "Network error during upload." }); }
    finally { setUploading(false); }
  };

  const again = () => { clear(); if (!gun && touch) setCamera(true); else refocus(); window.scrollTo?.({ top: 0, behavior: "smooth" }); };
  return (
    <Stack>
      <Cameras desk={desk} camera={camera} setCamera={setCamera} packetFor={packetFor} setPacketFor={setPacketFor} onScan={onEnter} />
      <SavedToast at={savedAt} />
      <PageHeader title="Returns & claims" desc="Scan a returned parcel to see everything about it and decide on the claim."
        actions={(
          <>
            {!full && fk && <FlipkartSyncButton onDone={() => setUploads((n) => n + 1)} onNote={setUploadMsg} />}
            {!full && !fk && <Button icon="upload" onClick={() => setShowUpload((s) => !s)} aria-expanded={showUpload}>{showUpload ? "Hide upload" : "Upload returns sheet"}</Button>}
            <PlatformSwitch />
          </>
        )} />

      {showUpload && !fk && (
        <Card title="Upload Meesho's returns sheet">
          <Stack gap={14}>
            <div className="ui-options">
              <OptionCard checked={sheetKind === "delivered"} onChange={() => { setSheetKind("delivered"); setUploadMsg(null); }} title="Delivered returns" hint="Meesho: Returns, then Completed/Delivered" />
              <OptionCard checked={sheetKind === "in_transit"} onChange={() => { setSheetKind("in_transit"); setUploadMsg(null); }} title="In transit returns" hint="Meesho: Returns, then In transit" />
            </div>
            <FileDrop accept=".csv,.xlsx,.xls" busy={uploading} onFiles={([f]) => handleFile(f)} title={sheetKind === "in_transit" ? "Drop the In transit export here, or choose it" : "Drop the Delivered export here, or choose it"}
              hint={sheetKind === "in_transit" ? "Named intransit_….csv. Returns on their way show up here, so a parcel can be scanned and checked before it's marked delivered."
                : "Uploading it again is safe: claim work is never overwritten."} />
          </Stack>
        </Card>
      )}
      {uploadMsg && <Alert tone={uploadMsg.ok ? "good" : "bad"} onClose={() => setUploadMsg(null)}>{uploadMsg.text}</Alert>}

      <Tabs value={tab} onChange={setTab} right={<DeskToolbar />} tabs={[{ key: "scan", label: "Scan and details", icon: "scan" }, { key: "list", label: "All returns", icon: "list", count: total }]} />

      {tab === "list" ? (
        <ReturnsList onPick={pick} activeId={active ? keyOf(active) : null} touch={touch} platform={platform} />
      ) : (
        <>
          <Card>
            <Stack gap={12}>
              <div className="ui-lookup">
                <ScanBox ref={search} value={query} onChange={(v) => { setQuery(v); setError(null); scanner.onValue(v); }} onSubmit={() => onEnter()} busy={looking} action="Find"
                  onKeyDown={(e) => { scanner.onKeyDown(e); if (e.key === "Escape") setQuery(""); }} autoCapitalize="characters" enterKeyHint="search" aria-label="Scan a return, or type a code"
                  placeholder={fk ? "Scan a Flipkart return, or type AWB, order id or return id" : "Scan a return, or type AWB, sub-order or packet ID"} />
                {touch && <Button size="lg" icon="camera" onClick={() => { setError(null); setCamera(true); }}>Camera</Button>}
              </div>
              {error && <Alert tone="bad">{error}{!active && <> Try <b>All returns</b> to search by SKU or product.</>}</Alert>}
              <RecentStrip recent={recent} activeId={active ? keyOf(active) : null} onOpen={pick} />
            </Stack>
          </Card>
          {active ? (
            <>
              <Matches matches={matches} active={active} onPick={setActive} />
              <ReturnDetail row={active} saving={saving} onPatch={save} touch={touch}
                onScanPacket={() => setPacketFor(active.id)} justFlagged={justFlagged === active.id}
                onPacketDone={refocus} onClose={() => { clear(); refocus(); }} />
              <NextBar onDone={() => { clear(); refocus(); }} onNext={again} />
            </>
          ) : <EmptyScan />}
        </>
      )}
    </Stack>
  );
}

// ── Meesho / Flipkart ─────────────────────────────────────────────────────────

/** Whose returns the page shows — Meesho's or Flipkart's. */
function PlatformSwitch() {
  const d = useContext(DeskCtx);
  return <PlatformToggle platform={d.platform} onChange={d.setPlatform} />;
}

/** Read Flipkart's returns from Seller Hub now. */
function FlipkartSyncButton({ onDone, onNote }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); onNote(null);
    try {
      const res = await fetch(`${API}/return-scan/flipkart-sync/`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      const results = Object.entries(d.results || {});
      if (!res.ok) onNote({ ok: false, text: d.error || "Couldn't sync." });
      else onNote({ ok: !results.some(([, r]) => r.error), text: results.map(([b, r]) => `${b}: ${r.error || `${r.returns} returns, ${r.new} new`}`).join(". ") });
      onDone?.();
    } catch { onNote({ ok: false, text: "Network error. Try again." }); } finally { setBusy(false); }
  };
  return <Button icon="refresh" onClick={run} loading={busy}>{busy ? "Reading Flipkart" : "Sync from Flipkart"}</Button>;
}

// ── Desk settings: full screen, Hindi, scanner gun ───────────────────────────

const DeskCtx = createContext(null);
const GUN_KEY = "returns.scannerGun";

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

/** Full screen, Hindi and scanner-gun switches. */
function DeskToolbar() {
  const d = useContext(DeskCtx);
  return (
    <div className="ui-actions" style={{ gap: "8px 16px" }}>
      <Switch checked={d.hindi} onChange={d.setHindi} label={<>Hindi <span lang="hi">हिंदी</span></>} title="Show Hindi with English" />
      <Switch checked={d.gun} onChange={d.setGun} label="Scanner gun" title="Keep the cursor in the scan box so a scanner gun works without tapping" />
      {/* In full screen the Exit button is pinned to the top corner instead. */}
      {!d.full && <Button size="sm" variant="quiet" icon="full" onClick={d.enterFull}>Full screen</Button>}
    </div>
  );
}

// ── Tab ───────────────────────────────────────────────────────────────────────
function readPlatform() {
  try {
    const p = new URLSearchParams(window.location.search).get("platform") || localStorage.getItem(PLATFORM_KEY);
    return p === "flipkart" ? "flipkart" : "meesho";
  } catch { return "meesho"; }
}

export function ReturnScanTab() {
  const isMobile = useIsMobile();
  const [platform, setPlatformState] = useState(readPlatform);
  const desk = useReturnsDesk(platform);
  const setPlatform = (p) => {
    if (p === platform) return;
    setPlatformState(p);
    desk.clear();
    desk.setError(null);
    try {
      localStorage.setItem(PLATFORM_KEY, p);
      const u = new URL(window.location.href);
      u.searchParams.set("platform", p);
      u.searchParams.delete("q");
      window.history.replaceState(window.history.state, "", u);
    } catch { /* the choice still holds for now */ }
  };
  const shell = useRef(null);
  const [hindi, setHindiState] = useState(() => readPref(HINDI_KEY, true));
  const [gun, setGunState] = useState(() => readPref(GUN_KEY, !isTouch()));
  const [full, setFull] = useState(false);

  const setHindi = (v) => { setHindiState(v); writePref(HINDI_KEY, v); };
  const setGun = (v) => { setGunState(v); writePref(GUN_KEY, v); };

  // Full screen = the browser's own full screen where it's allowed (desktop,
  // iPad), plus a fixed overlay so the sidebar and header disappear even where
  // it isn't (iPhone). Esc / the browser's own exit leave both.
  const enterFull = async () => {
    setFull(true);
    const el = shell.current;
    try {
      if (el?.requestFullscreen) await el.requestFullscreen();
      else if (el?.webkitRequestFullscreen) el.webkitRequestFullscreen();
    } catch { /* overlay alone is fine */ }
  };
  const exitFull = async () => {
    setFull(false);
    try {
      if (fullscreenElement()) await (document.exitFullscreen?.() || document.webkitExitFullscreen?.());
    } catch { /* already out */ }
  };
  useEffect(() => {
    const onChange = () => { if (!fullscreenElement()) setFull(false); };
    // Esc leaves full screen — but not while typing, where Esc clears the box.
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (["INPUT", "TEXTAREA"].includes(e.target?.tagName)) return;
      setFull(false);
      if (fullscreenElement()) (document.exitFullscreen?.() || document.webkitExitFullscreen?.())?.catch?.(() => {});
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <DeskCtx.Provider value={{ hindi, setHindi, gun, setGun, full, enterFull, exitFull, platform, setPlatform }}>
      <HindiCtx.Provider value={hindi}>
        <div ref={shell} className={full ? "desk-full" : undefined}>
          {/* Always in reach, however far down the page has scrolled. */}
          {full && <div className="desk-full__exit"><Button icon="fullExit" onClick={exitFull} title="Leave full screen (Esc)">Exit full screen</Button></div>}
          {isMobile ? <MobileReturns desk={desk} /> : <DesktopReturns desk={desk} />}
        </div>
      </HindiCtx.Provider>
    </DeskCtx.Provider>
  );
}
