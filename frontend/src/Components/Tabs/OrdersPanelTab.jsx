import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { TabbedPage } from "../shared/SubTabs";
import { useAccess } from "../../contexts/AccessContext";
import { PLATFORMS } from "../PlatformToggle";
// Loaded only when its tab opens.
const FlipkartLiveOrders = React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m.FlipkartLiveOrders })));
import { API, C, S, btn, Tag } from "../../App";
import { CircularProgress } from "@mui/material";
import { Panel, BarList, StatusDot, ago, at, dayLabel, num } from "./MeeshoUI";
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

const META = {
  to_accept: { tone: "info", color: "#2563EB", label: "Not accepted yet" },
  on_hold: { tone: "neutral", color: "#94A3B8", label: "On hold" },
  to_download: { tone: "warn", color: "#F59E0B", label: "Label to generate" },
  downloaded: { tone: "brand", color: "#6D28D9", label: "Ready to ship" },
  shipped: { tone: "good", color: "#059669", label: "Shipped" },
  cancelled: { tone: "bad", color: "#E11D48", label: "Cancelled" },
};
const ORDER = ["to_accept", "on_hold", "to_download", "downloaded", "shipped", "cancelled"];
const TABS = [
  { key: "pending", label: "Pending", short: "Pending", statuses: ["to_accept", "on_hold", "to_download"] },
  { key: "ready", label: "Ready to Ship", short: "Ready", statuses: ["downloaded"] },
  { key: "shipped", label: "Shipped", short: "Shipped", statuses: ["shipped"] },
  { key: "cancelled", label: "Cancelled", short: "Cancelled", statuses: ["cancelled"] },
];
// Pending's own filter: everything, only what auto-accept will take, or only what's accepted.
const PENDING_VIEWS = [
  { key: "all", label: "All pending", statuses: ["to_accept", "on_hold", "to_download"] },
  { key: "accept", label: "Not accepted yet", statuses: ["to_accept", "on_hold"] },
  { key: "label", label: "Accepted — label to generate", statuses: ["to_download"] },
];
const PAGE = 60;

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
    return <StatusDot tone="info">Auto-accept {automation.next_accept_at ? timeOf(automation.next_accept_at) : "soon"}</StatusDot>;
  }
  return <StatusDot tone={META[r.status].tone}>{META[r.status].label}</StatusDot>;
}

/** An open order against Meesho's dispatch-by date: overdue, due today, tomorrow, or the date. */
function DueTag({ r }) {
  if (!r.due) return null;
  if (r.due === "overdue") return <Tag variant="red">Overdue · was due {r.dispatch_by ? shortDay(r.dispatch_by) : ""}</Tag>;
  if (r.due === "today") return <Tag variant="amber">Due today</Tag>;
  if (r.due === "tomorrow") return <Tag variant="blue">Due tomorrow</Tag>;
  if (r.due === "later") return <Tag variant="gray">Due {shortDay(r.dispatch_by)}</Tag>;
  return null;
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

/** One step of the order flow — clickable, it opens that tab. */
function Step({ label, value, sub, color, active, onClick, alert, wide }) {
  return (
    <button onClick={onClick} aria-pressed={active}
      style={{ ...S.card, padding: "12px 14px", gridColumn: wide ? "1 / -1" : "auto", textAlign: "left", fontFamily: "inherit", cursor: "pointer", minWidth: 0,
        display: "flex", flexDirection: "column", gap: 4, position: "relative", overflow: "hidden",
        border: `${active ? 2 : 1}px solid ${active ? color : C.gray200}`, background: active ? `${color}0D` : C.white,
        boxShadow: active ? `0 0 0 3px ${color}1F` : S.card.boxShadow, transition: "border-color .15s, box-shadow .15s" }}>
      <span aria-hidden style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 4, background: color }} />
      <span style={{ fontSize: 12, fontWeight: 800, color: C.gray500, ...ellipsis }}>{label}</span>
      <span style={{ fontSize: 26, fontWeight: 900, lineHeight: 1.05, color: alert ? C.red : C.gray900, fontVariantNumeric: "tabular-nums" }}>{value}</span>
      {sub && <span style={{ fontSize: 11.5, color: C.gray500, lineHeight: 1.35 }}>{sub}</span>}
    </button>
  );
}

