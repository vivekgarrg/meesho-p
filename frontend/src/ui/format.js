/* Numbers and dates, written one way everywhere (Indian grouping, ₹ in front). */

const DASH = "—";
const none = (v) => v === null || v === undefined || v === "" || Number.isNaN(Number(v));

/** ₹1,234.50 — exact money. */
export const fmt = (v) => (none(v) ? DASH
  : `${Number(v) < 0 ? "−" : ""}₹${Math.abs(Number(v)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** ₹1,235 — money where paise don't matter. */
export const inr = (v, digits = 0) => (none(v) ? DASH
  : `${Number(v) < 0 ? "−" : ""}₹${Math.abs(Number(v)).toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`);

/** ₹1.4L / ₹62.7K — the big numbers, where the exact rupee doesn't matter. */
export const inrShort = (v) => {
  if (none(v)) return DASH;
  const n = Math.abs(v);
  const s = n >= 1e7 ? `${(n / 1e7).toFixed(2)}Cr` : n >= 1e5 ? `${(n / 1e5).toFixed(2)}L` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : n.toFixed(0);
  return `${v < 0 ? "−" : ""}₹${s}`;
};

export const num = (v) => (none(v) ? DASH : Number(v).toLocaleString("en-IN"));

export const ago = (iso) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
};
export const at = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { weekday: "short", hour: "numeric", minute: "2-digit" }) : DASH);
export const dayLabel = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) : DASH);

const KEEP = /\b(rto|cod|sla|gst|tds|tcs|sku|awb|neft|otp)(s?)\b/gi;
/** READY_TO_SHIP → Ready to ship, rto_complete → RTO complete, "On hold" stays. */
export const words = (s) => {
  const t = String(s ?? "").replace(/_/g, " ").trim();
  if (!t || (t !== t.toUpperCase() && t !== t.toLowerCase())) return t;
  if (t.length <= 3 && t === t.toUpperCase()) return t;
  return (t[0].toUpperCase() + t.slice(1).toLowerCase()).replace(KEEP, (_, w, s) => w.toUpperCase() + s);
};

/** What a chart axis says for a raw value: 2026-11-04 → 4 Nov, 2026-11 → Nov 26, READY_TO_SHIP → Ready to ship. */
export const axisLabel = (v) => {
  const t = String(v ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return new Date(`${t}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  if (/^\d{4}-\d{2}$/.test(t)) return new Date(`${t}-01T00:00:00`).toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
  return /^[A-Z][A-Z_ ]+$/.test(t) ? words(t) : t;
};
