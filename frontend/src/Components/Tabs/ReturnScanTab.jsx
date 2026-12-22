import React, { useState, useEffect, useRef, useCallback, createContext, useContext } from "react";
import {
  Alert, Badge, Button, C, Card, Field as UiField, Icon, Input, Loading, MONO, R, SHADOW, Spinner, Textarea, fmt, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { btn } from "../../legacy";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { useBusiness } from "../../contexts/BusinessContext";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import FullscreenIcon from "@mui/icons-material/Fullscreen";
import FullscreenExitIcon from "@mui/icons-material/FullscreenExit";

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
 * read from Seller Hub (↻ Sync from Flipkart), with the same claim steps — its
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
const URGENCY_COLOR = {
  ok: C.good, warning: C.warn, last_day: C.bad, expired: C.bad, none: C.muted, unknown: C.muted,
};

// Touch screens (iPad, phones): no auto-focus that pops the keyboard up, and a
// camera scan button. A Bluetooth / USB scanner still works — tap the box first.
const isTouch = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

/** One short line about the claim window — enough to know if it's urgent. */
function windowText(row) {
  if (isTransit(row)) return `In transit${row.expected_delivery_date ? ` · expected ${fmtDay(row.expected_delivery_date)}` : ""}`;
  const cs = row.claim_status;
  if (["RAISED", "APPROVED", "REJECTED", "NOT_REQUIRED"].includes(cs)) return "";
  const left = row.days_left;
  if (row.claim_urgency === "unknown" || left == null) return "No delivered date";
  if (left < 0) return `Window missed by ${Math.abs(left)}d`;
  if (left === 0) return "Last day to claim — today";
  return `${left} day${left === 1 ? "" : "s"} left to claim`;
}

const isRTO = (row) => (row.type_of_return || "").toLowerCase().includes("rto");
const isFk = (row) => row?.platform === "flipkart";
const market = (row) => (isFk(row) ? "Flipkart" : "Meesho");
const keyOf = (row) => `${isFk(row) ? "fk" : "m"}-${row.id}`;
const rowUrl = (row) => (isFk(row) ? `${API}/returns/flipkart/${row.id}/` : `${API}/returns/${row.id}/`);
const PLATFORM_KEY = "returns.platform";
const FK_BLUE = C.info;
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
function Hi({ children, size = 12.5, color, inline }) {
  const on = useContext(HindiCtx);
  if (!on) return null;
  const Tag_ = inline ? "span" : "div";
  return (
    <Tag_ lang="hi" style={{ display: inline ? "inline" : "block", fontSize: size, fontWeight: 500, lineHeight: 1.45,
      color: color || "inherit", opacity: color ? 1 : 0.85, marginTop: inline ? 0 : 2 }}>
      {children}
    </Tag_>
  );
}

/** English label with its Hindi under it — for big buttons. */
function Two({ en, hi }) {
  return <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "center", lineHeight: 1.25 }}>{en}<Hi size={12}>{hi}</Hi></span>;
}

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

// ── Pieces ────────────────────────────────────────────────────────────────────

// Meesho's photo first; if it doesn't load, the parent SKU's (`fallback`); then a placeholder.
function Photo({ url, fallback, size = 64, radius = 10 }) {
  const [tries, setTries] = useState(0);
  useEffect(() => setTries(0), [url, fallback]);
  const candidates = [url, fallback].filter((u, i, all) => u && all.indexOf(u) === i);
  const src = candidates[tries];
  const box = {
    width: size, height: size, borderRadius: radius, flexShrink: 0, overflow: "hidden",
    border: `1px solid ${C.line}`, background: C.subtle,
    display: "flex", alignItems: "center", justifyContent: "center", color: C.lineStrong,
  };
  if (!src) return <Icon name="camera" size={18} style={{ marginInline: "auto" }} />;
  return (
    <a href={src} target="_blank" rel="noreferrer" title="Open full photo" style={box}>
      <img src={src} alt="" onError={() => setTries((t) => t + 1)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
    </a>
  );
}

function Label({ children }) {
  return (
    <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: 3 }}>
      {children}
    </div>
  );
}

function Field({ label, value, mono }) {
  return (
    <div style={{ minWidth: 0 }}>
      <Label>{label}</Label>
      <div style={{ fontSize: 14, color: C.ink, fontWeight: 500, fontFamily: mono ? MONO : "inherit", wordBreak: "break-word" }}>
        {value || <span style={{ color: C.lineStrong, fontWeight: 400 }}>—</span>}
      </div>
    </div>
  );
}

function Banner({ tone = "red", icon, children }) {
  const t = {
    red: [C.badSoft, C.badLine, C.bad], amber: [C.warnSoft, C.warnLine, "#92400E"],
    blue: [C.infoSoft, "#BFDBFE", C.info], green: [C.goodSoft, C.goodLine, C.good],
  }[tone];
  return (
    <div style={{ padding: "11px 14px", borderRadius: R.lg, background: t[0], border: `1px solid ${t[1]}`, color: t[2],
      fontSize: 13, fontWeight: 500, display: "flex", gap: 9, alignItems: "flex-start", lineHeight: 1.5 }}>
      {icon}<div style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}

function StepHead({ n, title, hi, done }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
      <span style={{ width: 26, height: 26, borderRadius: R.full, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
        fontSize: 13, fontWeight: 600, background: done ? C.good : C.brand, color: C.surface }}>{done ? "✓" : n}</span>
      <span style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>{title}{hi && <Hi size={13} color={C.muted}>{hi}</Hi>}</span>
    </div>
  );
}

const bigBtn = (variant) => ({ ...btn(variant, "lg"), padding: "16px 12px", fontSize: 16, borderRadius: R.lg, minHeight: 52 });