/** The orders one by one — a card each on a phone, a table otherwise (compact when space is tight). */
function OrderList({ rows, layout, automation }) {
  if (layout === "phone") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map((r) => (
          <div key={`${r.business_id}-${r.sub_order_num}`} style={{ display: "flex", gap: 10, padding: 10, border: `1px solid ${C.gray200}`, borderRadius: 12, background: C.white, minWidth: 0 }}>
            <Img src={r.image} size={60} />
            <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                <span style={{ fontWeight: 800, fontSize: 13.5, color: C.gray900, wordBreak: "break-all", minWidth: 0 }}>{r.sku}</span>
                <span style={{ fontWeight: 900, fontSize: 13, color: r.quantity > 1 ? C.white : C.gray700, background: r.quantity > 1 ? C.red : C.gray100,
                  borderRadius: 6, padding: "1px 7px", flexShrink: 0 }}>×{r.quantity}</span>
              </div>
              {r.product_name && <div style={{ fontSize: 12, color: C.gray500, ...ellipsis }}>{r.product_name}</div>}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <State r={r} automation={automation} /><DueTag r={r} />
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
                {r.due ? <DueTag r={r} />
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
            style={{ background: "none", border: "none", color: C.orange, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", fontSize: 12.5, padding: 0 }}>
            {Object.keys(open).length ? "Collapse all" : "Expand all"}</button>
        )}
      </div>
      {groups.map((g) => {
        const isOpen = !!open[g.key];
        const skuList = Object.entries(g.skus).sort((a, b) => b[1] - a[1]);
        const linkable = !g.parent ? Object.keys(g.biz).filter((id) => canLink.has(Number(id))) : [];
        const states = ORDER.filter((s) => g.states[s]);
        return (
          <div key={g.key} style={{ border: `1px solid ${isOpen ? C.orangeBorder : C.gray200}`, borderRadius: 12, background: C.white, minWidth: 0 }}>
            <div role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => toggle(g.key)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(g.key); } }}
              style={{ display: "grid", gridTemplateColumns: phone ? "auto 1fr auto" : "auto auto 1fr auto", gap: phone ? 10 : 12, alignItems: "center",
                padding: phone ? "10px" : "10px 14px", cursor: "pointer", borderRadius: 12, background: isOpen ? C.orangeLight : C.white }}>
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
                    {states.map((s) => <StatusDot key={s} tone={META[s].tone}>{g.states[s]} {META[s].label.toLowerCase()}</StatusDot>)}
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

// Today's dispatch, in the order an order moves: shipped → ready (waiting pickup) → label to make → not accepted.
const PROGRESS = [
  { k: "shipped", label: "Shipped", color: "#059669" },
  { k: "downloaded", label: "Ready · awaiting pickup", color: "#6D28D9" },
  { k: "to_download", label: "Label to generate", color: "#F59E0B" },
  { k: "accept", label: "Not accepted yet", color: "#2563EB" },
];

/** What must leave today (overdue ones included), and how far along it is — one bar, labelled. */
function TodayDispatch({ p, automation, phone, onPick }) {
  const parts = { shipped: p.shipped, downloaded: p.downloaded, to_download: p.to_download, accept: p.to_accept + p.on_hold };
  const total = PROGRESS.reduce((n, x) => n + parts[x.k], 0);
  const pct = total ? Math.round((100 * parts.shipped) / total) : 0;
  const a = automation;
  return (
    <section aria-label="Today's dispatch" style={{ ...S.card, padding: phone ? 14 : 18, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: C.gray500 }}>Today's dispatch</div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: phone ? 30 : 36, fontWeight: 900, color: C.gray900, fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>{num(total)}</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: C.gray600 }}>order{total === 1 ? "" : "s"} must ship today</span>
            {p.overdue > 0 && <button onClick={() => onPick("overdue")} style={{ border: "none", cursor: "pointer", fontFamily: "inherit", background: C.redLight, color: C.red,
              fontWeight: 800, fontSize: 12.5, borderRadius: 999, padding: "3px 10px" }}>incl. {num(p.overdue)} overdue →</button>}
          </div>
        </div>
        <div style={{ textAlign: phone ? "left" : "right" }}>
          <div style={{ fontSize: phone ? 22 : 26, fontWeight: 900, color: pct === 100 ? "#059669" : C.gray900, fontVariantNumeric: "tabular-nums" }}>{total ? `${pct}%` : "—"}</div>
          <div style={{ fontSize: 12, color: C.gray500, fontWeight: 700 }}>{total ? (p.left ? `${num(p.left)} still with us` : "✓ all shipped") : "Nothing due today"}</div>
        </div>
      </div>
      {total > 0 && (
        <div role="img" aria-label={PROGRESS.map((x) => `${x.label} ${parts[x.k]}`).join(", ")}
          style={{ display: "flex", gap: 2, height: 14, borderRadius: 7, overflow: "hidden", background: C.gray100 }}>
          {PROGRESS.filter((x) => parts[x.k]).map((x) => <span key={x.k} title={`${x.label}: ${parts[x.k]}`} style={{ flex: parts[x.k], background: x.color }} />)}
        </div>
      )}
      <div style={{ display: "grid", gap: 8, gridTemplateColumns: phone ? "repeat(2, minmax(0, 1fr))" : "repeat(4, minmax(0, 1fr))" }}>
        {PROGRESS.map((x) => (
          <div key={x.k} style={{ display: "flex", gap: 7, alignItems: "center", minWidth: 0 }}>
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: 3, background: x.color, flexShrink: 0 }} />
            <b style={{ fontSize: 14, color: C.gray900, fontVariantNumeric: "tabular-nums" }}>{num(parts[x.k])}</b>
            <span style={{ fontSize: 12.5, color: C.gray600, fontWeight: 600, ...ellipsis }}>{x.label}</span>
          </div>
        ))}
      </div>
      {(p.cancelled > 0 || a.enabled) && (
        <div style={{ fontSize: 12, color: C.gray500, display: "flex", gap: "4px 14px", flexWrap: "wrap", borderTop: `1px solid ${C.gray100}`, paddingTop: 10 }}>
          {p.cancelled > 0 && <span>{num(p.cancelled)} due today got cancelled</span>}
          {a.enabled && a.accept_every_minutes ? <span>Auto-accept every {a.accept_every_minutes} min · next {timeOf(a.next_accept_at)}</span> : null}
          {a.enabled && a.next_labels_at ? <span>Next labels {at(a.next_labels_at)}</span> : null}
          {!a.enabled && <span>Automation is off — accept and make labels on Meesho Orders</span>}
        </div>
      )}
    </section>
  );
}

/** Meesho's dispatch dates, one row each: what's due that day and where it stands. Tap a row to list those orders. */
function DispatchPlan({ days, today, phone, picked, onPick }) {
  const cols = [
    { k: "to_accept", label: phone ? "Accept" : "Not accepted", color: "#2563EB" },
    { k: "to_download", label: phone ? "Label" : "To label", color: "#F59E0B" },
    { k: "downloaded", label: "Ready", color: "#6D28D9" },
    { k: "shipped", label: "Shipped", color: "#059669" },
    { k: "cancelled", label: "Cancelled", color: "#E11D48" },
  ].filter((c) => !phone || c.k !== "cancelled");
  const th = { ...S.th, padding: phone ? "8px 3px" : "8px 10px", textAlign: "right", whiteSpace: "nowrap", ...(phone ? { fontSize: 10, letterSpacing: 0 } : {}) };
  const rows = [...days].reverse();
  return (
    <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontVariantNumeric: "tabular-nums", minWidth: phone ? 0 : 560 }}>
        <thead><tr>
          <th style={{ ...th, textAlign: "left" }}>{phone ? "Due" : "Dispatch by"}</th>
          {cols.map((c) => <th key={c.k} style={{ ...th, ...(phone ? { borderBottom: `3px solid ${c.color}` } : {}) }}>
            {!phone && <span aria-hidden style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: c.color, marginRight: 5 }} />}{c.label}</th>)}
          <th style={th}>Total</th>
        </tr></thead>
        <tbody>
          {rows.map((x) => {
            const past = x.date < today;
            const on = picked === x.date;
            const left = x.to_accept + x.on_hold + x.to_download + x.downloaded;
            const td = { ...S.td, padding: phone ? "9px 3px" : "9px 10px", textAlign: "right", fontSize: 13 };
            return (
              <tr key={x.date} onClick={() => onPick(on ? "all" : x.date)} style={{ cursor: "pointer", background: on ? C.orangeLight : past && left ? "#FEF2F2" : x.date === today ? "#FFFBEB" : undefined }}>
                <td style={{ ...td, textAlign: "left", fontWeight: 800, color: C.gray800, whiteSpace: "nowrap" }}>
                  {x.and_earlier ? `${shortDay(x.date)} & earlier` : x.and_later ? `${shortDay(x.date)} & later` : dayName(x.date, today)}
                  {!x.and_earlier && !x.and_later && ["Today", "Tomorrow", "Yesterday"].includes(dayName(x.date, today)) && <span style={{ color: C.gray400, fontWeight: 600 }}> · {shortDay(x.date)}</span>}
                  {past && left > 0 && <div style={{ fontSize: 11, color: C.red, fontWeight: 800 }}>{num(left)} overdue</div>}
                </td>
                {cols.map((c) => {
                  const n = c.k === "to_accept" ? x.to_accept + x.on_hold : x[c.k];
                  if (phone && c.k === "shipped" && x.cancelled) return <td key={c.k} style={{ ...td, color: n ? C.gray900 : C.gray300 }}>{n ? num(n) : "·"}<div style={{ fontSize: 10.5, color: "#E11D48" }}>{num(x.cancelled)} cxl</div></td>;
                  return <td key={c.k} style={{ ...td, color: n ? C.gray900 : C.gray300, fontWeight: n && past && c.k !== "shipped" && c.k !== "cancelled" ? 900 : 600 }}>{n ? num(n) : "·"}</td>;
                })}
                <td style={{ ...td, fontWeight: 900 }}>{num(x.total)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MeeshoOrdersPanel() {
  const [rootRef, layout] = useLayout();
  const phone = layout === "phone";
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTabState] = useState(() => store.get("orders_panel_tab", "pending"));
  const [grouped, setGroupedState] = useState(() => store.get("orders_panel_grouped", "1") === "1");
  const [pendingView, setPendingView] = useState("all");
  const [day, setDay] = useState("all");          // Meesho's dispatch date: "all" | "overdue" | YYYY-MM-DD
  const [biz, setBiz] = useState("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const setTab = (t) => { setTabState(t); store.set("orders_panel_tab", t); };
  const setGrouped = (g) => { setGroupedState(g); store.set("orders_panel_grouped", g ? "1" : "0"); };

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
  useEffect(() => { setShown(PAGE); }, [tab, day, biz, q, grouped, pendingView]);

  const current = TABS.find((t) => t.key === tab) || TABS[0];
  const statuses = tab === "pending" ? (PENDING_VIEWS.find((v) => v.key === pendingView) || PENDING_VIEWS[0]).statuses : current.statuses;
  // A plan row can stand for several dates ("1 Dec & earlier", "15 Dec & later"): its filter takes them all.
  const folds = useMemo(() => Object.fromEntries((d?.plan_days || []).filter((x) => x.and_earlier || x.and_later)
    .map((x) => [x.date, x.and_earlier ? "earlier" : "later"])), [d]);
  const base = useMemo(() => (d ? d.orders.filter((r) => {
    const db = r.dispatch_by || "";
    const onDay = day === "all" || (day === "overdue" ? r.due === "overdue"
      : folds[day] === "earlier" ? db && db <= day : folds[day] === "later" ? db >= day : db === day);
    return onDay && (biz === "all" || String(r.business_id) === biz);
  }) : []), [d, day, biz, folds]);
  const statusKey = statuses.join(",");
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const want = statusKey.split(",");
    return base.filter((r) => want.includes(r.status)
      && (!needle || [r.sku, r.parent, r.product_name, r.sub_order_num, r.awb, r.courier].some((v) => String(v || "").toLowerCase().includes(needle))));
  }, [base, statusKey, q]);

  const shell = (children) => <div ref={rootRef} style={{ width: "100%", maxWidth: 1320, minWidth: 0 }}>{children}</div>;
  if (!d) {
    return shell(err
      ? <div role="alert" style={{ ...S.card, color: C.red, fontWeight: 700, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>✕ {err} <button onClick={load} style={btn("ghost", "sm")}>Try again</button></div>
      : <div style={{ display: "flex", justifyContent: "center", padding: 60 }}><CircularProgress style={{ color: C.orange }} /></div>);
  }

  const t = d.totals;
  const a = d.automation;
  const today = d.today;
  const p = d.plan || {};
  const canLink = new Set(d.can_link || []);
  const countOf = (k) => base.filter((r) => k.includes(r.status)).length;
  const autoOn = a.enabled && a.accept_every_minutes;
  const overdue = d.orders.filter((r) => r.due === "overdue").length;
  const stale = (d.fetched || []).filter((f) => f.stale);
  const scrollToList = () => document.getElementById("orders-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const goTab = (k, view, dayPick) => { setTab(k); if (view) setPendingView(view); if (dayPick !== undefined) setDay(dayPick); scrollToList(); };
  const pickDay = (iso) => { setDay(iso); if (iso !== "all") { setTab("pending"); setPendingView("all"); } scrollToList(); };
  const gap = phone ? 12 : 16;
  const control = { ...S.inp, width: "auto", minHeight: 38, padding: "8px 10px", background: C.white };
  const dayOptions = (d.plan_days || []).filter((x) => x.total);
  const dayText = day === "all" ? "" : day === "overdue" ? " that are overdue"
    : ` due ${folds[day] ? `${shortDay(day)} or ${folds[day]}` : dayName(day, today).toLowerCase()}`;

  return shell(
    <div style={{ display: "flex", flexDirection: "column", gap }}>
      {/* Header */}
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 260px" }}>
          <h1 style={{ fontSize: phone ? 20 : 24, fontWeight: 900, color: C.gray900, margin: 0, letterSpacing: "-0.01em" }}>Orders Panel</h1>
          <p style={{ fontSize: 13, color: C.gray500, margin: "4px 0 0", lineHeight: 1.5 }}>
            {d.businesses.length === 1 ? d.businesses[0].name : `${d.businesses.length} businesses`} · planned by Meesho's dispatch-by date
          </p>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {(d.fetched || []).map((f) => (
            <span key={f.business} title={f.read_at ? `Orders read ${at(f.read_at)}` : ""} style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12, fontWeight: 700,
              color: f.stale ? "#92400E" : C.gray600, background: f.stale ? C.amberLight : C.gray100, borderRadius: 999, padding: "5px 10px" }}>
              <span aria-hidden style={{ width: 7, height: 7, borderRadius: 4, background: f.stale ? C.amber : C.green }} />
              {(d.fetched || []).length > 1 ? `${f.business} · ` : "Read "}{ago(f.read_at)}
            </span>
          ))}
          <button onClick={load} disabled={loading} style={{ ...btn("ghost", "sm"), minHeight: 34 }}>
            {loading ? <CircularProgress size={13} style={{ color: C.orange }} /> : "↻ Refresh"}</button>
        </div>
      </div>

      {err && <div role="alert" style={{ color: C.red, fontWeight: 700, fontSize: 13.5 }}>✕ {err}</div>}
      {stale.length > 0 && (
        <div role="status" style={{ padding: "10px 14px", borderRadius: 12, background: C.amberLight, border: `1px solid ${C.amberBorder}`, color: "#92400E", fontSize: 13, fontWeight: 600 }}>
          ⚠ {stale.map((f) => `${f.business} (read ${ago(f.read_at)})`).join(", ")} — these orders may be behind. Check the sync under Business Settings → Meesho setup.
        </div>
      )}

      <TodayDispatch p={p} automation={a} phone={phone} onPick={(x) => pickDay(x)} />

      {/* What needs doing — each opens its list */}
      <div style={{ display: "grid", gridTemplateColumns: phone ? "repeat(2, minmax(0, 1fr))" : "repeat(4, minmax(0, 1fr))", gap: phone ? 8 : 12 }}>
        <Step label="Not accepted yet" value={num(t.to_accept + t.on_hold)} color="#2563EB" active={tab === "pending" && pendingView === "accept"}
          onClick={() => goTab("pending", "accept", "all")}
          sub={autoOn ? `Auto-accept every ${a.accept_every_minutes} min · next ${timeOf(a.next_accept_at)}` : "Auto-accept is off"} />
        <Step label="Label to generate" value={num(t.to_download)} color="#F59E0B" active={tab === "pending" && pendingView === "label"}
          onClick={() => goTab("pending", "label", "all")} sub={a.next_labels_at ? `Next labels ${at(a.next_labels_at)}` : "Accepted, no label yet"} />
        <Step label="Ready to ship" value={num(t.downloaded)} color="#6D28D9" active={tab === "ready" && day === "all"} onClick={() => goTab("ready", null, "all")}
          sub="Label made · awaiting pickup" />
        <Step label="Overdue" value={num(overdue)} color={C.red} alert={overdue > 0} active={day === "overdue"}
          onClick={() => goTab("pending", "all", "overdue")} sub={overdue ? "Dispatch date passed, not shipped" : "Nothing past its dispatch date"} />
      </div>

      {/* The orders, in the Meesho panel's tabs */}
      <section id="orders-tabs" style={{ ...S.card, padding: 0, minWidth: 0, scrollMarginTop: 12 }}>
        <div role="tablist" aria-label="Order status"
          style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", borderBottom: `1px solid ${C.gray200}` }}>
          {TABS.map((x) => {
            const on = x.key === tab;
            const n = countOf(x.statuses);
            return (
              <button key={x.key} role="tab" aria-selected={on} onClick={() => setTab(x.key)}
                style={{ padding: phone ? "10px 4px" : "14px 12px", background: on ? C.orangeLight : "none", border: "none", cursor: "pointer", fontFamily: "inherit",
                  borderBottom: `3px solid ${on ? C.orange : "transparent"}`, color: on ? C.orange : C.gray600, minWidth: 0,
                  display: "flex", flexDirection: phone ? "column" : "row", alignItems: "center", justifyContent: "center", gap: phone ? 2 : 8,
                  borderTopLeftRadius: x.key === "pending" ? 14 : 0, borderTopRightRadius: x.key === "cancelled" ? 14 : 0 }}>
                <span style={{ fontWeight: on ? 900 : 700, fontSize: phone ? 12.5 : 14, ...ellipsis, maxWidth: "100%" }}>{phone ? x.short : x.label}</span>
                <span style={{ padding: "1px 8px", borderRadius: 999, fontSize: 12, fontWeight: 800, fontVariantNumeric: "tabular-nums",
                  background: on ? C.orange : C.gray100, color: on ? C.white : C.gray600 }}>{num(n)}</span>
              </button>
            );
          })}
        </div>

        <div style={{ padding: phone ? 10 : 16, display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          {tab === "pending" && (
            <div role="radiogroup" aria-label="Which pending orders"
              style={{ display: "flex", gap: 4, padding: 4, background: C.gray100, borderRadius: 12, overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
              {PENDING_VIEWS.map((v) => {
                const on = pendingView === v.key;
                return (
                  <button key={v.key} role="radio" aria-checked={on} onClick={() => setPendingView(v.key)}
                    style={{ flex: "1 0 auto", padding: "8px 12px", borderRadius: 9, border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12.5, whiteSpace: "nowrap",
                      fontWeight: on ? 900 : 700, background: on ? C.white : "transparent", color: on ? C.gray900 : C.gray600,
                      boxShadow: on ? "0 1px 3px rgba(15,23,42,.12)" : "none" }}>
                    {v.key === "accept" && autoOn ? "Will be auto-accepted" : v.label} · {num(countOf(v.statuses))}
                  </button>
                );
              })}
            </div>
          )}

          {/* Filters */}
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: phone ? "repeat(2, minmax(0, 1fr))" : layout === "medium" ? "auto minmax(0, 1fr) minmax(0, 1fr)" : "auto minmax(0, 220px) minmax(0, 180px) minmax(160px, 1fr) auto", alignItems: "center" }}>
            <div style={{ gridColumn: phone ? "1 / -1" : "auto" }}><Switch on={grouped} onChange={setGrouped} label="Group by parent SKU" /></div>
            <select value={day} onChange={(e) => setDay(e.target.value)} aria-label="Dispatch date" style={{ ...control, width: "100%", minWidth: 0, textOverflow: "ellipsis" }}>
              <option value="all">Any dispatch date</option>
              {overdue > 0 && <option value="overdue">Overdue ({overdue})</option>}
              {[...dayOptions].reverse().map((x) => <option key={x.date} value={x.date}>
                Due {x.and_earlier ? `${shortDay(x.date)} & earlier` : x.and_later ? `${shortDay(x.date)} & later` : dayName(x.date, today)}
                {!x.and_earlier && !x.and_later && ["Today", "Tomorrow", "Yesterday"].includes(dayName(x.date, today)) ? ` · ${shortDay(x.date)}` : ""} ({x.total})</option>)}
            </select>
            {d.businesses.length > 1 ? (
              <select value={biz} onChange={(e) => setBiz(e.target.value)} aria-label="Business" style={{ ...control, width: "100%", minWidth: 0, textOverflow: "ellipsis" }}>
                <option value="all">Every business</option>
                {d.businesses.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}
              </select>
            ) : <span />}
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, parent, product, sub-order, AWB…" aria-label="Search orders"
              style={{ ...control, width: "100%", gridColumn: layout === "wide" ? "auto" : "1 / -1" }} />
            {(day !== "all" || biz !== "all" || q) ? (
              <button onClick={() => { setDay("all"); setBiz("all"); setQ(""); }} style={{ ...btn("ghost", "sm"), minHeight: 38, gridColumn: layout === "wide" ? "auto" : "1 / -1" }}>Clear filters</button>
            ) : (layout === "wide" && <span />)}
          </div>

          {!rows.length ? (
            <div style={{ padding: "36px 12px", textAlign: "center", color: C.gray500, fontSize: 13.5, border: `1px dashed ${C.gray200}`, borderRadius: 12 }}>
              <div style={{ fontSize: 26, marginBottom: 6 }} aria-hidden>📭</div>
              No {tab === "pending" ? "pending" : current.label.toLowerCase()} orders{dayText}{q ? ` matching “${q}”` : ""}.
            </div>
          ) : grouped ? (
            <ParentGroups rows={rows} today={today} layout={layout} canLink={canLink} businesses={d.businesses} onLinked={load} automation={a} />
          ) : (
            <>
              <div style={{ fontSize: 12.5, color: C.gray500 }}><b style={{ color: C.gray800 }}>{num(rows.length)}</b> orders · {num(rows.reduce((n, r) => n + r.quantity, 0))} pieces</div>
              <OrderList rows={rows.slice(0, shown)} today={today} layout={layout} automation={a} />
              {rows.length > shown && (
                <button onClick={() => setShown((n) => n + PAGE * 3)} style={{ ...btn("ghost", "sm"), alignSelf: "center", minHeight: 36 }}>
                  Show more ({num(rows.length - shown)} left)</button>
              )}
            </>
          )}
        </div>
      </section>

      {/* Analysis */}
      <Panel title="Dispatch plan" subtitle="Orders by Meesho's dispatch-by date · tap a day to list its orders">
        {(d.plan_days || []).length
          ? <DispatchPlan days={d.plan_days} today={today} phone={phone} picked={day} onPick={pickDay} />
          : <div style={{ fontSize: 13, color: C.gray500 }}>No orders with a dispatch date yet.</div>}
      </Panel>

      <div style={{ display: "grid", gridTemplateColumns: layout === "wide" ? "repeat(3, minmax(0, 1fr))" : layout === "medium" ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)", gap, alignItems: "start" }}>
        <Panel title="By business" subtitle="Open orders now">
          <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed", fontVariantNumeric: "tabular-nums" }}>
            <thead><tr>
              <th style={{ ...S.th, padding: "8px 6px" }}>Business</th>
              {[["accept", "Accept"], ["to_download", "Label"], ["downloaded", "Ready"], ["overdue", "Overdue"]].map(([k, l]) =>
                <th key={k} style={{ ...S.th, padding: "8px 4px", textAlign: "right", width: 58 }}>{l}</th>)}
            </tr></thead>
            <tbody>{d.by_business.map((b) => (
              <tr key={b.business}>
                <td style={{ ...S.td, padding: "8px 6px", fontWeight: 700, ...ellipsis }} title={b.business}>{b.business}</td>
                {[b.to_accept + b.on_hold, b.to_download, b.downloaded, b.overdue].map((n, i) =>
                  <td key={i} style={{ ...S.td, padding: "8px 4px", textAlign: "right", fontWeight: n ? 800 : 400, color: i === 3 && n ? C.red : n ? C.gray900 : C.gray300 }}>{n ? num(n) : "·"}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </Panel>

        <Panel title="By courier" subtitle="Accepted orders: label to make vs ready">
          {d.by_courier.length ? (
            <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed", fontVariantNumeric: "tabular-nums" }}>
              <thead><tr><th style={{ ...S.th, padding: "8px 6px" }}>Courier</th><th style={{ ...S.th, padding: "8px 4px", textAlign: "right", width: 58 }}>Label</th>
                <th style={{ ...S.th, padding: "8px 4px", textAlign: "right", width: 58 }}>Ready</th></tr></thead>
              <tbody>{d.by_courier.map((c) => (
                <tr key={c.courier}><td style={{ ...S.td, padding: "8px 6px", ...ellipsis }} title={c.courier}>{c.courier}</td>
                  <td style={{ ...S.td, padding: "8px 4px", textAlign: "right", fontWeight: c.to_download ? 800 : 400, color: c.to_download ? C.gray900 : C.gray300 }}>{c.to_download ? num(c.to_download) : "·"}</td>
                  <td style={{ ...S.td, padding: "8px 4px", textAlign: "right" }}>{num(c.downloaded)}</td></tr>
              ))}</tbody>
            </table>
          ) : <div style={{ fontSize: 13, color: C.gray500 }}>Nothing accepted waiting to ship.</div>}
        </Panel>

        <Panel title="Top SKUs open" subtitle="Pieces still to ship, most first">
          {(d.skus || []).length ? (
            <BarList rows={d.skus.slice(0, 8).map((k) => ({ label: k.sku, value: k.quantity, color: C.orange, tooltip: `${k.sku}: ${k.quantity} pieces in ${k.orders} orders — tap to list them` }))}
              onRow={(r) => { setQ(r.label); setDay("all"); setTab(countOf(["downloaded"]) && !countOf(["to_accept", "on_hold", "to_download"]) ? "ready" : "pending"); scrollToList(); }} />
          ) : <div style={{ fontSize: 13, color: C.gray500 }}>Nothing open.</div>}
        </Panel>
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
