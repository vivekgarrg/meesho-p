import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { TabbedPage } from "../shared/SubTabs";
import { useAccess } from "../../contexts/AccessContext";
import { PLATFORMS } from "../PlatformToggle";
// Loaded only when its tab opens.
const FlipkartLiveOrders = React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m.FlipkartLiveOrders })));
import { API, C, S, Tag } from "../../App";
import { CircularProgress } from "@mui/material";
import { ago, at, dayLabel, num } from "./MeeshoUI";
import { ParentLinkButton } from "./ParentLink";

/*
 * Orders Panel — every Meesho order across the businesses on this desk, as the
 * worker last pulled them, in tabs like the Meesho supplier panel:
 *
 *   Pending        not accepted yet (auto-accept takes them) + accepted, label not generated
 *   Ready to ship  label downloaded, waiting for pickup
 *   Shipped        last 7 days
 *   Cancelled      last 7 days
 *
 * Each tab lists orders one by one, or grouped by parent SKU (SKU Pricing) —
 * a SKU with no parent stands on its own, with a button to link it.
 *
 * Everything is planned by Meesho's own dispatch-by date: "Today's dispatch"
 * is every order due today plus every overdue one still with us, and how far
 * along it is; the dispatch plan lists each day behind and ahead. Meesho's own
 * SLA flags aren't shown — it marks nearly every open order "breaching soon".
 *
 * Layout follows the page's own width, not the screen's — the sidebar takes a
 * different share on a phone, an iPad and a MacBook: "phone" (cards), "medium"
 * (a compact table) and "wide" (the full table).
 */

const ORDER = ["to_accept", "on_hold", "to_download", "downloaded", "shipped", "cancelled"];

const shortDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "");
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

function dayName(iso, today) {
  if (iso === today) return "Today";
  if (iso === addDays(today, 1)) return "Tomorrow";
  if (iso === addDays(today, -1)) return "Yesterday";
  return dayLabel(iso);
}

/** The width this page actually has (sidebar or not) → "phone" | "medium" | "wide". */
function useLayout() {
  const ref = useRef(null);
  const [w, setW] = useState(1200);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const set = () => setW(el.getBoundingClientRect().width || 1200);
    set();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", set);
      return () => window.removeEventListener("resize", set);
    }
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w < 640 ? "phone" : w < 1000 ? "medium" : "wide", w];
}

/** What an order is waiting on, in words — "Auto-accept 4:15 pm" for one not accepted yet. */
function State({ r, automation }) {
  if (r.status === "to_accept" && automation?.enabled && automation.accept_every_minutes) {
    return <span className="op-chip"><i style={{ background: STATUS_DOT.to_accept }} />Auto-accept {automation.next_accept_at ? timeOf(automation.next_accept_at) : "soon"}</span>;
  }
  return <StatusChip s={r.status} />;
}

const Img = ({ src, size = 44 }) => (src
  ? <img src={src} alt="" loading="lazy" style={{ width: size, height: size, borderRadius: 10, objectFit: "cover", flexShrink: 0, border: `1px solid ${C.gray100}`, background: C.gray50 }} />
  : <span aria-hidden style={{ width: size, height: size, borderRadius: 10, background: C.gray100, flexShrink: 0 }} />);

const ellipsis = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

function Switch({ on, onChange, label }) {
  return (
    <button role="switch" aria-checked={on} onClick={() => onChange(!on)}
      style={{ display: "inline-flex", alignItems: "center", gap: 8, background: "none", border: "none", cursor: "pointer", fontFamily: "inherit",
        fontSize: 13, fontWeight: 800, color: on ? C.orange : C.gray600, padding: "6px 0", minHeight: 36, whiteSpace: "nowrap" }}>
      <span aria-hidden style={{ width: 36, height: 20, borderRadius: 999, background: on ? C.orange : C.gray300, position: "relative", transition: "background .15s", flexShrink: 0 }}>
        <span style={{ position: "absolute", top: 2, left: on ? 18 : 2, width: 16, height: 16, borderRadius: 999, background: C.white, transition: "left .15s",
          boxShadow: "0 1px 2px rgba(0,0,0,.25)" }} />
      </span>
      {label}
    </button>
  );
}