/** What this return is: photo, SKU, qty, reason — big enough to read at arm's length. */
function ReturnSummary({ row, compact }) {
  const ctx = row.order_context || {};
  const shippedSku = ctx.label?.sku || ctx.payments?.supplier_sku || null;
  const shippedQty = ctx.label?.qty ?? ctx.payments?.quantity ?? null;
  const skuMismatch = shippedSku && shippedSku.trim().toLowerCase() !== (row.sku || "").trim().toLowerCase();
  const qtyMismatch = shippedQty != null && Number(row.qty) > Number(shippedQty);
  const win = windowText(row);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: compact ? 14 : 20, alignItems: "flex-start", flexWrap: "wrap" }}>
        <Photo url={row.image_url} fallback={row.image_fallback_url} size={compact ? 118 : 150} radius={16} />
        <div style={{ minWidth: 0, flex: "1 1 200px" }}>
          <Label>SKU{isFk(row) && row.return_id ? ` · return ${row.return_id}` : ""}</Label>
          <div style={{ fontFamily: MONO, fontWeight: 600, lineHeight: 1.2, wordBreak: "break-all",
            fontSize: compact ? 20 : 24, color: skuMismatch ? C.bad : C.ink }}>{row.sku || "—"}</div>
          {row.variation && row.variation !== "Free Size" && (
            <div style={{ fontSize: 14, color: C.ink2, marginTop: 3, fontWeight: 500 }}>{row.variation}</div>
          )}
          {row.product_name && (
            <div style={{ fontSize: 13, color: C.muted, marginTop: 4, lineHeight: 1.4 }}>{row.product_name}</div>
          )}
          <div style={{ display: "flex", gap: 22, marginTop: 12, flexWrap: "wrap" }}>
            <div>
              <Label>Qty</Label>
              <div style={{ fontWeight: 600, fontSize: compact ? 38 : 46, lineHeight: 1, color: qtyMismatch ? C.bad : C.ink }}>
                {row.qty}
              </div>
            </div>
            {row.packet_id && (
              <div style={{ minWidth: 0 }}>
                <Label>Packet ID</Label>
                <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 16, color: C.ink, wordBreak: "break-all" }}>{row.packet_id}</div>
              </div>
            )}
          </div>
        </div>
      </div>

      <div style={{ padding: "12px 14px", borderRadius: R.lg, background: C.subtle, border: `1px solid ${C.line}` }}>
        <Label>Why it was returned</Label>
        <div style={{ fontSize: 16, fontWeight: 600, color: C.ink, lineHeight: 1.4 }}>
          {row.return_reason || <span style={{ color: C.faint, fontWeight: 500 }}>No reason on the sheet</span>}
        </div>
        {row.detailed_return_reason && (
          <div style={{ fontSize: 13, color: C.ink2, marginTop: 5, lineHeight: 1.5 }}>“{row.detailed_return_reason}”</div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {isFk(row) && <Badge tone="info">Flipkart</Badge>}
        <Badge tone={isRTO(row) ? "bad" : "brand"}>{isRTO(row) ? "RTO" : "Customer return"}</Badge>
        <Badge tone={CLAIM_TONE[row.claim_status]}>{CLAIM_LABELS[row.claim_status]}</Badge>
        {isTransit(row) && <Badge tone="info">In transit{row.transit_status ? ` · ${row.transit_status}` : ""}</Badge>}
        {row.business_name && <Badge tone="info">{row.business_name}</Badge>}
        {win && <span style={{ fontSize: 13, fontWeight: 600, color: URGENCY_COLOR[row.claim_urgency] || C.muted }}>{win}</span>}
      </div>

      {isFk(row) && row.received_damaged && (
        <Banner tone="amber">Marked damaged at Return Scan{row.damage_note ? ` — ${row.damage_note}` : ""}.</Banner>
      )}
      {isFk(row) && isTransit(row) && (
        <Banner tone="blue">
          <div>Flipkart hasn't delivered this return back yet{row.expected_delivery_date ? <> (expected {fmtDay(row.expected_delivery_date)})</> : null}.
            Check the parcel and decide on the claim now; Flipkart's {row.claim_window_days}-day claim window starts once it's delivered back.</div>
        </Banner>
      )}
      {!isFk(row) && isTransit(row) && (
        <Banner tone="blue">
          <div>From the <strong>In transit</strong> sheet — Meesho hasn't marked this return delivered yet
            {row.expected_delivery_date ? <> (expected {fmtDay(row.expected_delivery_date)})</> : null}.
            Check the parcel and decide on the claim now; the 7-day claim window starts once the Delivered sheet shows it.</div>
          <Hi size={12}>यह रिटर्न इन-ट्रांज़िट शीट से है — मीशो पर अभी डिलीवर नहीं दिखा। पार्सल अभी जाँचें; क्लेम के 7 दिन डिलीवर होने के बाद गिने जाएँगे।</Hi>
        </Banner>
      )}

      {(skuMismatch || qtyMismatch) && (
        <Banner icon={<Icon name="error" size={20} style={{ flexShrink: 0 }} />}>
          Doesn't match what we shipped:
          {skuMismatch && <div>· shipped <strong>{shippedSku}</strong>, sheet says <strong>{row.sku}</strong></div>}
          {qtyMismatch && <div>· shipped <strong>{shippedQty}</strong>, but <strong>{row.qty}</strong> came back</div>}
        </Banner>
      )}
    </div>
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
    <Alert tone={saved ? "good" : "warn"}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <Icon name="scan" size={20} style={{ color: saved ? C.good : C.warn }} />
        <span style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>
          {saved ? "Packet ID saved" : "Scan the packet ID on this parcel"}
          <Hi size={13} color={C.ink2}>{saved ? "पैकेट आईडी सेव हो गई" : "इस पार्सल की पैकेट आईडी स्कैन करें"}</Hi>
        </span>
        {saved && <Icon name="checkCircle" size={20} style={{ color: C.good }} />}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {touch && (
          <button onClick={onScanPacket} disabled={saving} style={{ ...bigBtn("secondary"), flex: "1 1 100%" }}>
            <Icon name="camera" size={20} style={{ verticalAlign: "-4px" }} />&nbsp;<Two en={saved ? "Scan again with camera" : "Scan with camera"} hi="कैमरे से स्कैन करें" />
          </button>
        )}
        <Input
          ref={input}
          value={packet}
          onChange={(e) => { setPacket(e.target.value); scanner.onValue(e.target.value); }}
          onKeyDown={(e) => { scanner.onKeyDown(e); if (e.key === "Enter") save(); }}
          placeholder={touch ? "Scan with the gun, or type it" : "Scan with the machine — it saves by itself"}
          autoComplete="off" spellCheck={false} autoCapitalize="characters"
 mono style={{ flex: "1 1 200px", minWidth: 0 }}
 />
        <Button onClick={() => save()} disabled={saving || !packet.trim()}
 variant="primary" size="lg">
          Save
        </Button>
        {saved && (
          <Button onClick={() => onPatch(row.id, { packet_id: "" })} disabled={saving} size="lg">Clear</Button>
        )}
      </div>
      {dup.length > 0 && (
        <div style={{ marginTop: 9, fontSize: 13, color: C.bad, fontWeight: 600 }}>
          This packet ID is already saved on {dup.join(", ")} — every parcel's ID is different, so check you scanned the right one.
        </div>
      )}
      {row.packet_check === "MISMATCH" && (
        <div style={{ marginTop: 9, fontSize: 13, color: C.bad, fontWeight: 600 }}>
          This packet doesn't match what we shipped for this sub-order — check you're holding the right parcel.
        </div>
      )}
      {row.packet_check === "MATCH" && (
        <div style={{ marginTop: 9, fontSize: 13, color: C.good, fontWeight: 600 }}>Matches what we shipped — good evidence for the claim.</div>
      )}
      {!saved && (
        <div style={{ marginTop: 9, fontSize: 12, color: C.warn, lineHeight: 1.5 }}>
          {market(row)} rejects claims when the packet's order / AWB isn't visible. Saving it here keeps the proof with this return.
          <Hi size={12}>पैकेट पर ऑर्डर / AWB न दिखे तो {market(row)} क्लेम रिजेक्ट कर देता है। यहाँ सेव करने से सबूत इस रिटर्न के साथ रहता है।</Hi>
        </div>
      )}
    </Alert>
  );
}

