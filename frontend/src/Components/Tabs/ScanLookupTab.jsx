import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Alert, Badge, Button, Card, Chip, Code, Count, EmptyState, ErrorState, Facts, Grid, IconButton, List, ListRow, Loading, Modal, PageHeader,
  Stack,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Photo, ScanBox } from "../shared/ScanDesk";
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

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function Lightbox({ photos, index, onClose, onMove }) {
  useEffect(() => {
    const k = (e) => { if (e.key === "ArrowRight") onMove(1); if (e.key === "ArrowLeft") onMove(-1); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onMove]);
  const p = photos[index];
  if (!p) return null;
  return (
    <Modal title="Photo" desc={photos.length > 1 ? `${index + 1} of ${photos.length}` : undefined} size="lg" onClose={onClose}
      actions={photos.length > 1 && <><IconButton icon="back" label="Previous photo" onClick={() => onMove(-1)} /><IconButton icon="next" label="Next photo" onClick={() => onMove(1)} /></>}>
      <img src={p.url} alt="" className="ui-photo" />
    </Modal>
  );
}

function BillOfMaterials({ components, pricing }) {
  const total = components.reduce((n, c) => n + (c.line_total || 0), 0);
  const unpriced = components.some((c) => c.unit_price == null);
  return (
    <Card pad={false} title={<>Bill of materials <Count>{components.length}</Count></>}>
      <List>
        {components.map((c) => (
          <ListRow key={c.master_id} image={c.image_url || true} size={56} title={<b>{c.name}</b>} right={<b>{rupees(c.line_total)}</b>}
            sub={<>{c.quantity} × {c.unit_price != null ? rupees(c.unit_price) : "price not set"}{c.notes && <div>{c.notes}</div>}</>} />
        ))}
        <ListRow title="Item price from the master list" sub={unpriced ? "Some prices are missing" : undefined} right={<b className="ui-pieces">{rupees(total)}</b>} />
      </List>
      {pricing?.item_price != null && Math.abs(pricing.item_price - total) > 0.01 && (
        <div className="ui-pad ui-pad--line"><Alert compact tone="warn">The parent's saved item price is {rupees(pricing.item_price)}, which differs from this total.</Alert></div>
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
        if (!stop) setState({ kind: "error", message: "Network error. Couldn't search Meesho." });
      }
    })();
    return () => { stop = true; };
  }, [sku, onPhoto]);

  const found = state.data?.found_in || [];
  return (
    <Card pad={false} title="On Meesho" desc={state.kind === "done" ? (found.length ? `Listed in ${found.join(", ")}` : "Not found as this SKU") : undefined}>
      {state.kind === "loading" && <Loading>{`No parent here. Searching Meesho in every business for ${sku}…`}</Loading>}
      {state.kind === "error" && <ErrorState compact message={state.message} />}
      {state.kind === "done" && (state.data.results.length === 0 ? <EmptyState compact title={state.data.message || "No business has a Meesho account connected"} /> : (
        <List>
          {state.data.results.map((r) => {
            const st = MEESHO_STATE[r.state] || MEESHO_STATE.error;
            return (
              <React.Fragment key={r.business_id}>
                <ListRow title={<b>{r.business_name}</b>} sub={r.message} right={<Badge tone={st.tone}>{st.label}</Badge>} />
                {r.products.map((p) => (
                  <ListRow key={`${p.catalog_id}-${p.product_id}`} image={p.image_url || true} size={64} title={p.name || "—"}
                    sub={<><Code wrap>{p.sku}{p.variation ? ` ${p.variation}` : ""}</Code>{!p.exact && " (similar, not this SKU)"}<div>Catalog <Code>{p.catalog_id}</Code>{[p.catalog_name, p.category].filter(Boolean).map((x) => `, ${x}`)}</div></>}>
                    <div className="ui-chips" style={{ marginTop: 6 }}>
                      {p.price != null && <Badge>{rupees(p.price)}</Badge>}
                      {p.stock != null && <Badge tone={p.stock > 0 ? "good" : "bad"}>Stock {Number(p.stock).toLocaleString("en-IN")}</Badge>}
                      {p.status && <Badge tone={p.status === "Active" ? "good" : "neutral"}>{p.status}{p.archived_at ? `, ${p.archived_at}` : ""}</Badge>}
                    </div>
                  </ListRow>
                ))}
              </React.Fragment>
            );
          })}
        </List>
      ))}
    </Card>
  );
}

