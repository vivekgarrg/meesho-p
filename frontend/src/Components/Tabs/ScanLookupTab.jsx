import React, { useState, useEffect, useRef, useCallback } from "react";
import { Badge, Button, C, Card as UiCard, Icon, MONO, R, Spinner } from "../../ui";
import { API } from "../../lib/apiBase";
import { S } from "../../legacy";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import { PlatformToggle, useLabelPlatform } from "../shared/Platform";

/*
 * Listing lookup — scan an AWB (or type an order number) and see the listing
 * behind it: photo, parent SKU and SKU, the bill of materials (every master item
 * that goes into it, with its photo, quantity and price), prices, the other
 * SKUs under the same parent, and where the order stands.
 *
 * It only reads — a lookup is not a scan and records nothing on the desk.
 * One column on a phone, photo + details side by side on a wide screen.
 */

const rupees = (n) => (n == null ? "—" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const SHIP = {
  SHIPPED:     { label: "Shipped", tone: "good" },
  NOT_SHIPPED: { label: "Not shipped yet", tone: "warn" },
  CANCELLED:   { label: "Cancelled", tone: "bad" },
  UNKNOWN:     { label: "No marketplace status yet", tone: "neutral" },
  RETURNED:    { label: "Returned (RTO)", tone: "brand" },
};
const SCAN = { SCANNED: "Scanned", PACKED: "Packed", DISPATCHED: "Dispatched", ON_HOLD: "On hold", ISSUE: "Problem", CANCELLED: "Cancelled" };

function Picture({ url, size = 64, radius = 10, onClick }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const fluid = typeof size === "string";
  const box = {
    width: size, height: fluid ? "auto" : size, aspectRatio: fluid ? "1 / 1" : undefined, borderRadius: radius, flexShrink: 0, overflow: "hidden", background: C.subtle,
    border: `1px solid ${C.line}`, display: "flex", alignItems: "center", justifyContent: "center",
    color: C.faint, fontSize: fluid ? 24 : Math.max(14, size * 0.38), padding: 0, cursor: onClick && url && !broken ? "zoom-in" : "default",
  };
  const body = !url || broken ? <Icon name="inventory" size={18} />
    : <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />;
  return onClick && url && !broken
    ? <button type="button" onClick={onClick} aria-label="Enlarge photo" className="sl-btn" style={box}>{body}</button>
    : <div style={box}>{body}</div>;
}

function Card({ title, right, children, pad = 16 }) {
  return (
    <UiCard pad={false}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "12px 16px", borderBottom: `1px solid ${C.sunken}`, background: C.subtle }}>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.ink }}>{title}</h2>
        {right}
      </div>
      <div style={{ padding: pad }}>{children}</div>
    </UiCard>
  );
}

function Fact({ label, value, mono }) {
  if (value == null || value === "") return null;
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: C.muted }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 600, color: C.ink, wordBreak: "break-word", fontFamily: mono ? MONO : "inherit" }}>{value}</div>
    </div>
  );
}

function Lightbox({ photos, index, onClose, onMove }) {
  useEffect(() => {
    const k = (e) => { if (e.key === "Escape") onClose(); if (e.key === "ArrowRight") onMove(1); if (e.key === "ArrowLeft") onMove(-1); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, onMove]);
  const p = photos[index];
  if (!p) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label="Photo" onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 4000, background: "rgba(0,0,0,.88)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <img src={p.url} alt="" style={{ maxWidth: "100%", maxHeight: "86vh", objectFit: "contain", borderRadius: R.md }} onClick={(e) => e.stopPropagation()} />
      <div style={{ position: "absolute", top: 12, right: 12, display: "flex", gap: 8 }} onClick={(e) => e.stopPropagation()}>
        {photos.length > 1 && <>
          <Button className="sl-btn" onClick={() => onMove(-1)}  aria-label="Previous photo">←</Button>
          <Button className="sl-btn" onClick={() => onMove(1)}  aria-label="Next photo">→</Button>
        </>}
        <Button className="sl-btn" onClick={onClose} variant="primary">Close</Button>
      </div>
    </div>
  );
}