/** The claim work, as numbered steps: check the parcel → decide → packet + details. */
function ClaimPanel({ row, onPatch, saving, onScanPacket, justFlagged, onPacketDone, touch, compact }) {
  const [amount, setAmount] = useState(row.claim_amount ?? "");
  const [reference, setReference] = useState(row.claim_reference ?? "");
  const [notes, setNotes] = useState(row.claim_notes ?? "");
  useEffect(() => {
    setAmount(row.claim_amount ?? ""); setReference(row.claim_reference ?? ""); setNotes(row.claim_notes ?? "");
  }, [row.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const cs = row.claim_status;
  const decided = ["RAISED", "APPROVED", "REJECTED"].includes(cs);
  const details = { claim_amount: amount === "" ? null : amount, claim_reference: reference, claim_notes: notes };

  const check = (
    <div>
      <StepHead n={1} title="Check the product in your hand" hi="हाथ में मौजूद सामान जाँचें" done={!!row.verify_result} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <button onClick={() => onPatch(row.id, { verify_result: "MATCH" })} disabled={saving}
          style={bigBtn(row.verify_result === "MATCH" ? "success" : "ghost")}><Two en="✓ Correct & fine" hi="सही और ठीक" /></button>
        <button onClick={() => onPatch(row.id, { verify_result: "MISMATCH" })} disabled={saving}
          style={bigBtn(row.verify_result === "MISMATCH" ? "danger" : "ghost")}><Two en="✗ Wrong / damaged" hi="गलत / टूटा हुआ" /></button>
      </div>
      {row.verify_result === "MISMATCH" && cs === "UNREVIEWED" && (
        <p style={{ fontSize: 13, color: C.bad, fontWeight: 500, marginTop: 8 }}>Wrong or damaged usually means a claim is required.<Hi size={12}>गलत या टूटा सामान हो तो आमतौर पर क्लेम ज़रूरी होता है।</Hi></p>
      )}
    </div>
  );

  let decision;
  if (cs === "UNREVIEWED") {
    decision = (
      <div>
        <StepHead n={2} title="Is a claim required?" hi="क्या क्लेम करना ज़रूरी है?" />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <button onClick={() => onPatch(row.id, { claim_status: "REQUIRED" }, { flagged: true })} disabled={saving} style={bigBtn("primary")}>
            <Two en="Claim required" hi="क्लेम ज़रूरी" />
          </button>
          <button onClick={() => onPatch(row.id, { claim_status: "NOT_REQUIRED" })} disabled={saving} style={bigBtn("ghost")}>
            <Two en="No claim" hi="क्लेम नहीं" />
          </button>
        </div>
      </div>
    );
  } else if (cs === "REQUIRED") {
    decision = (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <StepHead n={2} title="Claim required — fill in the details" hi="क्लेम ज़रूरी — जानकारी भरें" done />
        <PacketStep row={row} onPatch={onPatch} saving={saving} onScanPacket={onScanPacket}
          autoFocus={justFlagged} onDone={onPacketDone} touch={touch} />
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: C.ink2, marginBottom: 8 }}>
            Claim details <span style={{ fontWeight: 400, color: C.faint }}>(fill in once raised on {market(row)})</span>
            <Hi size={12} color={C.muted}>क्लेम की जानकारी ({market(row)} पर क्लेम करने के बाद भरें)</Hi>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: compact ? "1fr 1fr" : "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
            <UiField label="Amount (₹)">
              <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
            </UiField>
            <UiField label={isFk(row) ? "Flipkart SPF / ticket ref" : "Meesho ticket ref"}>
              <Input value={reference} onChange={(e) => setReference(e.target.value)} />
            </UiField>
            <UiField label="Notes" style={{ gridColumn: "1 / -1" }}>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2}
                placeholder="What was wrong, what proof was attached…"
 style={{ resize: "vertical" }} />
            </UiField>
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: compact ? "1fr" : "1fr 1fr", gap: 10 }}>
          <button onClick={() => onPatch(row.id, { claim_status: "RAISED", ...details })} disabled={saving} style={bigBtn("success")}>
            <Icon name="checkCircle" size={20} style={{ verticalAlign: "-4px" }} />&nbsp;<Two en={`Claim raised on ${market(row)}`} hi={`${market(row)} पर क्लेम कर दिया`} />
          </button>
          <button onClick={() => onPatch(row.id, details)} disabled={saving} style={bigBtn("ghostOrange")}><Two en="Save details" hi="जानकारी सेव करें" /></button>
        </div>
        <Button onClick={() => onPatch(row.id, { claim_status: "NOT_REQUIRED" })} disabled={saving}
 style={{ alignSelf: "flex-start" }}>Actually, no claim</Button>
      </div>
    );
  } else if (decided) {
    decision = (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <StepHead n={2} title={CLAIM_LABELS[cs]} done />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 12 }}>
          <Field label="Claim amount" value={row.claim_amount != null ? fmt(row.claim_amount) : null} mono />
          <Field label="Reference" value={row.claim_reference} mono />
          <Field label="Raised" value={fmtDay(row.claim_raised_at)} />
          <Field label="Packet ID" value={row.packet_id} mono />
        </div>
        {row.claim_notes && <Field label="Notes" value={row.claim_notes} />}
        {!row.packet_id && (
          <PacketStep row={row} onPatch={onPatch} saving={saving} onScanPacket={onScanPacket} onDone={onPacketDone} touch={touch} />
        )}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {cs === "RAISED" && (
            <>
              <button onClick={() => onPatch(row.id, { claim_status: "APPROVED" })} disabled={saving} style={{ ...bigBtn("success"), flex: "1 1 140px" }}>Mark approved</button>
              <button onClick={() => onPatch(row.id, { claim_status: "REJECTED" })} disabled={saving} style={{ ...bigBtn("danger"), flex: "1 1 140px" }}>Mark rejected</button>
            </>
          )}
          <Button onClick={() => onPatch(row.id, { claim_status: "REQUIRED" })} disabled={saving} >Reopen</Button>
        </div>
      </div>
    );
  } else {
    decision = (
      <div>
        <StepHead n={2} title="No claim needed" done />
        <button onClick={() => onPatch(row.id, { claim_status: "REQUIRED" }, { flagged: true })} disabled={saving} style={bigBtn("ghostOrange")}>
          Claim is needed after all
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {check}
      <div style={{ borderTop: `1px dashed ${C.line}`, paddingTop: 16 }}>{decision}</div>
    </div>
  );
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
    { label: "Claim deadline", date: !row.claim_raised_at && deadline ? deadline : null, warn: true },
  ].filter((s) => s.date || s.pending);
  if (!steps.length) return null;
  return (
    <div style={{ display: "flex", gap: 0, overflowX: "auto", paddingBottom: 4 }}>
      {steps.map((s, i) => (
        <div key={s.label} style={{ flex: "1 0 120px", position: "relative", paddingTop: 18 }}>
          <div style={{ position: "absolute", top: 6, left: 0, right: i === steps.length - 1 ? "50%" : 0, height: 2,
            background: C.line, ...(i === 0 ? { left: "50%" } : {}) }} />
          <div style={{ position: "absolute", top: 0, left: "50%", transform: "translateX(-50%)", width: 14, height: 14, borderRadius: R.full,
            background: s.pending ? C.surface : s.warn ? URGENCY_COLOR[row.claim_urgency] || C.warn : C.brand,
            border: `2px solid ${s.warn ? URGENCY_COLOR[row.claim_urgency] || C.warn : C.brand}` }} />
          <div style={{ textAlign: "center", fontSize: 12, fontWeight: 600, color: C.muted, marginTop: 6 }}>{s.label}</div>
          <div style={{ textAlign: "center", fontSize: 13, fontWeight: 600, color: s.warn ? URGENCY_COLOR[row.claim_urgency] || C.ink : C.ink }}>
            {s.pending ? "Not yet" : fmtDay(s.date)}
          </div>
        </div>
      ))}
    </div>
  );
}

