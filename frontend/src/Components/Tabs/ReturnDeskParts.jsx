import React, { useState, useEffect } from "react";
import { API, C, S, btn } from "../../App";
import { fmtDay } from "./OrderScanTab";

/*
 * Pieces of Return Scan both tabs use — Meesho's desk (ReturnDeskTab.jsx) and Flipkart's
 * (FlipkartReturnDesk.jsx): the Meesho / Flipkart switch, the day picker, the damaged-packet dialog,
 * and Flipkart's returns sync line.
 */

export const todayISO = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
export const dayName = (iso, today) => (iso === today ? `Today · ${fmtDay(iso)}` : fmtDay(iso));

/** Wide enough for the list and the scan box side by side; narrower (tablet) stacks them. */
export function useWide(min = 1280) {
  const q = `(min-width: ${min}px)`;
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const f = () => setOn(m.matches);
    f();
    m.addEventListener?.("change", f);
    return () => m.removeEventListener?.("change", f);
  }, [q]);
  return on;
}

export const PLATFORM_TABS = [
  { key: "meesho", label: "Meesho returns", short: "Meesho", color: "#9F1F63", bg: "#FDF2F8", border: "#F9A8D4" },
  { key: "flipkart", label: "Flipkart returns", short: "Flipkart", color: "#1D4ED8", bg: "#EFF6FF", border: "#93C5FD" },
];

/** Meesho's returns or Flipkart's — each its own desk. */
export function PlatformTabs({ platform, onPick, compact }) {
  return (
    <div role="tablist" aria-label="Marketplace" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, padding: 4,
      background: C.gray100, borderRadius: 14 }}>
      {PLATFORM_TABS.map((t) => {
        const on = platform === t.key;
        return (
          <button key={t.key} role="tab" aria-selected={on} onClick={() => onPick(t.key)} className="os-btn"
            style={{ minHeight: compact ? 40 : 46, borderRadius: 11, cursor: "pointer", fontFamily: "inherit",
              fontSize: compact ? 14 : 15, fontWeight: 900, border: on ? `2px solid ${t.border}` : "2px solid transparent",
              background: on ? C.white : "transparent", color: on ? t.color : C.gray500,
              boxShadow: on ? "0 2px 8px rgba(0,0,0,.08)" : "none", display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: 99, background: on ? t.color : C.gray300 }} />
            {compact ? t.short : t.label}
          </button>
        );
      })}
    </div>
  );
}

const NOTES = ["Tape cut / resealed", "Packet torn", "Opened / tampered", "Wet", "Item missing", "Wrong item inside", "Crushed"];