/** The orders one by one — a card each on a phone, a table otherwise (compact when space is tight). */
function OrderList({ rows, layout, automation }) {
  if (layout === "phone") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map((r) => (
          <div key={`${r.business_id}-${r.sub_order_num}`} style={{ display: "flex", gap: 10, padding: 10, border: `1px solid ${VIZ.line}`, borderRadius: 10, background: VIZ.surface, minWidth: 0,
            borderLeft: `3px solid ${r.due === "overdue" ? VIZ.critical : STATUS_DOT[r.status]}` }}>
            <Img src={r.image} size={60} />
            <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                <span style={{ fontWeight: 800, fontSize: 13.5, color: C.gray900, wordBreak: "break-all", minWidth: 0 }}>{r.sku}</span>
                <span style={{ fontWeight: 900, fontSize: 13, color: r.quantity > 1 ? C.white : C.gray700, background: r.quantity > 1 ? C.red : C.gray100,
                  borderRadius: 6, padding: "1px 7px", flexShrink: 0 }}>×{r.quantity}</span>
              </div>
              {r.product_name && <div style={{ fontSize: 12, color: C.gray500, ...ellipsis }}>{r.product_name}</div>}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <State r={r} automation={automation} />{r.due && <DueBadge r={r} />}
              </div>
              <div style={{ fontSize: 12, color: C.gray600 }}>
                {r.due ? null : r.dispatch_by ? <>Dispatch date <b>{shortDay(r.dispatch_by)}</b> · </> : null}
                Ordered {r.created_at ? `${shortDay(r.created_at.slice(0, 10))}, ${timeOf(r.created_at)}` : "—"}
              </div>
              <div style={{ fontSize: 11.5, color: C.gray400, wordBreak: "break-all" }}>
                {[r.business_name, r.courier, r.awb ? `AWB ${r.awb}` : "", r.sub_order_num].filter(Boolean).join(" · ")}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }
  const wide = layout === "wide";
  const th = { ...S.th, padding: "10px 12px", position: "sticky", top: 0, zIndex: 1 };
  const td = { ...S.td, padding: "10px 12px", verticalAlign: "top" };
  const cols = wide ? ["Product", "Status", "Business", "Ordered", "Dispatch by", "Courier / AWB"] : ["Product", "Status", "Dispatch by"];
  return (
    <div style={{ overflowX: "auto", border: `1px solid ${C.gray200}`, borderRadius: 12 }}>
      <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: wide ? "auto" : "fixed" }}>
        {!wide && <colgroup><col style={{ width: "48%" }} /><col style={{ width: "27%" }} /><col style={{ width: "25%" }} /></colgroup>}
        <thead><tr>{cols.map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.business_id}-${r.sub_order_num}`}>
              <td style={td}>
                <div style={{ display: "flex", gap: 10, minWidth: 0 }}>
                  <Img src={r.image} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, color: C.gray900, fontWeight: 800, wordBreak: "break-all" }}>
                      {r.sku}{r.quantity > 1 && <span style={{ marginLeft: 6, color: C.white, background: C.red, borderRadius: 6, padding: "0 6px", fontSize: 12 }}>×{r.quantity}</span>}
                      {r.express ? <span title="Express"> ⚡</span> : null}
                    </div>
                    <div style={{ fontSize: 12, color: C.gray500, marginTop: 2, ...ellipsis, maxWidth: wide ? 320 : "100%" }} title={r.product_name}>{r.product_name || "—"}</div>
                    {r.parent && r.parent.toLowerCase() !== String(r.sku).toLowerCase() && <div style={{ fontSize: 11.5, color: C.gray400, marginTop: 2, ...ellipsis }}>Parent · {r.parent}</div>}
                  </div>
                </div>
              </td>
              <td style={{ ...td, fontSize: 12.5 }}>
                <State r={r} automation={automation} />
                <div style={{ color: C.gray600, marginTop: 4, wordBreak: "break-all", fontSize: 12 }}>{r.sub_order_num}</div>
                {!wide && <div style={{ color: C.gray400, fontSize: 11.5, marginTop: 2, ...ellipsis }}>{r.business_name}{r.courier ? ` · ${r.courier}` : ""}</div>}
              </td>
              {wide && <td style={{ ...td, whiteSpace: "nowrap" }}>{r.business_name}</td>}
              {wide && <td style={{ ...td, whiteSpace: "nowrap" }}>{r.created_at ? shortDay(r.created_at.slice(0, 10)) : "—"}
                <div style={{ fontSize: 11.5, color: C.gray400 }}>{timeOf(r.created_at)}</div></td>}
              <td style={td}>
                {r.due ? <DueBadge r={r} />
                  : <div style={{ fontWeight: 700, color: C.gray700, whiteSpace: "nowrap" }}>{r.dispatch_by ? shortDay(r.dispatch_by) : "—"}</div>}
                {r.dispatch_by && r.due && r.due !== "later" && <div style={{ fontSize: 11.5, color: C.gray500, whiteSpace: "nowrap", marginTop: 3 }}>{dayLabel(r.dispatch_by)}</div>}
              </td>
              {wide && <td style={{ ...td, whiteSpace: "nowrap" }}>{r.courier || "—"}<div style={{ fontSize: 11.5, color: C.gray400 }}>{r.awb || ""}</div></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Orders grouped by parent SKU: one row per parent (a SKU with no parent on its own), its orders underneath. */
function ParentGroups({ rows, today, layout, canLink, businesses, onLinked, automation }) {
  const [open, setOpen] = useState({});
  const phone = layout === "phone";
  const groups = useMemo(() => {
    const acc = {};
    for (const r of rows) {
      const name = r.parent || r.sku || "—";
      const k = `${r.parent ? "p" : "s"}|${name.toLowerCase()}`;
      const g = acc[k] || (acc[k] = { key: k, parent: r.parent, name, orders: [], qty: 0, skus: {}, biz: {}, states: {}, image: r.image, product: r.product_name });
      g.orders.push(r); g.qty += r.quantity;
      g.skus[r.sku] = (g.skus[r.sku] || 0) + r.quantity;
      g.biz[r.business_id] = (g.biz[r.business_id] || 0) + 1;
      g.states[r.status] = (g.states[r.status] || 0) + 1;
      g.image = g.image || r.image;
    }
    return Object.values(acc).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
  }, [rows]);
  const nameOf = (id) => businesses.find((b) => String(b.id) === String(id))?.name || "";
  const loose = groups.filter((g) => !g.parent).length;
  const toggle = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 12.5, color: C.gray500 }}>
        <span>
          <b style={{ color: C.gray800 }}>{num(groups.length - loose)}</b> parent{groups.length - loose === 1 ? "" : "s"}
          {loose ? <> · <b style={{ color: C.amber }}>{num(loose)}</b> SKU{loose === 1 ? "" : "s"} with no parent</> : null}
          {" · "}{num(rows.length)} orders · {num(rows.reduce((n, r) => n + r.quantity, 0))} pieces
        </span>
        {groups.length > 1 && (
          <button onClick={() => setOpen(Object.keys(open).length ? {} : Object.fromEntries(groups.map((g) => [g.key, true])))}
            style={{ background: "none", border: "none", color: VIZ.ink, textDecoration: "underline", fontWeight: 800, cursor: "pointer", fontFamily: "inherit", fontSize: 12.5, padding: 0 }}>
            {Object.keys(open).length ? "Collapse all" : "Expand all"}</button>
        )}
      </div>
      {groups.map((g) => {
        const isOpen = !!open[g.key];
        const skuList = Object.entries(g.skus).sort((a, b) => b[1] - a[1]);
        const linkable = !g.parent ? Object.keys(g.biz).filter((id) => canLink.has(Number(id))) : [];
        const states = ORDER.filter((s) => g.states[s]);
        return (
          <div key={g.key} style={{ border: `1px solid ${isOpen ? VIZ.ink3 : VIZ.line}`, borderRadius: 10, background: C.white, minWidth: 0 }}>
            <div role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => toggle(g.key)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(g.key); } }}
              style={{ display: "grid", gridTemplateColumns: phone ? "auto 1fr auto" : "auto auto 1fr auto", gap: phone ? 10 : 12, alignItems: "center",
                padding: phone ? "10px" : "10px 14px", cursor: "pointer", borderRadius: 10, background: isOpen ? VIZ.canvas : VIZ.surface }}>
              {!phone && <span aria-hidden style={{ color: isOpen ? C.orange : C.gray500, fontSize: 14, width: 12, textAlign: "center" }}>{isOpen ? "▾" : "▸"}</span>}
              <Img src={g.image} size={phone ? 48 : 52} />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 900, fontSize: phone ? 13.5 : 14.5, color: C.gray900, wordBreak: "break-word" }}>{g.name}</span>
                  {!g.parent && <Tag variant="amber">No parent</Tag>}
                </div>
                <div style={{ fontSize: 12, color: C.gray500, marginTop: 2, ...(phone ? { wordBreak: "break-word" } : ellipsis) }}>
                  {g.parent ? skuList.map(([k, n]) => `${k} ×${n}`).join(" · ") : g.product}
                </div>
                {states.length > 1 && (
                  <div style={{ display: "flex", gap: "2px 10px", flexWrap: "wrap", marginTop: 4 }}>
                    {states.map((s) => <span key={s} className="op-chip" style={{ fontWeight: 600, fontSize: 12 }}><i style={{ background: STATUS_DOT[s] }} />{g.states[s]} {(STATUS_TEXT[s] || s).toLowerCase()}</span>)}
                  </div>
                )}
                {Object.keys(g.biz).length > 1 && (
                  <div style={{ fontSize: 11.5, color: C.gray400, marginTop: 2 }}>{Object.entries(g.biz).map(([id, n]) => `${nameOf(id)} ${n}`).join(" · ")}</div>
                )}
                {linkable.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }} onClick={(e) => e.stopPropagation()}>
                    {linkable.map((id) => (
                      <span key={id} style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12, color: C.gray500 }}>
                        <ParentLinkButton compact businessId={Number(id)} businessName={nameOf(id)} sku={g.name} onLinked={onLinked} />
                        {linkable.length > 1 ? nameOf(id) : ""}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {phone ? (
                <div style={{ textAlign: "right", flexShrink: 0, whiteSpace: "nowrap" }}>
                  <div style={{ fontSize: 20, fontWeight: 900, color: C.gray900, fontVariantNumeric: "tabular-nums", lineHeight: 1 }}>×{num(g.qty)}</div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: C.gray500, marginTop: 3 }}>{num(g.orders.length)} order{g.orders.length === 1 ? "" : "s"}</div>
                </div>
              ) : (
                <div style={{ display: "flex", gap: 18, textAlign: "right", flexShrink: 0 }}>
                  <div><div style={{ fontSize: 22, fontWeight: 900, color: C.gray900, fontVariantNumeric: "tabular-nums", lineHeight: 1 }}>{num(g.qty)}</div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: C.gray500 }}>pieces</div></div>
                  <div><div style={{ fontSize: 22, fontWeight: 900, color: C.gray900, fontVariantNumeric: "tabular-nums", lineHeight: 1 }}>{num(g.orders.length)}</div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: C.gray500 }}>orders</div></div>
                </div>
              )}
            </div>
            {isOpen && (
              <div style={{ borderTop: `1px solid ${C.gray100}`, padding: phone ? 8 : 10 }}>
                <OrderList rows={g.orders} today={today} layout={layout} automation={automation} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── The look ───────────────────────────────────────────────────────────────────
//
// Colour follows the order's state, the same on every chart, tile and row:
// not accepted (blue), label to generate (orange), ready to ship (aqua) — the
// open work — and shipped in a quiet grey, so what's left stands out. These
// three hues are the validated categorical palette's first three slots (CVD-
// and normal-vision-checked in stack order); aqua sits under 3:1 on white, so
// every chart also has a table view and values printed beside it. Overdue is
// a status (critical red) and always carries an icon and words.
const VIZ = {
  to_accept: "#2a78d6",
  to_download: "#eb6834",
  downloaded: "#1baf7a",
  shipped: "#c4c3bd",
  critical: "#d03b3b",
  ink: "#0b0b0b",
  ink2: "#52514e",
  ink3: "#8a8984",
  line: "#e6e5e1",
  surface: "#ffffff",
  canvas: "#f6f6f4",
  neutralBar: "#6b6a65",
};
// Bottom of a stack to the top: what's done sits on the baseline, what still needs doing on top.
const STACK = [
  { k: "shipped", label: "Shipped" },
  { k: "downloaded", label: "Ready to ship" },
  { k: "to_download", label: "Label to generate" },
  { k: "to_accept", label: "Not accepted" },
];
const STATUS_TEXT = { to_accept: "Not accepted", on_hold: "On hold", to_download: "Label to generate", downloaded: "Ready to ship",
  shipped: "Shipped", cancelled: "Cancelled" };
const STATUS_DOT = { to_accept: VIZ.to_accept, on_hold: VIZ.to_accept, to_download: VIZ.to_download, downloaded: VIZ.downloaded,
  shipped: VIZ.shipped, cancelled: VIZ.ink3 };
const OPEN_ST = ["to_accept", "on_hold", "to_download", "downloaded"];
// Pending: still needs something from us before it can ship — not accepted yet, or accepted with no label.
const PENDING_ST = ["to_accept", "on_hold", "to_download"];
const VIEWS = [
  { k: "pending", label: "Pending", st: PENDING_ST },
  { k: "open", label: "All open", st: OPEN_ST },
  { k: "accept", label: "Not accepted", st: ["to_accept", "on_hold"] },
  { k: "label", label: "Label to generate", st: ["to_download"] },
  { k: "ready", label: "Ready to ship", st: ["downloaded"] },
  { k: "shipped", label: "Shipped", st: ["shipped"] },
  { k: "cancelled", label: "Cancelled", st: ["cancelled"] },
];
const DUES = [
  { k: "any", label: "Any date" },
  { k: "overdue", label: "Overdue" },
  { k: "today", label: "Today" },
  { k: "tomorrow", label: "Tomorrow" },
  { k: "later", label: "Later" },
];
const TABLE_PAGE = 50;

const OP_CSS = `
.op-root { --op-ink:${VIZ.ink}; --op-ink2:${VIZ.ink2}; --op-ink3:${VIZ.ink3}; --op-line:${VIZ.line}; --op-surface:${VIZ.surface}; --op-canvas:${VIZ.canvas};
  color: var(--op-ink); font-variant-numeric: tabular-nums; }
.op-card { background: var(--op-surface); border: 1px solid var(--op-line); border-radius: 10px; min-width: 0; }
.op-eyebrow { font-size: 11px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: var(--op-ink3); }
.op-h2 { font-size: 15px; font-weight: 800; color: var(--op-ink); margin: 0; letter-spacing: -.01em; }
.op-sub { font-size: 12.5px; color: var(--op-ink2); margin: 2px 0 0; }
.op-btn { font-family: inherit; cursor: pointer; border: 1px solid var(--op-line); background: var(--op-surface); color: var(--op-ink);
  border-radius: 8px; font-size: 12.5px; font-weight: 700; padding: 7px 12px; min-height: 34px; transition: background .12s, border-color .12s; }
.op-btn:hover { background: var(--op-canvas); }
.op-btn:focus-visible, .op-pill:focus-visible, .op-tile:focus-visible, .op-th:focus-visible, .op-row:focus-visible { outline: 2px solid #2a78d6; outline-offset: 2px; }
.op-seg { display: inline-flex; padding: 3px; gap: 2px; background: var(--op-canvas); border: 1px solid var(--op-line); border-radius: 9px; max-width: 100%; overflow-x: auto; }
.op-pill { font-family: inherit; cursor: pointer; border: none; background: transparent; color: var(--op-ink2); border-radius: 6px;
  font-size: 12.5px; font-weight: 700; padding: 6px 11px; white-space: nowrap; min-height: 30px; display: inline-flex; gap: 6px; align-items: center; }
.op-pill[aria-pressed="true"], .op-pill[aria-selected="true"] { background: var(--op-surface); color: var(--op-ink); box-shadow: 0 1px 2px rgba(11,11,11,.12); }
.op-pill .op-n { font-size: 11.5px; color: var(--op-ink3); font-weight: 800; }
.op-tile { text-align: left; font-family: inherit; cursor: pointer; background: var(--op-surface); border: 1px solid var(--op-line); border-radius: 10px;
  padding: 14px 16px; display: flex; flex-direction: column; gap: 6px; min-width: 0; position: relative; transition: border-color .12s, box-shadow .12s; }
.op-tile:hover { border-color: #c9c8c3; }
.op-tile[aria-pressed="true"] { border-color: var(--op-ink); box-shadow: inset 0 0 0 1px var(--op-ink); }
.op-big { font-size: 30px; font-weight: 900; line-height: 1; letter-spacing: -.02em; }
.op-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
.op-th { position: sticky; top: 0; z-index: 1; background: var(--op-canvas); text-align: left; font-size: 11px; font-weight: 800; letter-spacing: .05em;
  text-transform: uppercase; color: var(--op-ink3); padding: 9px 12px; border-bottom: 1px solid var(--op-line); white-space: nowrap; user-select: none; }
.op-th.op-sort { cursor: pointer; } .op-th.op-sort:hover { color: var(--op-ink); }
.op-td { padding: 10px 12px; border-bottom: 1px solid var(--op-line); vertical-align: middle; }
.op-row:hover .op-td { background: #fafaf8; }
.op-num { text-align: right; }
.op-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 700; color: var(--op-ink); white-space: nowrap; }
.op-chip i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; flex-shrink: 0; }
.op-due { display: inline-flex; gap: 5px; align-items: center; font-size: 12px; font-weight: 800; border-radius: 6px; padding: 2px 8px; white-space: nowrap; }
.op-tip { position: absolute; pointer-events: none; z-index: 5; background: var(--op-ink); color: #fff; border-radius: 8px; padding: 9px 11px;
  font-size: 12px; line-height: 1.5; min-width: 170px; box-shadow: 0 6px 20px rgba(11,11,11,.22); }
.op-tip b { font-size: 13px; }
.op-tip .op-key { display: inline-block; width: 12px; height: 2px; border-radius: 1px; vertical-align: middle; margin-right: 7px; }
`;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** A clean axis top: 5, 10, 20, 25, 50, 100… at or above the largest value. */
function niceMax(v) {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v);
}
const compact = (v) => (v >= 10000 ? `${Math.round(v / 1000)}K` : num(v));

/** Section heading, with optional controls on the right. */
function Head({ eyebrow, title, sub, right }) {
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap" }}>
      <div style={{ minWidth: 0 }}>
        {eyebrow && <div className="op-eyebrow">{eyebrow}</div>}
        <h2 className="op-h2">{title}</h2>
        {sub && <p className="op-sub">{sub}</p>}
      </div>
      {right}
    </div>
  );
}

/** Chart | Table — every chart's values are also a table. */
function ViewToggle({ v, set }) {
  return (
    <div className="op-seg" role="tablist" aria-label="Show as">
      {["chart", "table"].map((k) => <button key={k} role="tab" aria-selected={v === k} className="op-pill" onClick={() => set(k)}>{k === "chart" ? "Chart" : "Table"}</button>)}
    </div>
  );
}

function Legend({ items }) {
  return (
    <div style={{ display: "flex", gap: "6px 16px", flexWrap: "wrap" }}>
      {items.map((x) => (
        <span key={x.label} className="op-chip" style={{ fontWeight: 600, color: VIZ.ink2 }}><i style={{ background: x.color }} />{x.label}
          {x.value != null && <b style={{ color: VIZ.ink }}>{num(x.value)}</b>}</span>
      ))}
    </div>
  );
}

/** Thin segmented bar — one whole split into its parts (8px, round ends, no text). */
function Segments({ parts, height = 8 }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (!total) return <div style={{ height, borderRadius: height, background: VIZ.line }} />;
  return (
    <div role="img" aria-label={parts.filter((p) => p.value).map((p) => `${p.label} ${p.value}`).join(", ")}
      style={{ display: "flex", gap: 2, height }}>
      {parts.filter((p) => p.value).map((p) => <span key={p.label} title={`${p.label}: ${num(p.value)}`} style={{ flex: p.value, background: p.color, borderRadius: height }} />)}
    </div>
  );
}

function DueBadge({ r }) {
  if (r.due === "overdue") return <span className="op-due" style={{ color: VIZ.critical, background: "#fdecec" }}>⚠ Overdue · {shortDay(r.dispatch_by)}</span>;
  if (r.due === "today") return <span className="op-due" style={{ color: "#8a4b00", background: "#fff2dc" }}>● Today</span>;
  if (r.due === "tomorrow") return <span className="op-due" style={{ color: VIZ.ink2, background: VIZ.canvas }}>Tomorrow</span>;
  if (r.dispatch_by) return <span className="op-due" style={{ color: VIZ.ink2, background: VIZ.canvas }}>{shortDay(r.dispatch_by)}</span>;
  return <span style={{ color: VIZ.ink3 }}>—</span>;
}

function StatusChip({ s }) {
  return <span className="op-chip"><i style={{ background: STATUS_DOT[s] }} />{STATUS_TEXT[s] || s}</span>;
}

// ── Charts ────────────────────────────────────────────────────────────────────

/**
 * Columns on a time axis, stacked by state (or one series). Thin columns, the data end rounded 4px,
 * the baseline square; a 2px gap between stacked parts; a hover/focus tooltip per column; click to filter.
 */
function ColumnChart({ width, data, series, height = 220, today, picked, onPick, tipRows, labelOf, ariaLabel }) {
  const [hover, setHover] = useState(null);
  const pad = { l: 34, r: 8, t: 22, b: 30 };
  const W = Math.max(260, width);
  const iw = W - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const totals = data.map((d) => series.reduce((n, s) => n + (d[s.k] || 0), 0));
  const top = niceMax(Math.max(1, ...totals));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(top * f)).filter((v, i, a) => a.indexOf(v) === i);
  const band = iw / Math.max(1, data.length);
  const bw = clamp(band * 0.62, 6, 34);
  const y = (v) => pad.t + ih - (v / top) * ih;
  const GAP = 2;
  const tight = band < 34;                        // narrow: the day number alone
  const showEvery = band < (tight ? 18 : 26) ? Math.ceil((tight ? 18 : 26) / band) : 1;
  const todayIdx = data.findIndex((x) => x.date === today);
  const labelAt = (i) => i === todayIdx || (i % showEvery === 0 && (todayIdx < 0 || Math.abs(i - todayIdx) >= Math.max(showEvery, tight ? 2 : 1)));
  const h = hover != null ? data[hover] : null;
  const tipLeft = hover != null ? clamp(pad.l + band * hover + band / 2 - 95, 0, W - 190) : 0;

  return (
    <div style={{ position: "relative" }} onMouseLeave={() => setHover(null)}>
      <svg width={W} height={height} role="img" aria-label={ariaLabel} style={{ display: "block", maxWidth: "100%" }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={VIZ.line} strokeWidth={1} strokeDasharray={t ? "2 3" : undefined} />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={10.5} fill={VIZ.ink3}>{compact(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.l + band * i + (band - bw) / 2;
          const isToday = d.date === today;
          const dim = picked && picked !== d.date;
          let acc = 0;
          const parts = series.filter((s) => d[s.k] > 0);
          return (
            <g key={d.date} opacity={dim ? 0.35 : 1}>
              {isToday && <rect x={pad.l + band * i + 1} y={pad.t - 14} width={band - 2} height={ih + 14} fill="#f1f0ec" rx={4} />}
              {parts.map((s, j) => {
                const v = d[s.k];
                const y0 = y(acc);
                acc += v;
                const y1 = y(acc);
                const last = j === parts.length - 1;
                const hgt = Math.max(1, y0 - y1 - (last ? 0 : GAP));
                const r = last ? Math.min(4, hgt / 2, bw / 2) : 0;
                const top_ = y0 - hgt;
                // Rounded data end on top, square on the baseline.
                const path = r
                  ? `M${x},${y0} V${top_ + r} Q${x},${top_} ${x + r},${top_} H${x + bw - r} Q${x + bw},${top_} ${x + bw},${top_ + r} V${y0} Z`
                  : `M${x},${y0} V${top_} H${x + bw} V${y0} Z`;
                return <path key={s.k} d={path} fill={s.color} />;
              })}
              {totals[i] > 0 && (hover === i || isToday || picked === d.date) && (
                <text x={x + bw / 2} y={y(totals[i]) - 5} textAnchor="middle" fontSize={11} fontWeight={800} fill={VIZ.ink}>{num(totals[i])}</text>
              )}
              {labelAt(i) && (
                <text x={pad.l + band * i + band / 2} y={height - 12} textAnchor="middle" fontSize={10.5} fontWeight={isToday ? 800 : 600}
                  fill={isToday ? VIZ.ink : VIZ.ink3}>{labelOf(d, isToday, tight)}</text>
              )}
              {/* Hit target: the whole band, taller than the mark. */}
              <rect x={pad.l + band * i} y={pad.t - 14} width={band} height={ih + 14 + pad.b} fill="transparent"
                style={{ cursor: onPick ? "pointer" : "default", outline: "none" }} tabIndex={0} role="button"
                aria-label={`${labelOf(d, isToday)}: ${num(totals[i])}`}
                onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                onClick={() => onPick?.(d)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick?.(d); } }} />
            </g>
          );
        })}
      </svg>
      {h && (
        <div className="op-tip" style={{ left: tipLeft, top: 0 }}>
          {tipRows(h, totals[hover])}
        </div>
      )}
    </div>
  );
}

/** Horizontal bars, one row each — stacked by parts when given; values at the tip. */
function BarRows({ rows, parts, onRow, max: maxIn }) {
  const max = maxIn || Math.max(1, ...rows.map((r) => parts.reduce((n, p) => n + (r[p.k] || 0), 0)));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {rows.map((r) => {
        const total = parts.reduce((n, p) => n + (r[p.k] || 0), 0);
        return (
          <div key={r.key} role={onRow ? "button" : undefined} tabIndex={onRow ? 0 : undefined} className={onRow ? "op-row" : undefined}
            onClick={onRow ? () => onRow(r) : undefined} onKeyDown={onRow ? (e) => { if (e.key === "Enter") onRow(r); } : undefined}
            title={`${r.label}: ${parts.map((p) => `${p.label} ${r[p.k] || 0}`).join(", ")}`}
            style={{ display: "grid", gridTemplateColumns: "minmax(0, 38%) 1fr 44px", gap: 10, alignItems: "center", cursor: onRow ? "pointer" : "default" }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: VIZ.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.label}</span>
            <span style={{ display: "flex", gap: 2, height: 10, width: `${Math.max(total ? 2 : 0, (100 * total) / max)}%` }}>
              {parts.filter((p) => r[p.k]).map((p, i, a) => (
                <span key={p.k} style={{ flex: r[p.k], background: p.color, borderRadius: i === a.length - 1 ? "0 4px 4px 0" : 0 }} />
              ))}
            </span>
            <span style={{ fontSize: 12.5, fontWeight: 800, textAlign: "right" }}>{num(total)}</span>
          </div>
        );
      })}
    </div>
  );
}

function MiniTable({ cols, rows, onRow }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="op-table">
        <thead><tr>{cols.map((c) => <th key={c.k} className={`op-th${c.num ? " op-num" : ""}`}>{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.key} className="op-row" onClick={onRow ? () => onRow(r) : undefined} style={{ cursor: onRow ? "pointer" : "default" }}>
            {cols.map((c) => <td key={c.k} className={`op-td${c.num ? " op-num" : ""}`} style={c.style ? c.style(r) : undefined}>{c.render ? c.render(r) : r[c.k]}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

// ── The orders table ──────────────────────────────────────────────────────────

const SORTS = {
  product: (r) => (r.sku || "").toLowerCase(),
  qty: (r) => r.quantity,
  status: (r) => ORDER.indexOf(r.status),
  due: (r) => r.dispatch_by || "9999",
  ordered: (r) => r.created_at || "",
  business: (r) => r.business_name || "",
  courier: (r) => r.courier || "~",
};

function OrdersTable({ rows, multi, automation }) {
  const [sort, setSort] = useState({ k: "due", dir: 1 });
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [rows]);
  const sorted = useMemo(() => {
    const f = SORTS[sort.k];
    return [...rows].sort((a, b) => {
      const x = f(a); const y = f(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || (a.created_at || "").localeCompare(b.created_at || "");
    });
  }, [rows, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / TABLE_PAGE));
  const shown = sorted.slice(page * TABLE_PAGE, (page + 1) * TABLE_PAGE);
  const cols = [
    { k: "product", label: "Product" }, { k: "qty", label: "Qty", num: true }, { k: "status", label: "Status" }, { k: "due", label: "Dispatch by" },
    { k: "ordered", label: "Ordered" }, ...(multi ? [{ k: "business", label: "Business" }] : []), { k: "courier", label: "Courier · AWB" },
  ];
  const th = (c) => {
    const on = sort.k === c.k;
    return (
      <th key={c.k} className={`op-th op-sort${c.num ? " op-num" : ""}`} tabIndex={0} aria-sort={on ? (sort.dir > 0 ? "ascending" : "descending") : "none"}
        onClick={() => setSort({ k: c.k, dir: on ? -sort.dir : 1 })} onKeyDown={(e) => { if (e.key === "Enter") setSort({ k: c.k, dir: on ? -sort.dir : 1 }); }}>
        {c.label}<span aria-hidden style={{ marginLeft: 4, color: on ? VIZ.ink : "transparent" }}>{sort.dir > 0 ? "↑" : "↓"}</span>
      </th>
    );
  };
  return (
    <div>
      <div style={{ overflowX: "auto", maxHeight: 640, overflowY: "auto", borderTop: `1px solid ${VIZ.line}` }}>
        <table className="op-table" style={{ minWidth: multi ? 920 : 820 }}>
          <thead><tr>{cols.map(th)}</tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={`${r.business_id}-${r.sub_order_num}`} className="op-row">
                <td className="op-td" style={{ maxWidth: 360 }}>
                  <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
                    <Img src={r.image} size={38} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.sku}>
                        {r.sku}{r.express ? <span title="Express" style={{ marginLeft: 6, fontSize: 11, fontWeight: 800, color: VIZ.ink2 }}>⚡ EXPRESS</span> : null}
                      </div>
                      <div style={{ fontSize: 11.5, color: VIZ.ink3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.product_name}>
                        {r.sub_order_num}{r.parent && r.parent.toLowerCase() !== String(r.sku).toLowerCase() ? ` · ${r.parent}` : ""}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="op-td op-num" style={{ fontWeight: 900, color: r.quantity > 1 ? VIZ.critical : VIZ.ink }}>×{r.quantity}</td>
                <td className="op-td">
                  {r.status === "to_accept" && automation?.enabled && automation.accept_every_minutes
                    ? <span className="op-chip"><i style={{ background: VIZ.to_accept }} />Auto-accept {timeOf(automation.next_accept_at)}</span>
                    : <StatusChip s={r.status} />}
                </td>
                <td className="op-td">{r.due ? <DueBadge r={r} /> : <span style={{ color: VIZ.ink2 }}>{r.dispatch_by ? shortDay(r.dispatch_by) : "—"}</span>}</td>
                <td className="op-td" style={{ whiteSpace: "nowrap", color: VIZ.ink2 }}>{r.created_at ? `${shortDay(r.created_at.slice(0, 10))}, ${timeOf(r.created_at)}` : "—"}</td>
                {multi && <td className="op-td" style={{ whiteSpace: "nowrap" }}>{r.business_name}</td>}
                <td className="op-td" style={{ whiteSpace: "nowrap", color: VIZ.ink2 }}>{r.courier || "—"}{r.awb ? <div style={{ fontSize: 11.5, color: VIZ.ink3 }}>{r.awb}</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", padding: "10px 14px", fontSize: 12.5, color: VIZ.ink2 }}>
          {num(page * TABLE_PAGE + 1)}–{num(Math.min(sorted.length, (page + 1) * TABLE_PAGE))} of {num(sorted.length)}
          <button className="op-btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">‹</button>
          <button className="op-btn" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} aria-label="Next page">›</button>
        </div>
      )}
    </div>
  );
}

// ── The page ──────────────────────────────────────────────────────────────────

function MeeshoOrdersPanel() {
  const [rootRef, layout, width] = useLayout();
  const phone = layout === "phone";
  const wide = layout === "wide";
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(false);
  const [view, setViewState] = useState(() => store.get("op_list", "pending"));
  const [due, setDue] = useState("any");
  const [day, setDay] = useState(null);           // a dispatch date picked on the chart
  const [biz, setBiz] = useState("all");
  const [q, setQ] = useState("");
  const [grouped, setGroupedState] = useState(() => store.get("op_grouped", "0") === "1");
  const [planAs, setPlanAs] = useState("chart");
  const [intakeAs, setIntakeAs] = useState("chart");
  const setView = (v) => { setViewState(v); store.set("op_list", v); };
  const setGrouped = (g) => { setGroupedState(g); store.set("op_grouped", g ? "1" : "0"); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API}/meesho-orders/panel/`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || j.detail || "Couldn't read the orders.");
      setD(j); setErr(null);
    } catch (e) { setErr(e.message === "Failed to fetch" ? "Couldn't reach the server." : e.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  // Everything on the page follows the business picked at the top.
  const all = useMemo(() => (d ? d.orders.filter((r) => biz === "all" || String(r.business_id) === biz) : []), [d, biz]);
  const today = d?.today;

  // Today's dispatch, the dispatch plan and the intake — worked out here so the business filter moves them all.
  const stats = useMemo(() => {
    if (!d) return null;
    const first = addDays(today, -7);
    const last = addDays(today, 7);
    const days = {};
    for (let x = first; x <= last; x = addDays(x, 1)) days[x] = { date: x, to_accept: 0, to_download: 0, downloaded: 0, shipped: 0, cancelled: 0, total: 0, overdue: 0, older: false };
    const plan = { to_accept: 0, to_download: 0, downloaded: 0, shipped: 0, cancelled: 0, overdue: 0 };
    const intake = {};
    for (let x = addDays(today, -6); x <= today; x = addDays(x, 1)) intake[x] = { date: x, orders: 0, pieces: 0, cancelled: 0, open: 0 };
    let overdue = 0;
    const counts = { to_accept: 0, on_hold: 0, to_download: 0, downloaded: 0, shipped: 0, cancelled: 0 };
    for (const r of all) {
      counts[r.status] = (counts[r.status] || 0) + 1;
      const st = r.status === "on_hold" ? "to_accept" : r.status;
      const open = OPEN_ST.includes(r.status);
      if (r.due === "overdue") overdue += 1;
      const db = r.dispatch_by;
      if (db && (open || db >= first)) {
        const key = db < first ? first : db > last ? last : db;
        const x = days[key];
        if (db < first) x.older = true;
        x[st] += 1; x.total += 1;
        if (open && db < today) x.overdue += 1;
        if (db === today || (open && db < today)) { plan[st] += 1; if (open && db < today) plan.overdue += 1; }
      }
      const c = (r.created_at || "").slice(0, 10);
      if (intake[c]) {
        intake[c].orders += 1; intake[c].pieces += r.quantity;
        if (r.status === "cancelled") intake[c].cancelled += 1;
        if (open) intake[c].open += 1;
      }
    }
    // Couriers (accepted, open) and the products with most pieces still to ship — for the business on screen.
    const couriers = {};
    const skus = {};
    for (const r of all) {
      if (r.status === "to_download" || r.status === "downloaded") {
        const name = r.courier || "Courier not assigned yet";
        const x = couriers[name] || (couriers[name] = { key: name, label: name, to_download: 0, downloaded: 0 });
        x[r.status] += 1;
      }
      if (OPEN_ST.includes(r.status)) {
        const k = r.sku || "—";
        const x = skus[k] || (skus[k] = { key: k, label: k, pieces: 0, orders: 0 });
        x.pieces += r.quantity; x.orders += 1;
      }
    }
    return { days: Object.values(days), plan, overdue, counts, intake: Object.values(intake),
      couriers: Object.values(couriers).sort((x, y) => (y.to_download + y.downloaded) - (x.to_download + x.downloaded)),
      skus: Object.values(skus).sort((x, y) => y.pieces - x.pieces).slice(0, 8) };
  }, [d, all, today]);

  const rows = useMemo(() => {
    const want = (VIEWS.find((v) => v.k === view) || VIEWS[0]).st;
    const needle = q.trim().toLowerCase();
    return all.filter((r) => want.includes(r.status)
      && (due === "any" || r.due === due)
      && (!day || (day.older ? r.dispatch_by && r.dispatch_by <= day.date : r.dispatch_by === day.date))
      && (!needle || [r.sku, r.parent, r.product_name, r.sub_order_num, r.awb, r.courier, r.order_num].some((v) => String(v || "").toLowerCase().includes(needle))));
  }, [all, view, due, day, q]);

  const shell = (children) => <div ref={rootRef} className="op-root" style={{ width: "100%", maxWidth: 1360, minWidth: 0 }}><style>{OP_CSS}</style>{children}</div>;
  if (!d || !stats) {
    return shell(err
      ? <div role="alert" className="op-card" style={{ padding: 16, color: VIZ.critical, fontWeight: 700, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>⚠ {err} <button onClick={load} className="op-btn">Try again</button></div>
      : <div style={{ display: "flex", justifyContent: "center", padding: 60 }}><CircularProgress style={{ color: VIZ.ink }} /></div>);
  }

  const a = d.automation;
  const p = stats.plan;
  const c = stats.counts;
  const dueTotal = p.shipped + p.downloaded + p.to_download + p.to_accept;
  const shippedPct = dueTotal ? Math.round((100 * p.shipped) / dueTotal) : 0;
  const stale = (d.fetched || []).filter((f) => f.stale);
  const multi = d.businesses.length > 1 && biz === "all";
  const canLink = new Set(d.can_link || []);
  const gap = phone ? 12 : 16;
  const listRef = () => document.getElementById("op-orders")?.scrollIntoView({ behavior: "smooth", block: "start" });
  // A tile lists exactly the orders it counts: any search or day left on is cleared.
  const go = (v, dueK = "any") => { setView(v); setDue(dueK); setDay(null); setQ(""); listRef(); };
  const viewCount = (v) => all.filter((r) => v.st.includes(r.status) && (due === "any" || r.due === due)
    && (!day || (day.older ? r.dispatch_by && r.dispatch_by <= day.date : r.dispatch_by === day.date))).length;
  const chartW = (frac) => Math.floor((width - (wide ? gap : 0)) * frac) - 34;
  const dayLabelOf = (x, isToday, tight) => (isToday ? "Today" : tight ? `${x.older ? "≤" : ""}${Number(x.date.slice(8))}`
    : x.older ? `≤${shortDay(x.date)}` : shortDay(x.date).replace(" ", "\u00a0"));
  const planSeries = STACK.map((s) => ({ ...s, color: VIZ[s.k] }));
  const byCourier = stats.couriers;
  const bizRows = d.by_business.map((b) => ({ key: b.business, ...b, pending: b.to_accept + b.on_hold + b.to_download,
    open: b.to_accept + b.on_hold + b.to_download + b.downloaded }));
  const skuRows = stats.skus;
  const intakeTotal = stats.intake.reduce((n, x) => n + x.orders, 0);
  const intakeCxl = stats.intake.reduce((n, x) => n + x.cancelled, 0);

  const pending = PENDING_ST.reduce((n, k) => n + c[k], 0);
  const tiles = [
    { k: "pending", label: "Pending", value: pending, colors: [VIZ.to_accept, VIZ.to_download],
      sub: pending ? `${num(c.to_accept + c.on_hold)} not accepted · ${num(c.to_download)} without a label` : "All accepted, all labels made" },
    { k: "accept", label: "Not accepted", value: c.to_accept + c.on_hold, color: VIZ.to_accept,
      sub: a.enabled && a.accept_every_minutes ? `Auto-accept · next ${timeOf(a.next_accept_at)}` : "Auto-accept is off" },
    { k: "label", label: "Label to generate", value: c.to_download, color: VIZ.to_download, sub: a.next_labels_at ? `Next labels ${at(a.next_labels_at)}` : "Accepted, no label yet" },
    { k: "ready", label: "Ready to ship", value: c.downloaded, color: VIZ.downloaded, sub: "Label made · awaiting pickup" },
  ];

  return shell(
    <div style={{ display: "flex", flexDirection: "column", gap }}>
      {/* ── Header ── */}
      <header style={{ display: "flex", gap: 12, alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div className="op-eyebrow">Meesho · {dayLabel(today)}</div>
          <h1 style={{ fontSize: phone ? 22 : 26, fontWeight: 900, margin: "2px 0 0", letterSpacing: "-.02em" }}>Orders</h1>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {d.businesses.length > 1 && (
            <div className="op-seg" role="tablist" aria-label="Business">
              {[{ id: "all", name: "All businesses" }, ...d.businesses].map((b) => (
                <button key={b.id} role="tab" aria-selected={biz === String(b.id)} className="op-pill" onClick={() => { setBiz(String(b.id)); setDay(null); }}>{b.name}</button>
              ))}
            </div>
          )}
          <button onClick={load} disabled={loading} className="op-btn" aria-label="Refresh">{loading ? <CircularProgress size={12} style={{ color: VIZ.ink }} /> : "↻"}&nbsp;Refresh</button>
        </div>
      </header>
      <div style={{ display: "flex", gap: "4px 14px", flexWrap: "wrap", fontSize: 12, color: VIZ.ink2, marginTop: -6 }}>
        {(d.fetched || []).map((f) => (
          <span key={f.business} title={f.read_at ? `Orders read ${at(f.read_at)}` : ""} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <span aria-hidden style={{ width: 7, height: 7, borderRadius: 4, background: f.stale ? "#fab219" : "#0ca30c" }} />
            {f.business} · read {ago(f.read_at)}{f.stale ? " (old)" : ""}
          </span>
        ))}
      </div>
      {err && <div role="alert" style={{ color: VIZ.critical, fontWeight: 700, fontSize: 13 }}>⚠ {err}</div>}
      {stale.length > 0 && (
        <div role="status" className="op-card" style={{ padding: "10px 14px", borderLeft: "4px solid #fab219", fontSize: 13, color: VIZ.ink2 }}>
          ⚠ <b style={{ color: VIZ.ink }}>{stale.map((f) => f.business).join(", ")}</b> — orders last read {ago(stale[0].read_at)}; these numbers may be behind. Check the sync under Business Settings → Meesho setup.
        </div>
      )}

      {/* ── Today + what needs doing ── */}
      <div style={{ display: "grid", gap: phone ? 8 : 12, gridTemplateColumns: phone ? "repeat(2, minmax(0, 1fr))" : layout === "medium" ? "repeat(4, minmax(0, 1fr))" : "minmax(0, 1.7fr) repeat(5, minmax(0, 1fr))" }}>
        <section className="op-card" aria-label="Today's dispatch"
          style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10, gridColumn: phone || layout === "medium" ? "1 / -1" : "auto", background: VIZ.ink, color: "#fff", borderColor: VIZ.ink }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
            <div>
              <div className="op-eyebrow" style={{ color: "#bdbcb6" }}>Must ship today</div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span className="op-big" style={{ fontSize: 36 }}>{num(dueTotal)}</span>
                <span style={{ fontSize: 13, color: "#d8d7d1", fontWeight: 600 }}>orders</span>
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className="op-big" style={{ fontSize: 26 }}>{dueTotal ? `${shippedPct}%` : "—"}</div>
              <div style={{ fontSize: 11.5, color: "#bdbcb6", fontWeight: 700 }}>shipped</div>
            </div>
          </div>
          <Segments parts={STACK.map((s) => ({ label: s.label, value: p[s.k], color: s.k === "shipped" ? "#8f8e88" : VIZ[s.k] }))} />
          <div style={{ display: "flex", gap: "4px 12px", flexWrap: "wrap", fontSize: 12, color: "#d8d7d1" }}>
            {STACK.map((s) => <span key={s.k} style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>
              <i aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: s.k === "shipped" ? "#8f8e88" : VIZ[s.k] }} />{s.label} <b style={{ color: "#fff" }}>{num(p[s.k])}</b></span>)}
          </div>
          {p.overdue > 0 && (
            <button onClick={() => go("open", "overdue")} style={{ alignSelf: "flex-start", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12.5, fontWeight: 800,
              background: "#3a1414", color: "#ffb4b4", borderRadius: 6, padding: "4px 10px" }}>⚠ {num(p.overdue)} of these are overdue →</button>
          )}
        </section>
        {tiles.map((t) => (
          <button key={t.k} className="op-tile" aria-pressed={view === t.k} onClick={() => go(t.k)}
            style={t.k === "pending" && !wide ? { gridColumn: "1 / -1" } : undefined}>
            <span style={{ display: "flex", gap: 7, alignItems: "center" }}>{(t.colors || [t.color]).map((x) => <i key={x} aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: x }} />)}
              <span className="op-eyebrow" style={{ color: VIZ.ink2 }}>{t.label}</span></span>
            <span className="op-big">{num(t.value)}</span>
            <span style={{ fontSize: 11.5, color: VIZ.ink3, lineHeight: 1.35 }}>{t.sub}</span>
          </button>
        ))}
        <button className="op-tile" aria-pressed={due === "overdue"} onClick={() => go("open", "overdue")}
          style={stats.overdue ? { borderColor: "#f3c2c2", background: "#fff8f8" } : undefined}>
          <span className="op-eyebrow" style={{ color: stats.overdue ? VIZ.critical : VIZ.ink2 }}>⚠ Overdue</span>
          <span className="op-big" style={{ color: stats.overdue ? VIZ.critical : VIZ.ink }}>{num(stats.overdue)}</span>
          <span style={{ fontSize: 11.5, color: VIZ.ink3, lineHeight: 1.35 }}>{stats.overdue ? "Dispatch date passed, not shipped" : "Nothing past its dispatch date"}</span>
        </button>
      </div>

      {/* ── Charts ── */}
      <div style={{ display: "grid", gap, gridTemplateColumns: wide ? "minmax(0, 1.6fr) minmax(0, 1fr)" : "minmax(0, 1fr)" }}>
        <section className="op-card" style={{ padding: phone ? 12 : 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <Head eyebrow="Dispatch plan" title="Orders by Meesho's dispatch-by date" sub="7 days back to 7 ahead · tap a day to list its orders"
            right={<ViewToggle v={planAs} set={setPlanAs} />} />
          <Legend items={[...planSeries].reverse().map((s) => ({ label: s.label, color: s.color }))} />
          {planAs === "chart" ? (
            <ColumnChart width={chartW(wide ? 0.615 : 1)} data={stats.days} series={planSeries} today={today} picked={day?.date}
              ariaLabel="Orders by dispatch date, stacked by state"
              labelOf={dayLabelOf}
              onPick={(x) => { if (!x.total) return; setDay(day?.date === x.date ? null : x); setDue("any"); if (!["shipped", "cancelled"].includes(view)) setView("open"); listRef(); }}
              tipRows={(x, total) => (
                <>
                  <div><b>{x.older ? `${shortDay(x.date)} & earlier` : dayLabel(x.date)}</b>{x.date === today ? " · today" : ""}</div>
                  {[...planSeries].reverse().map((s) => <div key={s.k}><span className="op-key" style={{ background: s.color }} /><b>{num(x[s.k])}</b> {s.label.toLowerCase()}</div>)}
                  {x.cancelled > 0 && <div style={{ color: "#bdbcb6" }}>{num(x.cancelled)} cancelled</div>}
                  {x.overdue > 0 && <div style={{ color: "#ffb4b4" }}>⚠ {num(x.overdue)} overdue</div>}
                  <div style={{ color: "#bdbcb6", marginTop: 2 }}>{num(total)} in all · tap to list</div>
                </>
              )} />
          ) : (
            <MiniTable onRow={(r) => { setDay(r); setDue("any"); setView("open"); listRef(); }}
              rows={[...stats.days].reverse().filter((x) => x.total).map((x) => ({ ...x, key: x.date }))}
              cols={[
                { k: "date", label: "Dispatch by", render: (x) => <b>{x.older ? `${shortDay(x.date)} & earlier` : dayName(x.date, today)}{x.overdue ? <div style={{ color: VIZ.critical, fontSize: 11.5, whiteSpace: "nowrap" }}>⚠ {x.overdue} overdue</div> : null}</b> },
                { k: "to_accept", label: "Not acc.", num: true }, { k: "to_download", label: "Label", num: true }, { k: "downloaded", label: "Ready", num: true },
                { k: "shipped", label: "Shipped", num: true }, { k: "cancelled", label: "Cxl", num: true }, { k: "total", label: "Total", num: true, render: (x) => <b>{num(x.total)}</b> },
              ]} />
          )}
        </section>

        <section className="op-card" style={{ padding: phone ? 12 : 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <Head eyebrow="Order intake" title="Orders placed, last 7 days"
            sub={`${num(intakeTotal)} orders · ${intakeTotal ? Math.round((100 * intakeCxl) / intakeTotal) : 0}% cancelled since`}
            right={<ViewToggle v={intakeAs} set={setIntakeAs} />} />
          {intakeAs === "chart" ? (
            <ColumnChart width={chartW(wide ? 0.385 : 1)} data={stats.intake} series={[{ k: "orders", label: "Orders", color: VIZ.neutralBar }]} today={today}
              ariaLabel="Orders placed per day" height={phone ? 200 : 248}
              labelOf={(x, isToday) => (isToday ? "Today" : new Date(`${x.date}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short" }))}
              tipRows={(x) => (
                <>
                  <div><b>{dayLabel(x.date)}</b></div>
                  <div><b>{num(x.orders)}</b> orders · {num(x.pieces)} pieces</div>
                  <div style={{ color: "#bdbcb6" }}>{num(x.open)} still open · {num(x.cancelled)} cancelled</div>
                </>
              )} />
          ) : (
            <MiniTable rows={[...stats.intake].reverse().map((x) => ({ ...x, key: x.date }))}
              cols={[{ k: "date", label: "Placed", render: (x) => dayName(x.date, today) }, { k: "orders", label: "Orders", num: true },
                { k: "pieces", label: "Pieces", num: true }, { k: "open", label: "Open", num: true }, { k: "cancelled", label: "Cxl", num: true }]} />
          )}
        </section>
      </div>

      {/* ── The orders ── */}
      <section id="op-orders" className="op-card" style={{ scrollMarginTop: 12, overflow: "hidden" }}>
        <div style={{ padding: phone ? 12 : 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <Head eyebrow="Orders" title={`${num(rows.length)} order${rows.length === 1 ? "" : "s"} · ${num(rows.reduce((n, r) => n + r.quantity, 0))} pieces`}
            right={<Switch on={grouped} onChange={setGrouped} label="Group by parent SKU" />} />
          <div className="op-seg" role="tablist" aria-label="Order state">
            {VIEWS.map((v) => (
              <button key={v.k} role="tab" aria-selected={view === v.k} className="op-pill" onClick={() => setView(v.k)}>
                {v.st[0] !== "shipped" && v.st[0] !== "cancelled" && v.k !== "open" && v.k !== "pending" && <i aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: STATUS_DOT[v.st[0]] }} />}
                {v.label}<span className="op-n">{num(viewCount(v))}</span>
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div className="op-seg" role="tablist" aria-label="Dispatch by">
              {DUES.map((x) => <button key={x.k} role="tab" aria-selected={due === x.k} className="op-pill" onClick={() => { setDue(x.k); setDay(null); }}>
                {x.k === "overdue" && "⚠ "}{x.label}</button>)}
            </div>
            {day && (
              <button className="op-btn" onClick={() => setDay(null)} style={{ background: VIZ.ink, color: "#fff", borderColor: VIZ.ink }}>
                Due {day.older ? `${shortDay(day.date)} & earlier` : dayName(day.date, today).toLowerCase()} ✕</button>
            )}
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, product, sub-order, AWB, courier…" aria-label="Search orders"
              style={{ flex: "1 1 220px", minWidth: 0, minHeight: 36, border: `1px solid ${VIZ.line}`, borderRadius: 8, padding: "7px 12px", fontFamily: "inherit", fontSize: 13 }} />
          </div>
        </div>
        {!rows.length ? (
          <div style={{ padding: "40px 16px", textAlign: "center", color: VIZ.ink2, fontSize: 13.5, borderTop: `1px solid ${VIZ.line}` }}>
            {view === "pending" && !q && !day && due === "any" ? "No pending orders — every order is accepted and has its label" : "Nothing here"}{q ? ` for “${q}”` : ""}. {(due !== "any" || day || q) && <button className="op-btn" onClick={() => { setDue("any"); setDay(null); setQ(""); }}>Clear filters</button>}
          </div>
        ) : grouped ? (
          <div style={{ padding: phone ? "0 12px 12px" : "0 16px 16px" }}>
            <ParentGroups rows={rows} today={today} layout={layout} canLink={canLink} businesses={d.businesses} onLinked={load} automation={a} />
          </div>
        ) : phone ? (
          <div style={{ padding: "0 12px 12px" }}><OrderList rows={rows.slice(0, 120)} layout={layout} automation={a} />
            {rows.length > 120 && <div style={{ textAlign: "center", fontSize: 12.5, color: VIZ.ink3, paddingTop: 10 }}>Showing 120 of {num(rows.length)} — search or filter to narrow</div>}</div>
        ) : (
          <OrdersTable rows={rows} multi={multi} automation={a} />
        )}
      </section>

      {/* ── Breakdowns ── */}
      <div style={{ display: "grid", gap, gridTemplateColumns: wide ? "repeat(3, minmax(0, 1fr))" : layout === "medium" ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)", alignItems: "start" }}>
        <section className="op-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <Head eyebrow="Businesses" title="Open orders by business" />
          <MiniTable onRow={d.businesses.length > 1 ? (r) => { const b = d.businesses.find((x) => x.name === r.business); if (b) setBiz(String(b.id)); } : undefined}
            rows={bizRows} cols={[
              { k: "business", label: "Business", render: (b) => (
                <div style={{ minWidth: 110 }}><b>{b.business}</b>
                  <div style={{ marginTop: 5 }}><Segments height={6} parts={[
                    { label: "Not accepted", value: b.to_accept + b.on_hold, color: VIZ.to_accept },
                    { label: "Label to generate", value: b.to_download, color: VIZ.to_download },
                    { label: "Ready to ship", value: b.downloaded, color: VIZ.downloaded }]} /></div></div>) },
              { k: "pending", label: "Pending", num: true, render: (b) => <b>{num(b.pending)}</b> },
              { k: "open", label: "Open", num: true, render: (b) => <b>{num(b.open)}</b> },
              { k: "overdue", label: "⚠ Late", num: true, style: (b) => ({ color: b.overdue ? VIZ.critical : VIZ.ink3, fontWeight: 800 }) },
            ]} />
        </section>

        <section className="op-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <Head eyebrow="Couriers" title="Accepted orders by courier" />
          <Legend items={[{ label: "Label to generate", color: VIZ.to_download }, { label: "Ready to ship", color: VIZ.downloaded }]} />
          {byCourier.length
            ? <BarRows rows={byCourier} parts={[{ k: "downloaded", label: "Ready to ship", color: VIZ.downloaded }, { k: "to_download", label: "Label to generate", color: VIZ.to_download }]}
              onRow={(r) => { setQ(r.label === "Courier not assigned yet" ? "" : r.label); setView("open"); setDue("any"); setDay(null); listRef(); }} />
            : <div style={{ fontSize: 13, color: VIZ.ink2 }}>Nothing accepted waiting to ship.</div>}
        </section>

        <section className="op-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <Head eyebrow="Products" title="Most pieces still to ship" />
          {skuRows.length
            ? <BarRows rows={skuRows} parts={[{ k: "pieces", label: "Pieces", color: VIZ.neutralBar }]}
              onRow={(r) => { setQ(r.label); setView("open"); setDue("any"); setDay(null); listRef(); }} />
            : <div style={{ fontSize: 13, color: VIZ.ink2 }}>Nothing open.</div>}
        </section>
      </div>
    </div>
  );
}

// Every marketplace's orders on one desk: Meesho (the default) and Flipkart
// (?platform=flipkart — the same address the other pages use), each a tab.
export function OrdersPanelTab() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage param="platform" tabs={[
      { key: "meesho", label: "Meesho", Component: MeeshoOrdersPanel, color: PLATFORMS.meesho.color },
      { key: "flipkart", label: "Flipkart", Component: FlipkartLiveOrders, color: PLATFORMS.flipkart.color, hidden: !isPathVisible("/flipkart-seller") },
    ]} />
  );
}