function DetailCard({ title, children }) {
  return (
    <div style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, padding: "14px 16px", background: C.surface }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 12 }}>{title}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 14 }}>{children}</div>
    </div>
  );
}

/** Every other detail of the return — all shown, nothing to expand. */
function FlipkartDetails({ row }) {
  const shipped = row.order_context?.label;
  const proofs = row.proof_images || [];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Timeline row={row} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 12 }}>
        <DetailCard title="Parcel">
          <Field label="AWB (tracking id)" value={row.awb_number} mono />
          <Field label="Courier" value={row.courier_partner} />
          <Field label="Type" value={row.type_of_return} />
          <Field label="Flipkart return type" value={row.sub_type} />
          <Field label="Where it is" value={row.transit_status} />
          <Field label="Flipkart status" value={row.flipkart_status} />
          <Field label="Packet ID" value={row.packet_id} mono />
          {row.expected_delivery_date && <Field label="Expected back" value={fmtDay(row.expected_delivery_date)} />}
          {row.received_at && <Field label="Received at desk" value={fmtDay(row.received_at)} />}
        </DetailCard>
        <DetailCard title="Order">
          <Field label="Return id" value={row.return_id} mono />
          <Field label="Order id" value={row.order_no} mono />
          <Field label="Order item" value={(row.order_item_ids || row.suborder_no || "").split(",").join(", ")} mono />
          <Field label="Return requested" value={fmtDay(row.requested_date)} />
          <Field label="Picked up" value={fmtDay(row.picked_up_date)} />
          <Field label="Came back" value={fmtDay(row.delivered_date)} />
          <Field label="Business" value={row.business_name} />
        </DetailCard>
        <DetailCard title="Product">
          <Field label="Product" value={row.product_name} />
          <Field label="SKU" value={row.sku} mono />
          {(row.items || []).length > 1 && <Field label="Items" value={row.items.map((i) => `${i.sku || i.order_item_id} × ${i.quantity || 1}`).join(", ")} mono />}
          {shipped && <Field label="We shipped" value={`${shipped.sku || "—"} × ${shipped.qty ?? "—"}`} mono />}
          {shipped?.awb_number && <Field label="Forward AWB" value={shipped.awb_number} mono />}
        </DetailCard>
      </div>
      {proofs.length > 0 && (
        <div style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, padding: "14px 16px", background: C.surface }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 12 }}>Flipkart's delivery photos</div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>{proofs.map((u) => <Photo key={u} url={u} size={110} radius={12} />)}</div>
        </div>
      )}
      {row.tracking_link && (
        <Button href={row.tracking_link} target="_blank" rel="noreferrer" style={{ alignSelf: "flex-start" }}>
          Track return <Icon name="open" size={14} style={{ verticalAlign: "-2px" }} />
        </Button>
      )}
    </div>
  );
}