function Result({ data }) {
  const [zoom, setZoom] = useState(null);
  const { order, parent, components, photos, siblings, pricing } = data;
  // No parent here: Meesho's photo of the SKU, once the search below finds it.
  const [meeshoPhoto, setMeeshoPhoto] = useState(null);
  useEffect(() => setMeeshoPhoto(null), [data.sku]);
  const hero = parent?.image_url || photos[0]?.url || meeshoPhoto || null;
  const gallery = [...new Set([hero, ...photos.map((p) => p.url)].filter(Boolean))].map((url) => ({ url }));
  const ship = SHIP[order.ship_status] || null;
  const move = useCallback((d) => setZoom((z) => (z == null ? z : (z + d + gallery.length) % gallery.length)), [gallery.length]);

  const Enlarge = ({ url, i, size }) => <button type="button" className="ui-zoom" onClick={() => setZoom(i)} aria-label="Enlarge the photo"><Photo url={url} size={size} /></button>;
  return (
    <Stack>
      {/* Who is this — the first thing to read */}
      <Card>
        <div className="ui-hero">
          {hero ? <Enlarge url={hero} i={0} size={132} /> : <Photo size={132} />}
          <div>
            <span className="ui-label">Parent SKU</span>
            <strong className="ui-hero__name">{parent ? parent.item_id : <span className="desk-bad">No parent linked</span>}</strong>
            <div className="ui-hero__line"><Code wrap>{data.sku || "—"}</Code> <Badge tone={order.qty > 1 ? "warn" : "neutral"}>{count(order.qty, "piece")}</Badge></div>
            {order.product_name && <p className="ui-small ui-muted">{order.product_name}</p>}
            <div className="ui-chips">
              {ship && <Badge tone={ship.tone}>{ship.label}</Badge>}
              {order.scan_status && <Badge tone="info">{SCAN[order.scan_status] || order.scan_status}</Badge>}
              {order.platform && <Badge tone={order.platform}>{order.platform === "flipkart" ? "Flipkart" : "Meesho"}</Badge>}
              {!data.sku_row_found && data.sku && <Badge tone="warn">SKU not in pricing</Badge>}
            </div>
          </div>
        </div>
      </Card>

      {!parent && data.sku && <MeeshoMatches sku={data.sku} onPhoto={setMeeshoPhoto} />}

      <Grid min={360} style={{ alignItems: "start" }}>
        <Stack>
          {components.length > 0 ? <BillOfMaterials components={components} pricing={pricing} /> : (
            <Card title="Bill of materials"><EmptyState compact icon="layers" title={parent ? "Not built from the master list yet" : "No bill of materials"}>
              {parent ? "This parent's price is set by hand. Add its master items on Master pricing." : "There's no parent SKU for it."}</EmptyState></Card>
          )}
          {pricing && (
            <Card title="Price" desc={`Taken from the ${pricing.source === "parent" ? "parent SKU" : "SKU's own price"}${pricing.from_master_list ? ", built from the master list" : ""}`}>
              <Facts items={[["Item price", rupees(pricing.item_price)], ["Tax", pricing.tax_percent != null ? `${pricing.tax_percent}%` : "—"], ["Packaging", rupees(pricing.packaging_cost)], ["Final price", rupees(pricing.final_price)]]} />
            </Card>
          )}
        </Stack>
        <Stack>
          <Card title="Order">
            <Facts items={[["Order no.", order.order_id, true], ["AWB", order.awb, true], ["Courier", order.courier], ["Size", order.size], ["Payment", order.payment_type], ["Order date", order.order_date],
              ["Deliver to", [order.customer_city, order.customer_state].filter(Boolean).join(", ")], ["Business", order.business], ["Scanned", order.scan_count != null ? `${order.scan_count} times` : null]]} />
          </Card>
          {gallery.length > 0 && <Card title={<>Photos <Count>{gallery.length}</Count></>}><div className="ui-actions">{gallery.map((p, i) => <Enlarge key={p.url} url={p.url} i={i} size={84} />)}</div></Card>}
          {siblings.length > 1 && <Card title={<>Other SKUs under this parent <Count>{siblings.length}</Count></>}><div className="ui-chips">{siblings.map((s) => <Badge key={s}><Code>{s}</Code></Badge>)}</div></Card>}
        </Stack>
      </Grid>
      {zoom != null && <Lightbox photos={gallery} index={zoom} onClose={() => setZoom(null)} onMove={move} />}
    </Stack>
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
      if (my === seq.current) setState({ kind: "error", code, message: "Network error. Try again." });
    }
  }, [platform]);

  const submit = () => { const c = typed; setTyped(""); lookup(c); };
  useEffect(() => { input.current?.focus(); }, []);

  return (
    <Stack>
      <PageHeader title="Listing lookup" desc="Scan a parcel's AWB to see the listing behind it: photo, parent, bill of materials and price. Nothing is recorded."
        actions={<PlatformToggle platform={platform} onChange={setPlatform} />} />
      {camera && (
        <BarcodeScanner title="Scan AWB" hint="Point at the parcel's barcode"
          onDetected={(code) => { setCamera(false); lookup(code); }} onClose={() => setCamera(false)} />
      )}
      <Card>
        <Stack gap={12}>
          <div className="ui-lookup">
            <ScanBox ref={input} value={typed} onChange={setTyped} onSubmit={submit} busy={state.kind === "loading"} placeholder="Scan or type an AWB or order no." aria-label="Scan or type an AWB or order number" />
            <Button variant="primary" size="lg" icon="camera" onClick={() => setCamera(true)}>Scan with the camera</Button>
          </div>
          {recent.length > 0 && <div className="ui-chips"><span className="ui-small ui-muted">Recent</span>{recent.map((r) => <Chip key={r.code} onClick={() => lookup(r.code)}>{r.label}</Chip>)}</div>}
        </Stack>
      </Card>
      <div role="status" aria-live="polite">
        {state.kind === "idle" && <Card><EmptyState icon="lookup" title="Scan or type an AWB above">The listing behind it shows here.</EmptyState></Card>}
        {state.kind === "loading" && <Card><Loading>{`Looking up ${state.code}…`}</Loading></Card>}
        {state.kind === "missing" && (
          <Alert tone="bad" title="Not recognised"><Code wrap>{state.code}</Code> matches no label, order or payment here. If the label was uploaded just now, try again, or check the code and the marketplace.</Alert>
        )}
        {state.kind === "error" && <Alert tone="bad" actions={<Button size="sm" icon="refresh" onClick={() => lookup(state.code)}>Try again</Button>}>{state.message}</Alert>}
        {state.kind === "found" && <Result data={state.data} />}
      </div>
    </Stack>
  );
}