function BillOfMaterials({ components, pricing }) {
  const total = components.reduce((n, c) => n + (c.line_total || 0), 0);
  const unpriced = components.some((c) => c.unit_price == null);
  return (
    <Card title="Bill of materials" right={<span style={{ fontSize: 13, fontWeight: 600, color: C.muted }}>{components.length} item{components.length === 1 ? "" : "s"}</span>} pad={0}>
      {components.map((c, idx) => (
        <div key={c.master_id} style={{ display: "flex", gap: 12, alignItems: "center", padding: "12px 16px", borderTop: idx ? `1px solid ${C.sunken}` : "none" }}>
          <Picture url={c.image_url} size={56} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 600, color: C.ink, overflow: "hidden", textOverflow: "ellipsis" }}>{c.name}</div>
            <div style={{ fontSize: 13, color: C.ink2, marginTop: 2 }}>
              <b style={{ color: C.brand }}>{c.quantity}×</b> {c.unit_price != null ? `${rupees(c.unit_price)} each` : "price not set"}
            </div>
            {c.notes && <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{c.notes}</div>}
          </div>
          <div style={{ fontWeight: 700, fontSize: 16, color: C.ink, whiteSpace: "nowrap" }}>{rupees(c.line_total)}</div>
        </div>
      ))}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "12px 16px", borderTop: `2px solid ${C.line}`, background: C.subtle }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>Item price from master list{unpriced ? " (some prices missing)" : ""}</span>
        <span style={{ fontWeight: 700, fontSize: 20, color: C.ink }}>{rupees(total)}</span>
      </div>
      {pricing?.item_price != null && Math.abs(pricing.item_price - total) > 0.01 && (
        <div style={{ padding: "8px 16px", fontSize: 13, color: C.warn, background: C.warnSoft }}>
          The parent's saved item price is {rupees(pricing.item_price)} — it differs from this total.
        </div>
      )}
    </Card>
  );
}


/*
 * No parent SKU here: look the SKU up on Meesho, in every business at once
 * (their saved sessions), and show where it is listed — photo, name, catalog,
 * price, stock and status. Read-only.
 */
const MEESHO_STATE = {
  found: { label: "Listed", tone: "good" },
  similar: { label: "Similar only", tone: "warn" },
  none: { label: "Not listed", tone: "neutral" },
  no_session: { label: "Needs login", tone: "bad" },
  error: { label: "Couldn't check", tone: "bad" },
};