function FullDetails({ row }) {
  if (isFk(row)) return <FlipkartDetails row={row} />;
  const ctx = row.order_context || {};
  const shipped = ctx.label;
  const payments = ctx.payments;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Timeline row={row} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 12 }}>
        <DetailCard title="Parcel">
          <Field label="AWB" value={row.awb_number} mono />
          <Field label="Courier" value={row.courier_partner} />
          <Field label="Type" value={row.type_of_return} />
          <Field label="Sub type" value={row.sub_type} />
          <Field label="Packet ID" value={row.packet_id} mono />
          <Field label="Return price type" value={row.return_price_type} />
          {(isTransit(row) || row.transit_status) && <Field label="Transit status" value={row.transit_status} />}
          {(isTransit(row) || row.transit_status) && <Field label="Expected back" value={fmtDay(row.expected_delivery_date)} />}
          {row.delivery_attempt && <Field label="Delivery attempt" value={row.delivery_attempt} />}
        </DetailCard>
        <DetailCard title="Order">
          <Field label="Sub-order" value={row.suborder_no} mono />
          <Field label="Order no" value={row.order_no} mono />
          <Field label="Dispatched" value={fmtDay(row.dispatch_date)} />
          <Field label="Came back" value={fmtDay(row.delivered_date)} />
          <Field label="Meesho PID" value={row.meesho_pid} mono />
          <Field label="Business" value={row.business_name} />
        </DetailCard>
        <DetailCard title="Product">
          <Field label="Product" value={row.product_name} />
          <Field label="Category" value={row.category} />
          <Field label="Variation" value={row.variation} />
          <Field label="SKU" value={row.sku} mono />
        </DetailCard>
        {(shipped || payments) && (
          <DetailCard title="What we shipped & money">
            {shipped && <Field label="Label SKU × qty" value={`${shipped.sku || "—"} × ${shipped.qty ?? "—"}`} mono />}
            {shipped && <Field label="Customer" value={[shipped.customer_name, shipped.customer_city].filter(Boolean).join(" · ")} />}
            {payments && <Field label="Net settlement" value={fmt(payments.net_settlement)} mono />}
            {payments && <Field label="Return shipping" value={fmt(payments.return_shipping_charge)} mono />}
          </DetailCard>
        )}
      </div>
      {(row.tracking_link || row.proof_of_delivery) && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {row.tracking_link && (
            <Button href={row.tracking_link} target="_blank" rel="noreferrer" >
              Track return <Icon name="open" size={14} style={{ verticalAlign: "-2px" }} />
            </Button>
          )}
          {row.proof_of_delivery && (
            <Button href={row.proof_of_delivery} target="_blank" rel="noreferrer" >
              Proof of delivery <Icon name="open" size={14} style={{ verticalAlign: "-2px" }} />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function OtherBusinessBanner({ row }) {
  const { activeBusinessId } = useBusiness();
  if (!row.business || String(row.business) === String(activeBusinessId)) return null;
  return (
    <Banner tone="blue" icon={<Icon name="business" size={20} style={{ flexShrink: 0 }} />}>
      This return belongs to <b>{row.business_name}</b>. You can still check it, mark the claim and fill in the packet ID here —
      it's saved to {row.business_name}.
    </Banner>
  );
}

/** One return, in full — the phone result screen and the tablet/desktop detail view. */
function ReturnDetail({ row, onPatch, saving, onScanPacket, justFlagged, onPacketDone, compact, touch, onClose }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <OtherBusinessBanner row={row} />
      <div style={{ display: "grid", gridTemplateColumns: compact ? "1fr" : "repeat(auto-fit, minmax(min(100%, 360px), 1fr))", gap: 16, alignItems: "start" }}>
        <Card style={{ position: "relative" }}>
          {onClose && (
            <button onClick={onClose} title="Close" aria-label="Close"
              style={{ position: "absolute", top: 10, right: 10, background: "none", border: "none", cursor: "pointer", color: C.faint, padding: 6 }}>
              <Icon name="close" size={24} />
            </button>
          )}
          <ReturnSummary row={row} compact={compact} />
        </Card>
        <Card>
          <ClaimPanel row={row} onPatch={onPatch} saving={saving} onScanPacket={onScanPacket}
            justFlagged={justFlagged} onPacketDone={onPacketDone} touch={touch} compact={compact} />
        </Card>
      </div>
      <FullDetails row={row} />
    </div>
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
      setError("Network error — could not look that up.");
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
      setError("Network error — could not save.");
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
  return (
    <div role="status" style={{ position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: "calc(96px + env(safe-area-inset-bottom, 0px))",
      zIndex: 30, background: C.ink, color: C.surface, padding: "9px 18px", borderRadius: R.full, fontSize: 13, fontWeight: 600,
      boxShadow: SHADOW.pop }}>
      Saved
    </div>
  );
}

function RecentStrip({ recent, activeId, onOpen }) {
  if (!recent.length) return null;
  return (
    <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2, alignItems: "center" }}>
      <span style={{ fontSize: 11, fontWeight: 600, color: C.faint, whiteSpace: "nowrap" }}>Scanned today</span>
      {recent.map((r) => (
        <button key={keyOf(r)} onClick={() => onOpen(r)}
          style={{ display: "flex", alignItems: "center", gap: 6, padding: "5px 10px 5px 5px", borderRadius: R.full, cursor: "pointer", whiteSpace: "nowrap",
            border: `1px solid ${keyOf(r) === activeId ? C.brand : C.line}`, background: keyOf(r) === activeId ? C.brandSoft : C.surface }}>
          <Photo url={r.image_url} fallback={r.image_fallback_url} size={26} radius={999} />
          <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 12, color: C.ink }}>{r.sku} ×{r.qty}</span>
          <span style={{ width: 8, height: 8, borderRadius: R.full, background: { REQUIRED: C.warn, RAISED: C.info, APPROVED: C.good, REJECTED: C.bad }[r.claim_status] || C.lineStrong }} />
        </button>
      ))}
    </div>
  );
}

// ── Phone ─────────────────────────────────────────────────────────────────────