/** Mark a packet damaged / tampered — quick reasons, or a note of one's own. */
export function DamageDialog({ desk }) {
  const f = desk.damageFor;
  const [picked, setPicked] = useState([]);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { setPicked([]); setText(""); setSaving(false); }, [f]);
  if (!f) return null;
  const note = [...picked, text.trim()].filter(Boolean).join(", ");
  const save = async () => { setSaving(true); await desk.saveDamage(note); };
  const toggle = (n) => setPicked((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n]));
  return (
    <div role="dialog" aria-modal="true" aria-label="Packet damaged or tampered" onClick={saving ? undefined : desk.closeDamage}
      style={{ position: "fixed", inset: 0, zIndex: 5000, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ background: C.white, width: "100%", maxWidth: 520, borderRadius: "18px 18px 0 0", padding: "18px 16px calc(16px + env(safe-area-inset-bottom))",
          display: "flex", flexDirection: "column", gap: 12, borderTop: "6px solid #F59E0B", maxHeight: "90dvh", overflowY: "auto", boxSizing: "border-box" }}>
        <div style={{ fontSize: 18, fontWeight: 900, color: "#92400E" }}>⚠ Packet damaged / tampered</div>
        {f.label && <div style={{ fontFamily: "monospace", fontSize: 13.5, fontWeight: 700, color: C.gray700, wordBreak: "break-all" }}>{f.label}</div>}
        <div style={{ fontSize: 13, color: C.gray600 }}>
          {f.scanId ? "" : "It is received now and marked damaged. "}It shows on the <b>Damaged</b> tab, to raise with the delivery boy in the evening.
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {NOTES.map((n) => {
            const on = picked.includes(n);
            return (
              <button key={n} onClick={() => toggle(n)} aria-pressed={on} className="os-btn"
                style={{ minHeight: 40, padding: "8px 12px", borderRadius: 999, fontFamily: "inherit", fontSize: 13.5, fontWeight: 700, cursor: "pointer",
                  border: `1.5px solid ${on ? "#D97706" : C.gray200}`, background: on ? "#FEF3C7" : C.white, color: on ? "#92400E" : C.gray700 }}>
                {on ? "✓ " : ""}{n}
              </button>
            );
          })}
        </div>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Anything else (optional)" aria-label="Note"
          onKeyDown={(e) => { if (e.key === "Enter") save(); }} className="os-in" style={{ ...S.inp, minHeight: 46, fontSize: 15 }} />
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={desk.closeDamage} disabled={saving} className="os-btn" style={{ ...btn("ghost", "md"), flex: 1, minHeight: 50 }}>Cancel</button>
          <button onClick={save} disabled={saving} className="os-btn"
            style={{ ...btn("primary", "md"), flex: 2, minHeight: 50, background: "#D97706", borderColor: "#D97706", fontSize: 15.5 }}>
            {saving ? "Saving…" : "⚠ Mark damaged"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** How each business's Flipkart returns sync stands, and a button to read them now. */
export function FlipkartSync({ desk }) {
  const accounts = desk.queue?.flipkart_accounts || [];
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  if (!accounts.length) return null;
  const ago = (iso) => {
    if (!iso) return "never";
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
  };
  const run = async () => {
    setBusy(true); setNote("");
    try {
      const res = await fetch(`${API}/return-scan/flipkart-sync/`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setNote(d.error || "Couldn't sync.");
      else setNote(Object.entries(d.results || {}).map(([b, r]) => `${b}: ${r.error || `${r.returns} returns (${r.new} new)`}`).join(" · "));
      desk.reload();
    } catch { setNote("Network error — try again."); } finally { setBusy(false); }
  };
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5, color: C.gray600 }}>
      <span style={{ fontWeight: 800, color: "#1D4ED8" }}>Flipkart returns</span>
      {accounts.map((a) => (
        <span key={a.business_id} title={a.message || ""} style={{ color: /couldn't|logged out/i.test(a.message || "") ? C.red : C.gray600 }}>
          {accounts.length > 1 ? `${a.business}: ` : ""}read {ago(a.synced_at)}{/couldn't|logged out/i.test(a.message || "") ? ` — ${a.message}` : ""}
        </span>
      ))}
      <button onClick={run} disabled={busy} className="os-btn" style={{ ...btn("ghost", "sm"), minHeight: 30 }}>
        {busy ? "Reading Flipkart…" : "↻ Sync now"}
      </button>
      {note && <span style={{ fontWeight: 700, color: C.gray700 }}>{note}</span>}
    </div>
  );
}

export function DaySelect({ desk, style }) {
  const dates = [...new Set([desk.date, ...(desk.queue?.dates || [])])].filter(Boolean).sort().reverse();
  return (
    <select value={desk.date} onChange={(e) => desk.setDate(e.target.value)} aria-label="Day" className="os-in" style={style}>
      {dates.map((d) => <option key={d} value={d}>{dayName(d, desk.today)}</option>)}
    </select>
  );
}

/** Under the latest scan: flag the packet just scanned as damaged / tampered. */
export function DamageLatest({ desk, dark }) {
  const l = desk.latest;
  if (!l?.scanId || desk.busy) return null;
  const base = { width: "100%", minHeight: 50, borderRadius: 12, fontFamily: "inherit", fontSize: 15.5, fontWeight: 800, cursor: "pointer" };
  return l.damaged ? (
    <button onClick={() => desk.markDamaged(l.scanId, false)} className="os-btn"
      style={{ ...base, background: dark ? "rgba(245,158,11,.18)" : "#FFFBEB", color: dark ? "#FCD34D" : "#92400E", border: "2px solid #F59E0B" }}>
      ⚠ Marked damaged — tap to undo</button>
  ) : (
    <button onClick={() => desk.markDamaged(l.scanId, true, l.label)} className="os-btn"
      style={{ ...base, background: "#F59E0B", color: "#1F1300", border: "2px solid #D97706" }}>⚠ Packet damaged / tampered</button>
  );
}

/** Damaged packets not yet raised with the delivery boy — the evening's list. */
export function DamagedBanner({ n, onOpen, compact }) {
  if (!n) return null;
  return (
    <button onClick={onOpen} className="os-btn" style={{ textAlign: "left", cursor: "pointer", fontFamily: "inherit", background: "#FFFBEB",
      border: "1.5px solid #FCD34D", borderRadius: 12, padding: compact ? "8px 12px" : "10px 14px", color: "#92400E", display: "flex", gap: 10, alignItems: "center" }}>
      <span style={{ fontSize: 18 }}>🚩</span>
      <span style={{ flex: 1, fontSize: 13, fontWeight: 800 }}>{n} damaged packet{n === 1 ? "" : "s"} to mark tampered with the delivery boy</span>
      <span style={{ fontSize: 12.5, fontWeight: 800 }}>View →</span>
    </button>
  );
}