function MeeshoMatches({ sku, onPhoto }) {
  const [state, setState] = useState({ kind: "loading" });
  useEffect(() => {
    let stop = false;
    setState({ kind: "loading" });
    (async () => {
      try {
        const res = await fetch(`${API}/order-scan/meesho-search/?${new URLSearchParams({ sku })}`);
        const data = await res.json().catch(() => ({}));
        if (stop) return;
        if (!res.ok) { setState({ kind: "error", message: data.error || "Couldn't search Meesho." }); return; }
        setState({ kind: "done", data });
        const hit = data.results?.flatMap((r) => r.products || []).find((p) => p.exact && p.image_url);
        if (hit) onPhoto?.(hit.image_url);
      } catch {
        if (!stop) setState({ kind: "error", message: "Network error — couldn't search Meesho." });
      }
    })();
    return () => { stop = true; };
  }, [sku, onPhoto]);

  const found = state.data?.found_in || [];
  return (
    <Card title="On Meesho"
      right={state.kind === "done" && (
        <span style={{ fontSize: 13, fontWeight: 600, color: found.length ? C.good : C.muted }}>
          {found.length ? `Listed in ${found.join(", ")}` : "Not found as this SKU"}
        </span>
      )} pad={0}>
      {state.kind === "loading" && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", padding: 16, color: C.ink2, fontWeight: 600, fontSize: 13 }}>
          <Spinner size={18} /> No parent here — searching Meesho in every business for {sku}…
        </div>
      )}
      {state.kind === "error" && <div style={{ padding: 16, color: C.bad, fontWeight: 600, fontSize: 13 }}>{state.message}</div>}
      {state.kind === "done" && state.data.results.length === 0 && (
        <div style={{ padding: 16, color: C.ink2, fontSize: 13 }}>{state.data.message || "No business has a Meesho account connected."}</div>
      )}
      {state.kind === "done" && state.data.results.map((r, idx) => {
        const st = MEESHO_STATE[r.state] || MEESHO_STATE.error;
        return (
          <div key={r.business_id} style={{ padding: "12px 16px", borderTop: idx ? `1px solid ${C.sunken}` : "none" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: r.products.length ? 10 : 0 }}>
              <span style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>{r.business_name}</span>
              <Badge tone={st.tone}>{st.label}</Badge>
            </div>
            {r.message && <div style={{ fontSize: 13, color: C.ink2 }}>{r.message}</div>}
            {r.products.map((p) => (
              <div key={`${p.catalog_id}-${p.product_id}`} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "8px 0",
                opacity: p.exact ? 1 : 0.75 }}>
                <Picture url={p.image_url} size={64} />
                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: C.ink, lineHeight: 1.3 }}>{p.name || "—"}</div>
                  <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: C.ink2, wordBreak: "break-all" }}>
                    {p.sku}{p.variation ? ` · ${p.variation}` : ""}{!p.exact && <span style={{ color: C.warn }}> · similar, not this SKU</span>}
                  </div>
                  <div style={{ fontSize: 13, color: C.ink2 }}>
                    Catalog <b style={{ fontFamily: MONO }}>{p.catalog_id}</b>{p.catalog_name ? ` · ${p.catalog_name}` : ""}{p.category ? ` · ${p.category}` : ""}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
                    {p.price != null && <Badge tone="info">{rupees(p.price)}</Badge>}
                    {p.stock != null && <Badge tone={p.stock > 0 ? "good" : "bad"}>Stock {Number(p.stock).toLocaleString("en-IN")}</Badge>}
                    {p.status && <Badge tone={p.status === "Active" ? "good" : "neutral"}>{p.status}{p.archived_at ? ` · ${p.archived_at}` : ""}</Badge>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </Card>
  );
}

function Result({ data, onSku }) {
  const [zoom, setZoom] = useState(null);
  const { order, parent, components, photos, siblings, pricing } = data;
  // No parent here: Meesho's photo of the SKU, once the search below finds it.
  const [meeshoPhoto, setMeeshoPhoto] = useState(null);
  useEffect(() => setMeeshoPhoto(null), [data.sku]);
  const hero = parent?.image_url || photos[0]?.url || meeshoPhoto || null;
  const gallery = [...new Set([hero, ...photos.map((p) => p.url)].filter(Boolean))].map((url) => ({ url }));
  const ship = SHIP[order.ship_status] || null;
  const move = useCallback((d) => setZoom((z) => (z == null ? z : (z + d + gallery.length) % gallery.length)), [gallery.length]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Who is this — the first thing to read */}
      <UiCard style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
        <Picture url={hero} size={132} radius={14} onClick={gallery.length ? () => setZoom(0) : undefined} />
        <div style={{ flex: "1 1 240px", minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.muted }}>Parent SKU</div>
            <div style={{ fontSize: 24, fontWeight: 700, color: C.ink, lineHeight: 1.2, wordBreak: "break-word" }}>
              {parent ? parent.item_id : <span style={{ color: C.bad }}>No parent linked</span>}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.muted }}>SKU</div>
            <div style={{ fontFamily: MONO, fontSize: 16, fontWeight: 600, color: C.ink, wordBreak: "break-all" }}>
              {data.sku || "—"} <span style={{ color: C.brand }}>×{order.qty}</span>
            </div>
          </div>
          {order.product_name && <div style={{ fontSize: 13, color: C.ink2 }}>{order.product_name}</div>}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {ship && <Badge tone={ship.tone}>{ship.label}</Badge>}
            {order.scan_status && <Badge tone="info">{SCAN[order.scan_status] || order.scan_status}</Badge>}
            {order.platform && <Badge>{order.platform === "flipkart" ? "Flipkart" : "Meesho"}</Badge>}
            {!data.sku_row_found && data.sku && <Badge tone="warn">SKU not in pricing</Badge>}
          </div>
        </div>
      </UiCard>

      {!parent && data.sku && <MeeshoMatches sku={data.sku} onPhoto={setMeeshoPhoto} />}

      {/* Details — one column on a phone, two when there is room */}
      <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))", alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
          {components.length > 0
            ? <BillOfMaterials components={components} pricing={pricing} />
            : <Card title="Bill of materials">
                <div style={{ fontSize: 14, color: C.ink2, lineHeight: 1.5 }}>
                  {parent ? "This parent isn't built from the master list yet — its price is set by hand. Add its master items on Master Pricing." : "No parent SKU, so there is no bill of materials."}
                </div>
              </Card>}
          {pricing && (
            <Card title="Price">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 14 }}>
                <Fact label="Item price" value={rupees(pricing.item_price)} />
                <Fact label="Tax" value={pricing.tax_percent != null ? `${pricing.tax_percent}%` : "—"} />
                <Fact label="Packaging" value={rupees(pricing.packaging_cost)} />
                <Fact label="Final price" value={rupees(pricing.final_price)} />
              </div>
              <div style={{ fontSize: 13, color: C.muted, marginTop: 10 }}>
                Taken from the {pricing.source === "parent" ? "parent SKU" : "SKU's own price"}{pricing.from_master_list ? ", built from the master list" : ""}.
              </div>
            </Card>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
          <Card title="Order">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 14 }}>
              <Fact label="Order no" value={order.order_id} mono />
              <Fact label="AWB" value={order.awb} mono />
              <Fact label="Courier" value={order.courier} />
              <Fact label="Size" value={order.size} />
              <Fact label="Payment" value={order.payment_type} />
              <Fact label="Order date" value={order.order_date} />
              <Fact label="Deliver to" value={[order.customer_city, order.customer_state].filter(Boolean).join(", ")} />
              <Fact label="Business" value={order.business} />
              {order.scan_count != null && <Fact label="Scanned" value={`${order.scan_count}×`} />}
            </div>
          </Card>

          {gallery.length > 0 && (
            <Card title="Photos" right={<span style={{ fontSize: 13, fontWeight: 600, color: C.muted }}>{gallery.length}</span>}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(84px, 1fr))", gap: 8 }}>
                {gallery.map((p, i) => <Picture key={p.url} url={p.url} size="100%" radius={10} onClick={() => setZoom(i)} />)}
              </div>
            </Card>
          )}

          {siblings.length > 1 && (
            <Card title="Other SKUs under this parent" right={<span style={{ fontSize: 13, fontWeight: 600, color: C.muted }}>{siblings.length}</span>}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {siblings.map((s) => (
                  <Badge key={s}>{s}</Badge>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>
      {zoom != null && <Lightbox photos={gallery} index={zoom} onClose={() => setZoom(null)} onMove={move} />}
    </div>
  );
}

export function ScanLookupTab() {
  const [platform, setPlatform] = useLabelPlatform();
  const [typed, setTyped] = useState("");
  const [camera, setCamera] = useState(false);
  const [state, setState] = useState({ kind: "idle" });   // idle | loading | found | missing | error
  const [recent, setRecent] = useState([]);
  const input = useRef(null);
  const seq = useRef(0);

  const lookup = useCallback(async (raw) => {
    const code = (raw ?? "").trim();
    if (!code) return;
    const my = ++seq.current;
    setState({ kind: "loading", code });
    try {
      const res = await fetch(`${API}/order-scan/lookup/?${new URLSearchParams({ code, platform })}`);
      const data = await res.json().catch(() => ({}));
      if (my !== seq.current) return;
      if (!res.ok) { setState({ kind: "error", code, message: data.error || "Couldn't look that up." }); return; }
      if (!data.found) { setState({ kind: "missing", code }); navigator.vibrate?.([120, 80, 120]); return; }
      setState({ kind: "found", code, data });
      setRecent((r) => [{ code, label: data.parent?.item_id || data.sku || code }, ...r.filter((x) => x.code !== code)].slice(0, 6));
      window.scrollTo?.({ top: 0, behavior: "smooth" });
    } catch {
      if (my === seq.current) setState({ kind: "error", code, message: "Network error — try again." });
    }
  }, [platform]);

  const submit = () => { const c = typed; setTyped(""); lookup(c); };
  useEffect(() => { input.current?.focus(); }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 1100, margin: "0 auto", paddingBottom: 24 }}>
      <style>{`.sl-btn:focus-visible, .sl-in:focus-visible { outline: 3px solid #2563EB; outline-offset: 2px; }`}</style>
      {camera && (
        <BarcodeScanner title="Scan AWB" hint="Point at the parcel's barcode"
          onDetected={(code) => { setCamera(false); lookup(code); }} onClose={() => setCamera(false)} />
      )}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 600, color: C.ink, margin: 0 }}>Listing lookup</h1>
          <p style={{ fontSize: 13, color: C.muted, marginTop: 3 }}>Scan a parcel's AWB to see the listing behind it — photo, parent, bill of materials and price.</p>
        </div>
        <PlatformToggle platform={platform} onChange={setPlatform} />
      </div>

      <UiCard style={{ display: "flex", flexDirection: "column", gap: 10, position: "sticky", top: 8, zIndex: 5 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <div style={{ position: "relative", flex: "1 1 240px", minWidth: 0 }}>
            <Icon name="scan" size={24} style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: C.brand }} />
            <input ref={input} value={typed} onChange={(e) => setTyped(e.target.value)} className="sl-in"
              onKeyDown={(e) => { if (e.key === "Enter") submit(); }} enterKeyHint="search"
              placeholder="Scan or type AWB / order no…" aria-label="Scan or type an AWB or order number"
              autoComplete="off" spellCheck={false}
              style={{ ...S.inp, width: "100%", boxSizing: "border-box", minHeight: 52, fontSize: 20, fontFamily: MONO, fontWeight: 600, padding: "12px 14px 12px 48px", background: C.brandSoft, borderColor: C.brandLine }} />
          </div>
          <Button onClick={() => setCamera(true)} className="sl-btn" variant="primary" size="lg" style={{ flex: "1 1 150px" }}>
            <Icon name="scan" size={24} style={{ verticalAlign: "-6px" }} />&nbsp;Scan with camera
          </Button>
        </div>
        {recent.length > 0 && (
          <div style={{ display: "flex", gap: 6, alignItems: "center", overflowX: "auto" }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: C.muted, flexShrink: 0 }}>Recent:</span>
            {recent.map((r) => (
              <button key={r.code} onClick={() => lookup(r.code)} className="sl-btn"
                style={{ flexShrink: 0, padding: "6px 12px", borderRadius: R.full, border: `1px solid ${C.line}`, background: C.surface, fontSize: 13, fontWeight: 600, color: C.ink2, cursor: "pointer" }}>
                {r.label}
              </button>
            ))}
          </div>
        )}
      </UiCard>

      <div role="status" aria-live="polite">
        {state.kind === "idle" && (
          <UiCard style={{ textAlign: "center", padding: 40, color: C.muted, fontSize: 14, lineHeight: 1.6 }}>
            <Icon name="inventory" size={28} style={{ marginInline: "auto" }} />
            Scan or type an AWB above.<br />Nothing is recorded — this only looks the parcel up.
          </UiCard>
        )}
        {state.kind === "loading" && (
          <div style={{ display: "flex", justifyContent: "center", gap: 10, alignItems: "center", padding: 40, color: C.ink2, fontWeight: 600 }}>
            <Spinner size={22} /> Looking up {state.code}…
          </div>
        )}
        {state.kind === "missing" && (
          <UiCard tone="bad">
            <div style={{ fontSize: 20, fontWeight: 700, color: C.bad }}>Not recognised</div>
            <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 16, margin: "6px 0", wordBreak: "break-all" }}>{state.code}</div>
            <div style={{ fontSize: 14, color: C.ink2, lineHeight: 1.5 }}>No label, order or payment in the system matches this code. If the label was uploaded just now, try again — or check the code.</div>
          </UiCard>
        )}
        {state.kind === "error" && (
          <UiCard tone="bad" style={{ color: C.bad, fontWeight: 600 }}>{state.message}</UiCard>
        )}
        {state.kind === "found" && <Result data={state.data} />}
      </div>
    </div>
  );
}