function MobileReturns({ desk }) {
  const { active, matches, setActive, saving, looking, error, setError, justFlagged, recent, savedAt, lookup, open, patch, clear } = desk;
  const [camera, setCamera] = useState(false);
  const [packetFor, setPacketFor] = useState(null);
  const [typed, setTyped] = useState("");
  const scanner = useScannerInput((v) => lookup(v).then((r) => r.found && setTyped("")));

  const scanned = async (code) => {
    setCamera(false);
    await lookup(code);
  };
  const flagAndScan = async (id, payload, opts) => {
    const data = await patch(id, payload, opts);
    // Claim required → straight into scanning the packet id.
    if (data && payload.claim_status === "REQUIRED" && !data.packet_id) setPacketFor(id);
    return data;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingBottom: active ? 84 : 0 }}>
      {camera && (
        <BarcodeScanner title="Scan the return" hint="Scan the label on the returned parcel" busy={looking}
          onDetected={scanned} onClose={() => setCamera(false)} />
      )}
      {packetFor && (
        <BarcodeScanner title="Scan the packet ID" hint="The order / AWB on the parcel's own waybill"
          onDetected={(code) => { const id = packetFor; setPacketFor(null); patch(id, { packet_id: code }); }}
          onClose={() => setPacketFor(null)} />
      )}
      <SavedToast at={savedAt} />

      {!active && (
        <>
          <div>
            <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink }}>Returns</h1>
            <p style={{ fontSize: 13, color: C.muted, marginTop: 3 }}>Scan a returned parcel to see everything about it.</p>
            <Hi size={12.5} color={C.muted}>लौटा हुआ पार्सल स्कैन करें — उसकी पूरी जानकारी दिखेगी।</Hi>
          </div>
          <PlatformSwitch />
          <DeskToolbar compact />
          <Button onClick={() => { setError(null); setCamera(true); }}
 variant="primary" size="lg" block>
            <Icon name="camera" size={24} style={{ verticalAlign: "-7px" }} />&nbsp;<Two en="Scan return" hi="रिटर्न स्कैन करें" />
          </Button>
          <div style={{ display: "flex", gap: 8 }}>
            <Input value={typed} onChange={(e) => { setTyped(e.target.value); scanner.onValue(e.target.value); }} placeholder={desk.platform === "flipkart" ? "…or type AWB / order id / return id" : "…or type AWB / sub-order / packet ID"}
              onKeyDown={(e) => { scanner.onKeyDown(e); if (e.key === "Enter") { lookup(typed).then((r) => r.found && setTyped("")); } }}
              autoComplete="off" mono style={{ flex: 1 }} />
            <Button onClick={() => lookup(typed).then((r) => r.found && setTyped(""))} disabled={looking || !typed.trim()}
 variant="soft">Find</Button>
          </div>
          {error && <Banner>{error}</Banner>}
          {recent.length > 0 && (
            <div>
              <Label>Scanned this session</Label>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                {recent.map((r) => (
                  <Card key={keyOf(r)} onClick={() => open(r)}
 as="div" style={{ display: "flex", gap: 10, alignItems: "center", cursor: "pointer" }}>
                    <Photo url={r.image_url} fallback={r.image_fallback_url} size={44} radius={8} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink, wordBreak: "break-all" }}>{r.sku} × {r.qty}</div>
                      <div style={{ fontSize: 12, color: C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.return_reason || "No reason"}</div>
                    </div>
                    <Badge tone={CLAIM_TONE[r.claim_status]}>{CLAIM_LABELS[r.claim_status]}</Badge>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {active && (
        <>
          {matches.length > 1 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {matches.map((m) => (
                <Button key={keyOf(m)} onClick={() => setActive(m)}
 variant={keyOf(active) === keyOf(m) ? "primary" : "secondary"} size="sm">
                  {m.sku} ×{m.qty}
                </Button>
              ))}
            </div>
          )}
          {error && <Banner>{error}</Banner>}
          <ReturnDetail row={active} compact touch saving={saving} onPatch={flagAndScan}
            onScanPacket={() => setPacketFor(active.id)} justFlagged={justFlagged === active.id} />

          {/* The one thing to do next, always in reach. */}
          <div style={{
            position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 20, padding: "10px 14px calc(10px + env(safe-area-inset-bottom))",
            background: "rgba(255,255,255,0.97)", borderTop: `1px solid ${C.line}`, display: "flex", gap: 10,
          }}>
            <Button onClick={clear} size="lg"><Two en="Done" hi="हो गया" /></Button>
            <Button onClick={() => { clear(); setError(null); setCamera(true); }}
 variant="primary" size="lg" style={{ flex: 1 }}>
              <Icon name="scan" size={24} style={{ verticalAlign: "-5px" }} />&nbsp;<Two en="Scan next" hi="अगला स्कैन करें" />
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Tablet & desktop ──────────────────────────────────────────────────────────

const FILTERS = [
  { key: "all",       label: "All",              claim: "",           urgency: "" },
  { key: "review",    label: "Needs decision",   claim: "",           urgency: "unreviewed" },
  { key: "required",  label: "Claim required",   claim: "REQUIRED",   urgency: "" },
  { key: "attention", label: "Closing soon",     claim: "",           urgency: "attention" },
  { key: "raised",    label: "Raised",           claim: "RAISED",     urgency: "" },
  { key: "transit",   label: "In transit",       claim: "",           urgency: "", stage: "in_transit" },
];

function SubTabs({ tab, setTab, total }) {
  const tabs = [
    { key: "scan", label: "Scan & details", icon: <Icon name="scan" size={20} /> },
    { key: "list", label: `All returns${total != null ? ` · ${total}` : ""}`, icon: <Icon name="search" size={20} /> },
  ];
  return (
    <div role="tablist" style={{ display: "inline-flex", gap: 4, padding: 4, background: C.sunken, borderRadius: R.lg, alignSelf: "flex-start", maxWidth: "100%" }}>
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
          style={{ display: "flex", alignItems: "center", gap: 7, padding: "11px 18px", borderRadius: R.md, border: "none", cursor: "pointer",
            fontSize: 14, fontWeight: 600, whiteSpace: "nowrap", minHeight: 44,
            background: tab === t.key ? C.surface : "transparent", color: tab === t.key ? C.brand : C.muted }}>
          {t.icon}{t.label}
        </button>
      ))}
    </div>
  );
}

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
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ position: "relative" }}>
        <Icon name="search" size={24} style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", color: C.faint }} />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={!touch}
          placeholder={platform === "flipkart" ? "Filter by SKU, AWB, order id, order item, return id or product…" : "Filter by SKU, sub-order, AWB, packet ID or product…"} autoComplete="off" spellCheck={false} />
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {FILTERS.map((x) => {
          const on = filter === x.key;
          const n = counts[x.key];
          const hot = x.key === "attention" && n > 0;
          return (
            <button key={x.key} onClick={() => setFilter(x.key)}
              style={{
                padding: "9px 16px", borderRadius: R.full, fontSize: 13, fontWeight: 600, cursor: "pointer", minHeight: 40,
                border: `1px solid ${on ? C.brand : hot ? C.badLine : C.line}`,
                background: on ? C.brand : hot ? C.badSoft : C.surface, color: on ? C.onBrand : hot ? C.bad : C.ink2,
              }}>
              {x.label}{n != null ? ` · ${n}` : ""}
            </button>
          );
        })}
        <span style={{ fontSize: 12, color: C.faint }}>{ignorePeriod ? "all time" : periodLabel}</span>
        {(stats?.expired ?? 0) > 0 && <span style={{ fontSize: 12, color: C.bad, fontWeight: 600 }}>{stats.expired} claim window(s) missed</span>}
      </div>

      {loading && !rows.length ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Card style={{ textAlign: "center", padding: 44, color: C.faint, fontSize: 13 }}>
          {stats?.total ? "No returns match." : platform === "flipkart"
            ? "No Flipkart returns yet — press ↻ Sync from Flipkart (Flipkart Seller Hub must be logged in)."
            : "No returns yet — upload the Meesho returns export to get started."}
        </Card>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 330px), 1fr))", gap: 10 }}>
          {rows.map((r) => {
            const on = activeId === keyOf(r);
            const win = windowText(r);
            return (
              <Card key={keyOf(r)} onClick={() => onPick(r)}
 tone={on ? "brand" : undefined} style={{ display: "flex", gap: 12, alignItems: "center", cursor: "pointer", textAlign: "left", minHeight: 84 }}>
                <Photo url={r.image_url} fallback={r.image_fallback_url} size={58} radius={10} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                    <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {r.sku || "—"}
                    </span>
                    <span style={{ fontWeight: 600, fontSize: 13, color: C.brand }}>×{r.qty}</span>
                    {isFk(r) && <span style={{ marginLeft: "auto", fontSize: 11, fontWeight: 700, color: FK_BLUE, background: C.infoSoft, border: `1px solid ${C.infoLine}`, borderRadius: R.sm, padding: "0 5px", flexShrink: 0 }}>{isTransit(r) ? "On the way" : r.delivered_date ? `Back ${fmtDay(r.delivered_date)}` : "Flipkart"}</span>}
                  </div>
                  {isFk(r) && <div style={{ fontSize: 12, color: C.muted, fontFamily: MONO, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{[r.awb_number, r.order_no].filter(Boolean).join(" · ")}</div>}
                  <div style={{ fontSize: 13, color: C.muted, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {r.return_reason || "No reason on the sheet"}
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 5, flexWrap: "wrap" }}>
                    <Badge tone={CLAIM_TONE[r.claim_status]}>{CLAIM_LABELS[r.claim_status]}</Badge>
                    {win && <span style={{ fontSize: 12, fontWeight: 600, color: URGENCY_COLOR[r.claim_urgency] || C.muted }}>{win}</span>}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {total > PAGE_SIZE && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <span style={{ fontSize: 13, color: C.faint }}>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</span>
          <div style={{ display: "flex", gap: 8 }}>
            <Button icon="back" onClick={() => setPage((p) => p - 1)} disabled={page === 1} >Prev</Button>
            <Button iconRight="next" onClick={() => setPage((p) => p + 1)} disabled={page >= totalPages} >Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyScan() {
  const steps = [
    ["Scan", "Scan the label on the returned parcel — or type its AWB, sub-order or packet ID.",
     "स्कैन करें", "लौटे हुए पार्सल का लेबल स्कैन करें — या उसका AWB, सब-ऑर्डर या पैकेट आईडी टाइप करें।"],
    ["Check", "Compare the photo, SKU and quantity with what's in your hand.",
     "जाँचें", "फ़ोटो, SKU और मात्रा को अपने हाथ में मौजूद सामान से मिलाएँ।"],
    ["Decide", "Mark if a claim is required, then scan the packet ID and fill in the claim.",
     "फ़ैसला करें", "क्लेम ज़रूरी है तो चुनें, फिर पैकेट आईडी स्कैन करें और क्लेम की जानकारी भरें।"],
  ];
  return (
    <Card style={{ padding: "36px 24px", textAlign: "center" }}>
      <Icon name="scan" size={56} style={{ color: C.brand }} />
      <div style={{ fontSize: 20, fontWeight: 600, color: C.ink, marginTop: 8 }}>Scan a returned parcel<Hi size={15} color={C.ink2}>लौटा हुआ पार्सल स्कैन करें</Hi></div>
      <div style={{ fontSize: 13, color: C.muted, marginTop: 4 }}>Its full details open right here.<Hi size={12.5}>उसकी पूरी जानकारी यहीं खुलेगी।</Hi></div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: 12, marginTop: 22, textAlign: "left" }}>
        {steps.map(([t, d, th, dh], i) => (
          <div key={t} style={{ display: "flex", gap: 10, padding: 12, borderRadius: R.lg, background: C.subtle }}>
            <span style={{ width: 26, height: 26, borderRadius: R.full, background: C.brand, color: C.surface, fontWeight: 600, fontSize: 13,
              display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{i + 1}</span>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>{t}<Hi inline size={13} color={C.brand}> · {th}</Hi></div>
              <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.5 }}>{d}</div>
              <Hi size={12.5} color={C.ink2}>{dh}</Hi>
            </div>
          </div>
        ))}
      </div>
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
  const fileRef = useRef(null);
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
        ? { ok: true, text: `${transit ? "In transit sheet uploaded" : "Uploaded"} — ${data.created} new, ${data.updated} updated, ${data.skipped} skipped.`
            + (transit && data.already_delivered ? ` ${data.already_delivered} were already delivered and stay that way.` : "")
            + (transit ? " These returns can now be scanned and checked before they're marked delivered." : "") }
        : { ok: false, text: data.error || "Upload failed." });
      if (data.success) setUploads((n) => n + 1);
    } catch { setUploadMsg({ ok: false, text: "Network error during upload." }); }
    finally { setUploading(false); }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingBottom: active && tab === "scan" ? 90 : 0 }}>
      {camera && (
        <BarcodeScanner title="Scan the return" hint="Scan the label on the returned parcel" busy={looking}
          onDetected={(code) => { setCamera(false); onEnter(code); }} onClose={() => setCamera(false)} />
      )}
      {packetFor && (
        <BarcodeScanner title="Scan the packet ID" hint="The order / AWB on the parcel's own waybill"
          onDetected={(code) => { const id = packetFor; setPacketFor(null); patch(id, { packet_id: code }); }}
          onClose={() => setPacketFor(null)} />
      )}
      <SavedToast at={savedAt} />

      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: C.ink }}>Returns &amp; Claims</h1>
          <p style={{ fontSize: 13, color: C.faint, marginTop: 3 }}>Scan a returned parcel to see everything about it and decide on the claim.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <DeskToolbar />
          {!full && fk && <FlipkartSyncButton onDone={() => setUploads((n) => n + 1)} />}
          {!full && !fk && (
            <Button onClick={() => setShowUpload((s) => !s)} variant="soft">
              <Icon name="upload" size={16} style={{ verticalAlign: "-3px" }} />&nbsp;{showUpload ? "Hide upload" : "Upload returns sheet"}
            </Button>
          )}
        </div>
      </div>

      {showUpload && !fk && (
        <div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            {[["delivered", "✅ Delivered returns", "Returns → Completed/Delivered"], ["in_transit", "🚚 In transit returns", "Returns → In transit"]].map(([k, l, sub]) => {
              const on = sheetKind === k;
              return (
                <button key={k} onClick={() => { setSheetKind(k); setUploadMsg(null); }}
                  style={{ flex: "1 1 220px", textAlign: "left", padding: "10px 14px", borderRadius: R.lg, cursor: "pointer", minHeight: 48,
                    border: `1px solid ${on ? C.brand : C.line}`, background: on ? C.brandSoft : C.surface }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: on ? C.brand : C.ink }}>{l}</div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{sub}</div>
                </button>
              );
            })}
          </div>
          <div onClick={() => fileRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); }}
            style={{ border: `2px dashed ${C.line}`, borderRadius: R.lg, padding: 22, background: C.subtle, textAlign: "center", cursor: "pointer" }}>
            <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" style={{ display: "none" }} onChange={(e) => handleFile(e.target.files[0])} />
            {uploading ? <Spinner size={20} /> : (
              <span style={{ fontSize: 13, color: C.ink2, fontWeight: 500 }}>
                {sheetKind === "in_transit"
                  ? "Tap to choose (or drop) the Meesho “Returns → In transit” export (intransit_….csv) — returns on their way show up here, so a parcel can be scanned and checked before it's marked delivered."
                  : "Tap to choose (or drop) the Meesho “Returns → Completed/Delivered” export — re-uploading is safe, claim work is never overwritten."}
              </span>
            )}
          </div>
          {uploadMsg && <div style={{ marginTop: 10 }}><Banner tone={uploadMsg.ok ? "green" : "red"}>{uploadMsg.text}</Banner></div>}
        </div>
      )}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <PlatformSwitch />
        <SubTabs tab={tab} setTab={setTab} total={total} />
      </div>

      {tab === "list" ? (
        <ReturnsList onPick={pick} activeId={active ? keyOf(active) : null} touch={touch} platform={platform} />
      ) : (
        <>
          {/* The one scan box — scan into it, or type a code */}
          <Card style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <div style={{ position: "relative", flex: "1 1 320px", minWidth: 0 }}>
                <Icon name="search" size={24} style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", color: C.brand }} />
                <Input
                  ref={search}
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); setError(null); scanner.onValue(e.target.value); }}
                  onKeyDown={(e) => { scanner.onKeyDown(e); if (e.key === "Enter") onEnter(); if (e.key === "Escape") setQuery(""); }}
                  placeholder={fk ? "Scan a Flipkart return, or type AWB / order id / return id…" : "Scan a return, or type AWB / sub-order / packet ID…"}
                  autoComplete="off" spellCheck={false} autoCapitalize="characters" enterKeyHint="search"
 mono
 />
                {looking && <Spinner size={18} />}
              </div>
              <Button onClick={() => onEnter()} disabled={looking || !query.trim()}
 variant="primary" size="lg">Find</Button>
              {touch && (
                <Button onClick={() => { setError(null); setCamera(true); }} size="lg">
                  <Icon name="camera" size={20} style={{ verticalAlign: "-5px" }} />&nbsp;Camera
                </Button>
              )}
            </div>
            {error && <Banner>{error} {!active && <>Try <b>All returns</b> to search by SKU or product.</>}</Banner>}
            <RecentStrip recent={recent} activeId={active ? keyOf(active) : null} onOpen={pick} />
          </Card>

          {active ? (
            <>
              {matches.length > 1 && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <span style={{ fontSize: 13, color: C.muted, fontWeight: 600 }}>{matches.length} returns match:</span>
                  {matches.map((m) => (
                    <Button key={keyOf(m)} onClick={() => setActive(m)}
 variant={keyOf(active) === keyOf(m) ? "primary" : "secondary"}>{m.sku} ×{m.qty}</Button>
                  ))}
                </div>
              )}
              <ReturnDetail row={active} saving={saving} onPatch={save} touch={touch}
                onScanPacket={() => setPacketFor(active.id)} justFlagged={justFlagged === active.id}
                onPacketDone={refocus} onClose={() => { clear(); refocus(); }} />
              <div style={{
                position: "sticky", bottom: 0, zIndex: 10, display: "flex", gap: 10, justifyContent: "flex-end",
                padding: "10px 0 calc(10px + env(safe-area-inset-bottom, 0px))", pointerEvents: "none",
              }}>
                <Button onClick={() => { clear(); refocus(); }}
 size="lg"><Two en="Done" hi="हो गया" /></Button>
                <Button onClick={() => { clear(); if (!gun && touch) setCamera(true); else refocus(); window.scrollTo?.({ top: 0, behavior: "smooth" }); }}
 variant="primary" size="lg">
                  <Icon name="scan" size={20} style={{ verticalAlign: "-5px" }} />&nbsp;<Two en="Scan next" hi="अगला स्कैन करें" />
                </Button>
              </div>
            </>
          ) : (
            <EmptyScan />
          )}
        </>
      )}
    </div>
  );
}

// ── Meesho / Flipkart ─────────────────────────────────────────────────────────

/** Whose returns the page shows — Meesho's or Flipkart's. */
function PlatformSwitch() {
  const d = useContext(DeskCtx);
  const opts = [["meesho", "Meesho", "#9F1F63"], ["flipkart", "Flipkart", FK_BLUE]];
  return (
    <div role="tablist" aria-label="Marketplace" style={{ display: "inline-flex", gap: 4, padding: 4, background: C.sunken, borderRadius: R.lg }}>
      {opts.map(([k, label, color]) => {
        const on = d.platform === k;
        return (
          <button key={k} role="tab" aria-selected={on} onClick={() => d.setPlatform(k)}
            style={{ padding: "11px 18px", borderRadius: R.md, border: "none", cursor: "pointer", fontSize: 14, fontWeight: 700,
              minHeight: 44, background: on ? C.surface : "transparent", color: on ? color : C.muted,
              display: "inline-flex", alignItems: "center", gap: 7 }}>
            <span aria-hidden style={{ width: 9, height: 9, borderRadius: R.full, background: on ? color : C.lineStrong }} />{label}
          </button>
        );
      })}
    </div>
  );
}

/** Read Flipkart's returns from Seller Hub now. */
function FlipkartSyncButton({ onDone }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const run = async () => {
    setBusy(true); setNote("");
    try {
      const res = await fetch(`${API}/return-scan/flipkart-sync/`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setNote(d.error || "Couldn't sync.");
      else setNote(Object.entries(d.results || {}).map(([b, r]) => `${b}: ${r.error || `${r.returns} returns (${r.new} new)`}`).join(" · "));
      onDone?.();
    } catch { setNote("Network error — try again."); } finally { setBusy(false); }
  };
  return (
    <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      {note && <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2, maxWidth: 360 }}>{note}</span>}
      <Button icon="refresh" onClick={run} disabled={busy} >
        {busy ? "Reading Flipkart…" : "Sync from Flipkart"}
      </Button>
    </span>
  );
}

// ── Desk settings: full screen, Hindi, scanner gun ───────────────────────────

const DeskCtx = createContext(null);
const GUN_KEY = "returns.scannerGun";

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

/** Full screen, Hindi and scanner-gun switches, shown in the page header. */
function DeskToolbar({ compact }) {
  const d = useContext(DeskCtx);
  const pill = (on) => ({
    display: "inline-flex", alignItems: "center", gap: 6, padding: compact ? "8px 11px" : "9px 14px", borderRadius: R.full,
    fontSize: 13, fontWeight: 600, cursor: "pointer", minHeight: 42, whiteSpace: "nowrap",
    border: `1px solid ${on ? C.brand : C.line}`, background: on ? C.brandSoft : C.surface, color: on ? C.brand : C.ink2,
  });
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <button onClick={() => d.setHindi(!d.hindi)} style={pill(d.hindi)} aria-pressed={d.hindi} title="Show Hindi with English">
        अ हिंदी {d.hindi ? "" : ""}
      </button>
      <button onClick={() => d.setGun(!d.gun)} style={pill(d.gun)} aria-pressed={d.gun}
        title="Keep the cursor in the scan box so a scanner gun works without tapping">
        <Icon name="scan" size={20} />{compact ? "Gun" : "Scanner gun"} {d.gun ? "" : ""}
      </button>
      {/* In full screen the Exit button is pinned to the top corner instead. */}
      {!d.full && (
        <button onClick={d.enterFull} style={{ ...pill(false), color: C.ink2 }}>
          <FullscreenIcon style={{ fontSize: 20 }} />Full screen<Hi inline size={12}> · फ़ुल स्क्रीन</Hi>
        </button>
      )}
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

  const fullStyle = full ? {
    position: "fixed", inset: 0, zIndex: 1200, background: C.canvas, overflowY: "auto", WebkitOverflowScrolling: "touch",
    // Room at the top for the pinned Exit button, so it never covers the toolbar.
    padding: "calc(62px + env(safe-area-inset-top, 0px)) 20px calc(16px + env(safe-area-inset-bottom, 0px))",
  } : {};

  return (
    <DeskCtx.Provider value={{ hindi, setHindi, gun, setGun, full, enterFull, exitFull, platform, setPlatform }}>
      <HindiCtx.Provider value={hindi}>
        <div ref={shell} style={fullStyle}>
          {full && (
            // Always in reach, however far down the page has scrolled.
            <button onClick={exitFull} aria-label="Exit full screen" title="Exit full screen (Esc)"
              style={{ position: "fixed", top: "calc(12px + env(safe-area-inset-top, 0px))", right: 14, zIndex: 1250,
                display: "inline-flex", alignItems: "center", gap: 6, padding: "9px 14px", borderRadius: R.full, border: "none",
                background: C.ink, color: C.surface, fontSize: 13, fontWeight: 600, cursor: "pointer",
                boxShadow: SHADOW.pop, opacity: 0.92 }}>
              <FullscreenExitIcon style={{ fontSize: 20 }} />Exit<Hi inline size={12}> · बाहर निकलें</Hi>
            </button>
          )}
          <div style={full ? { maxWidth: 1400, margin: "0 auto" } : undefined}>
            {isMobile ? <MobileReturns desk={desk} /> : <DesktopReturns desk={desk} />}
          </div>
        </div>
      </HindiCtx.Provider>
    </DeskCtx.Provider>
  );
}
