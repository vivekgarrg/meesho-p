import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, Button, Card, Code, Columns, Count, EmptyState, ErrorState, Facts, Field, FilterChips, IconButton, Input, List, ListRow,
  Loading, PageHeader, SearchInput, SectionTitle, Skeleton, Stack, Step, Tabs, Thumb, Toolbar, num, toast as showToast,
} from "../../ui";
import "./listinghub.css";
import { API } from "../../lib/apiBase";
import { useNavigate, useSearchParams } from "react-router-dom";

/**
 * Listing Hub — one place for listing managers to list a product anywhere.
 *
 * Search a product (parent) or any SKU id → see its photos (download one or
 * all), the price to list at (recommended from cost + fees + returns, or the
 * price someone has set), every detail typed into its earlier Meesho /
 * Flipkart listing sheets (each with a copy button), its SKU ids, and its past
 * listings — with buttons that open Bulk Listing ready for this product.
 * Backend: meesho_app/listing_hub.py.
 */

const GUIDE_KEY = "listingHub.guideHidden";
const TARGET_KEY = "listingHub.target";
const PLATFORMS = [
  { key: "meesho", label: "Meesho" },
  { key: "flipkart", label: "Flipkart" },
];

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const rupees = (v) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")}`);
const safeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const safeSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

// ── small building blocks ────────────────────────────────────────────────────

const toast = (text, ok = true) => showToast(text, ok ? "good" : "bad");
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

async function copyText(text, what = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(what);
  } catch {
    toast("Couldn't copy. Select the text and copy it by hand.", false);
  }
}

async function download(url, fallbackName) {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      toast(d.error || `Download failed (${res.status}).`, false);
      return null;
    }
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const name = (cd.match(/filename="([^"]+)"/) || [])[1] || fallbackName;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return res;
  } catch {
    toast("The download failed. Check your connection.", false);
    return null;
  }
}

/** Copies text: a small button with a label, or just the icon when there's none. */
const CopyBtn = ({ text, label, what }) => (label
  ? <Button size="sm" icon="copy" onClick={() => copyText(text, what)}>{label}</Button>
  : <IconButton size="sm" icon="copy" label={`Copy: ${String(what).replace(/ copied$/, "")}`} onClick={() => copyText(text, what)} />);

const PlatformBadge = ({ platform, children }) => <Badge tone={platform}>{children}</Badge>;

// ── the how-to guide ─────────────────────────────────────────────────────────

const STEPS = [
  { title: "Find the product",
    text: "Type the product (parent) name or any SKU id in the search box. Brand-new product not there? Ask an admin to add it in SKU pricing first, with its cost price and a photo." },
  { title: "Get the photos",
    text: "Open Photos. Download all as one ZIP, or one by one. No photos yet? Upload them in SKU pricing, or with the Quadrant cropper, and they show up here." },
  { title: "Decide the price",
    text: "Open Price. Use the price marked “List at”: the one an admin set, or else the recommended one, worked out from cost, Meesho/Flipkart fees and how often this product comes back. Don't list below the break-even price." },
  { title: "Copy the details",
    text: "Open Saved listings. Every Meesho / Flipkart sheet and extension template saved for this product is there, with its HSN, weight, material, MRP and description, each with a copy button. Fix anything marked in red before reusing it." },
  { title: "Create the listing",
    text: "Press “Create Meesho listing” or “Create Flipkart listing”. Bulk listing opens with this product already chosen. “Start from this” copies the previous sheet so only the new SKU ids need checking. Generate the sheet and upload it on the marketplace panel." },
  { title: "After it goes live",
    text: "New SKU ids join this product automatically once the listing is approved. Search the product again to check its SKU ids, and give the admin the new SKU ids if anything looks missing." },
];

function Guide({ onHide }) {
  return (
    <Card title="How to list a product" desc="Six steps, in order, for every new listing." actions={<Button size="sm" onClick={onHide}>Hide</Button>}>
      <div className="hub-steps">{STEPS.map((x, i) => <Step key={x.title} n={i + 1} title={x.title}><p className="ui-small">{x.text}</p></Step>)}</div>
    </Card>
  );
}

// ── search & results ─────────────────────────────────────────────────────────

const NO_SHEET = "No listing sheet yet";

function ProductCard({ p, onOpen }) {
  const listed = PLATFORMS.filter((pl) => p.listed_on.includes(pl.key));
  return (
    <button type="button" className={`hub-product${p.paused ? " is-paused" : ""}`} onClick={() => onOpen(p.item_id)}>
      <span className="hub-photo"><Thumb src={p.image_url} size="100%" /></span>
      <span className="hub-product__text">
        <b>{p.item_id}</b>
        {p.matched_sku && <small>Matches SKU {p.matched_sku}</small>}
        <small>{[plural(p.sku_count, "SKU"), p.photo_count ? plural(p.photo_count, "photo") : null, p.saved_prices?.meesho ? rupees(p.saved_prices.meesho) : null].filter(Boolean).join(", ")}</small>
        <span className="ui-tags">
          {p.paused && <Badge tone="warn">Paused</Badge>}
          {!p.priced && <Badge tone="bad">No cost price</Badge>}
          {listed.map((pl) => <PlatformBadge key={pl.key} platform={pl.key}>{pl.label}</PlatformBadge>)}
        </span>
      </span>
    </button>
  );
}

/**
 * Admins: saved listings no product claims yet, each with its best-guess
 * products. `forItem` ranks them for one product and links straight to it.
 */
function LinkPanel({ forItem, onClose, onLinked }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(null);
  const [picking, setPicking] = useState({});   // object key -> typed product name
  const [options, setOptions] = useState({});   // object key -> search results

  const load = useCallback(() => {
    const q = forItem ? `?${new URLSearchParams({ for: forItem })}` : "";
    fetch(`${API}/listing-hub/unlinked/${q}`).then((r) => r.json()).then((d) => setRows(d.results || [])).catch(() => setRows([]));
  }, [forItem]);
  useEffect(() => { load(); }, [load]);

  const link = async (row, item) => {
    setBusy(`${row.kind}-${row.object_id}`);
    try {
      const res = await fetch(`${API}/listing-hub/link/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: row.kind, object_id: row.object_id, id: item }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(d.error || "Couldn't link it.", false); return; }
      toast(`Linked to ${d.linked}`);
      setRows((rs) => rs.filter((r) => !(r.kind === row.kind && r.object_id === row.object_id)));
      onLinked?.();
    } finally {
      setBusy(null);
    }
  };
  const search = async (key, text) => {
    setPicking((p) => ({ ...p, [key]: text }));
    if (text.trim().length < 2) { setOptions((o) => ({ ...o, [key]: [] })); return; }
    const d = await fetch(`${API}/listing-hub/search/?${new URLSearchParams({ q: text })}`).then((r) => r.json()).catch(() => ({}));
    setOptions((o) => ({ ...o, [key]: (d.results || []).slice(0, 6).map((x) => x.item_id) }));
  };

  return (
    <Card pad={false} title={forItem ? `Link a saved listing to ${forItem}` : "Listings not linked to a product"} actions={<Button size="sm" onClick={onClose}>Close</Button>}
      desc="These sheets and extension templates don't say which product they're for, so they don't show on any product. Link each one to its product.">
      {rows == null ? <Loading /> : rows.length === 0 ? <EmptyState compact icon="checkCircle" title="Every saved listing is linked to a product" /> : (
        <List>
          {rows.map((r) => {
            const key = `${r.kind}-${r.object_id}`;
            const pl = PLATFORMS.find((x) => x.key === r.platform) || PLATFORMS[0];
            const to = (item, variant) => <Button key={item} size="sm" variant={variant} disabled={busy === key} onClick={() => link(r, item)}>Link to {item}</Button>;
            return (
              <ListRow key={key} title={r.name} sub={[r.category, fmtDate(r.created_at), r.sku_ids?.length > 0 && `SKU ids: ${r.sku_ids.join(", ")}`].filter(Boolean).join(" | ")}
                right={<PlatformBadge platform={pl.key}>{r.kind === "template" ? "Extension template" : `${pl.label} sheet`}</PlatformBadge>}>
                <div className="ui-actions" style={{ marginTop: 8 }}>
                  {forItem ? to(forItem, "primary") : (
                    <>
                      {r.suggestions.map((x) => to(x.item_id, "soft"))}
                      <SearchInput size="sm" value={picking[key] || ""} onChange={(v) => search(key, v)} placeholder={r.suggestions.length ? "Or another product" : "Find its product"} style={{ width: 220 }} />
                      {(options[key] || []).map((o) => to(o))}
                    </>
                  )}
                </div>
              </ListRow>
            );
          })}
        </List>
      )}
    </Card>
  );
}

function SearchView({ onOpen }) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [paused, setPaused] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [linking, setLinking] = useState(false);
  const [tick, setTick] = useState(0);

  const params = useCallback((extra = {}) => {
    const p = new URLSearchParams({ q });
    if (category) p.set("category", category);
    if (paused) p.set("status", "paused");
    Object.entries(extra).forEach(([k, v]) => p.set(k, v));
    return p;
  }, [q, category, paused]);

  useEffect(() => {
    let off = false;
    setLoading(true);
    const t = setTimeout(() => {
      fetch(`${API}/listing-hub/search/?${params()}`)
        .then((r) => r.json())
        .then((d) => { if (!off) setData(d); })
        .catch(() => { if (!off) setData({ results: [], total: 0, error: true }); })
        .finally(() => { if (!off) setLoading(false); });
    }, 250);
    return () => { off = true; clearTimeout(t); };
  }, [params, tick]);

  const loadMore = async () => {
    setMore(true);
    try {
      const d = await fetch(`${API}/listing-hub/search/?${params({ offset: data.results.length })}`).then((r) => r.json());
      setData((cur) => ({ ...cur, results: [...cur.results, ...(d.results || [])] }));
    } finally {
      setMore(false);
    }
  };

  // With no search and no category picked, show the products grouped by the
  // category their listing sheets were saved under.
  const grouped = !q && !category && !paused;
  const groups = useMemo(() => {
    if (!grouped || !data) return [];
    const by = new Map();
    for (const c of data.categories || []) by.set(c.label, []);
    for (const p of data.results || []) {
      for (const c of (p.categories?.length ? p.categories : [NO_SHEET])) {
        if (!by.has(c)) by.set(c, []);
        by.get(c).push(p);
      }
    }
    return [...by.entries()].filter(([, items]) => items.length);
  }, [grouped, data]);

  const total = data?.total ?? 0;
  const said = paused ? `${plural(total, "paused product")}, hidden from listing managers` : q ? `${plural(total, "product")} match${total === 1 ? "es" : ""} “${q}”${category ? ` in ${category}` : ""}`
    : category ? `${plural(total, "product")} in ${category}` : `${plural(total, "product")}, by listing category`;
  const pick = (v) => { setPaused(v === " paused" && !paused); setCategory(v === " paused" ? "" : v); };

  return (
    <Stack>
      <Toolbar>
        <SearchInput autoFocus size="lg" value={q} onChange={setQ} aria-label="Search products" placeholder="Search by product or SKU id" style={{ flex: "1 1 320px", maxWidth: 560 }} />
      </Toolbar>
      <FilterChips value={paused ? " paused" : category} onChange={pick} options={[
        { value: "", label: "All" }, ...(data?.categories || []).map((c) => ({ value: c.label, label: c.label, count: c.count })),
        ...(data?.is_admin && data.paused_count > 0 ? [{ value: " paused", label: "Paused", count: data.paused_count, tone: "warn" }] : []),
      ]} />

      {data?.is_admin && data.unlinked_sheets > 0 && !linking && (
        <Alert tone="warn" actions={<Button size="sm" onClick={() => setLinking(true)}>Link them</Button>}>
          {data.unlinked_sheets === 1 ? "1 saved listing isn't" : `${data.unlinked_sheets} saved listings aren't`} linked to a product, so {data.unlinked_sheets === 1 ? "its" : "their"} details don't show anywhere.
        </Alert>
      )}
      {linking && <LinkPanel onClose={() => setLinking(false)} onLinked={() => setTick((t) => t + 1)} />}
      {data?.skus_without_parent?.length > 0 && (
        <Alert tone="warn">These SKU ids match but aren't under a product yet: <b>{data.skus_without_parent.join(", ")}</b>. Ask an admin to link them in SKU pricing.</Alert>
      )}

      {data?.error ? <ErrorState title="Couldn't load the products" onRetry={() => setTick((t) => t + 1)} /> : loading && !data ? (
        <div className="hub-grid">{Array.from({ length: 12 }, (_, i) => <Skeleton key={i} height={230} />)}</div>
      ) : (
        <>
          <p className="ui-small ui-muted" role="status">{loading ? "Searching" : said}</p>
          {!loading && data?.results?.length === 0 && <Card><EmptyState icon="search" title="Nothing found">Check the spelling, try part of the name or SKU id, or ask an admin to add the product in SKU pricing.</EmptyState></Card>}
          {grouped ? groups.map(([label, items]) => (
            <section key={label}>
              <SectionTitle count={(data.categories.find((c) => c.label === label) || {}).count ?? items.length}
                actions={label !== NO_SHEET && <Button variant="link" onClick={() => setCategory(label)}>See all</Button>}>{label}</SectionTitle>
              <div className="hub-grid">{items.slice(0, 12).map((p) => <ProductCard key={`${label}-${p.id}`} p={p} onOpen={onOpen} />)}</div>
            </section>
          )) : <div className="hub-grid">{(data?.results || []).map((p) => <ProductCard key={p.id} p={p} onOpen={onOpen} />)}</div>}
          {data && data.results.length < data.total && (
            <div style={{ textAlign: "center" }}><Button onClick={loadMore} loading={more}>Show more ({num(data.total - data.results.length)} left)</Button></div>
          )}
        </>
      )}
    </Stack>
  );
}

// ── product page sections ────────────────────────────────────────────────────

function PhotosSection({ data }) {
  const [zipBusy, setZipBusy] = useState(false);
  const [check, setCheck] = useState(null);      // { byN: {n: result}, broken } | "running"
  const id = data.parent.item_id;
  const photos = data.photos;

  // Check every link once when the photos open, so a broken one is obvious.
  const runCheck = useCallback(async () => {
    setCheck("running");
    try {
      const d = await fetch(`${API}/listing-hub/photos/check/?${new URLSearchParams({ id })}`).then((r) => r.json());
      setCheck({ byN: Object.fromEntries((d.results || []).map((r) => [r.n, r])), broken: d.broken || 0 });
    } catch {
      setCheck(null);
    }
  }, [id]);
  useEffect(() => { if (photos.length) runCheck(); }, [photos.length, runCheck]);

  if (!photos.length) {
    return (
      <Card>
        <EmptyState icon="image" title="No photos yet">Upload them for this product in SKU pricing, or with the Quadrant cropper, and they show here.{data.photo_note && <><br />{data.photo_note}</>}</EmptyState>
      </Card>
    );
  }
  const zip = async () => {
    setZipBusy(true);
    const res = await download(`${API}/listing-hub/photos.zip?${new URLSearchParams({ id })}`, `${id}-photos.zip`);
    setZipBusy(false);
    if (res) {
      const missing = Number(res.headers.get("X-Photos-Missing") || 0);
      toast(missing ? `Downloaded, but ${plural(missing, "photo")} couldn't be fetched` : "All photos downloaded", !missing);
    }
  };
  const sources = photos.reduce((m, p) => m.set(p.source, (m.get(p.source) || 0) + 1), new Map());
  const broken = check && check !== "running" ? photos.filter((p) => check.byN[p.n]?.ok === false) : [];
  const checking = check === "running";
  return (
    <Card pad={false} title={<>Photos <Count>{photos.length}</Count></>} desc={`From ${[...sources.entries()].map(([x, n]) => `${x} (${n})`).join(", ")}`}
      actions={(
        <>
          <Button size="sm" icon="refresh" onClick={runCheck} loading={checking}>Check links</Button>
          <CopyBtn text={photos.filter((p) => check?.byN?.[p.n]?.ok !== false).map((p) => p.url).join("\n")} label="Copy links" what="Photo links copied" />
          <Button size="sm" variant="primary" icon="download" onClick={zip} loading={zipBusy}>Download all</Button>
        </>
      )}>
      <Stack gap={12} style={{ padding: 18 }}>
        {data.photo_note && <Alert tone="warn">{data.photo_note}</Alert>}
        {check && !checking && (broken.length
          ? <Alert tone="bad" title={`${plural(broken.length, "photo link doesn't", "photo links don't")} open`}>They're marked below. Don't use them in a new listing. Upload those photos again in SKU pricing if they're needed.</Alert>
          : <Alert tone="good" compact>All {photos.length} photo links open.</Alert>)}
        <div className="hub-grid">
          {photos.map((p) => {
            const res = check && !checking ? check.byN[p.n] : null;
            const bad = res?.ok === false;
            return (
              <figure key={p.n} className={`hub-shot${bad ? " is-bad" : ""}`}>
                <a href={p.url} target="_blank" rel="noreferrer" className="hub-photo"><img src={p.url} alt={`${p.n}`} loading="lazy" />{bad && <Badge tone="bad">Broken</Badge>}{res && res.ok == null && <Badge>Not checked</Badge>}</a>
                <figcaption>
                  <span className="ui-small ui-muted">{p.n}. {p.source}{res && !res.ok && res.reason && <span className={bad ? "ui-bad" : undefined}> {res.reason}</span>}</span>
                  <span className="ui-actions" style={{ flexWrap: "nowrap", gap: 2 }}>
                    <IconButton size="sm" icon="download" label={`Save photo ${p.n}`} disabled={bad} onClick={() => download(`${API}/listing-hub/photo/?${new URLSearchParams({ id, n: p.n })}`, `${id}-${p.n}.jpg`)} />
                    <IconButton size="sm" icon="link" label={`Copy the link to photo ${p.n}`} onClick={() => copyText(p.url, "Photo link copied")} />
                  </span>
                </figcaption>
              </figure>
            );
          })}
        </div>
      </Stack>
    </Card>
  );
}

function PricePlatform({ platform, entry, item, onSaved, unitCost }) {
  const [price, setPrice] = useState("");
  const [mrp, setMrp] = useState("");
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState(false);
  const meta = PLATFORMS.find((p) => p.key === platform);
  const listAt = entry.saved?.price ?? entry.recommended;
  const profit = entry.saved ? entry.saved.expected_profit : entry.profit_at_recommended;
  const w = entry.working;

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/listing-hub/price/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item, platform, price, mrp }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(d.error || "Couldn't save the price.", false); return; }
      toast(`${meta.label} price saved`);
      setPrice(""); setMrp("");
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  const clear = async () => {
    await fetch(`${API}/listing-hub/price/`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item, platform }) });
    toast("Back to the recommended price");
    onSaved();
  };

  const low = price && Number(price) > 0 && entry.breakeven && Number(price) < entry.breakeven;
  return (
    <Card title={<PlatformBadge platform={platform}>{meta.label}</PlatformBadge>} actions={entry.saved ? <Badge tone="good">Price set{entry.saved.updated_by ? ` by ${entry.saved.updated_by}` : ""}</Badge> : <Badge>Recommended</Badge>}>
      <Stack gap={16}>
        <div>
          <p className="ui-small ui-muted">List at</p>
          <p className="hub-price">{rupees(listAt)} <CopyBtn text={String(Math.round(listAt))} what="Price copied" /></p>
          <p className="ui-small"><span className={profit >= 0 ? "ui-good" : "ui-bad"}>About {rupees(Math.abs(profit))} {profit < 0 ? "loss" : "profit"} an order</span>{entry.saved?.mrp ? `, MRP ${rupees(entry.saved.mrp)}` : ""}</p>
        </div>
        <Facts items={[
          ["Recommended", rupees(entry.recommended)], ["Never below", <span key="b" className="ui-bad">{rupees(entry.breakeven)}</span>],
          entry.current_selling_price != null && ["Selling today", `${rupees(entry.current_selling_price)}, ${rupees(entry.profit_at_current)} an order`],
        ].filter(Boolean)} />
        {entry.note && <Alert tone="warn">{entry.note}</Alert>}
        <div>
          <Button variant="link" onClick={() => setWhy((v) => !v)} aria-expanded={why}>{why ? "Hide the working" : "How is this worked out?"}</Button>
          {why && (
            <ul className="hub-why">
              <li>Cost of one piece (item, GST and packaging): <b>{rupees(unitCost)}</b></li>
              <li>{meta.label} pays you about <b>₹{w.payout_per_rupee} for every ₹1</b> of price{w.payout_offset ? <>, then <b>₹{Math.abs(w.payout_offset)}</b> {w.payout_offset < 0 ? "less" : "more"}</> : null} (from {num(w.fee_rows)} delivered orders)</li>
              <li>Of {num(w.orders_seen)} orders of {w.rates_from}: <b>{w.delivered_pct}%</b> delivered, <b>{w.return_pct}%</b> returned, <b>{w.rto_pct}%</b> RTO</li>
              <li>Each return costs about <b>{rupees(Math.abs(w.loss_per_return))}</b>{w.loss_per_rto ? <>, each RTO <b>{rupees(Math.abs(w.loss_per_rto))}</b></> : null}</li>
              <li>Recommended is the price that leaves <b>{rupees(entry.target_profit)}</b> an order after all that, rounded up to end in 9</li>
            </ul>
          )}
        </div>
        <form className="hub-own" onSubmit={(e) => { e.preventDefault(); if (price) save(); }}>
          <Field label="Your own price (₹)" error={low ? "Below break-even: every order would lose money on average." : undefined}><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <Field label="MRP (₹)" optional><Input inputMode="decimal" value={mrp} onChange={(e) => setMrp(e.target.value)} /></Field>
          <div className="ui-actions">
            <Button type="submit" loading={busy} disabled={!price}>Save price</Button>
            {entry.saved && <Button variant="quiet" onClick={clear}>Use recommended</Button>}
          </div>
        </form>
      </Stack>
    </Card>
  );
}

function PriceSection({ data, target, setTarget, reload }) {
  const pr = data.pricing;
  const [draft, setDraft] = useState(String(target ?? pr.default_target));
  if (!pr.priced) {
    return <Alert tone="bad" title="This product has no cost price yet">A selling price can't be worked out without it. Ask an admin to add the cost in SKU pricing. Don't list it until then.</Alert>;
  }
  const recalculate = (e) => { e.preventDefault(); const v = Number(draft); if (Number.isFinite(v) && v >= 0) setTarget(v); else toast("Enter a number", false); };
  return (
    <Stack>
      <Card>
        <form className="ui-actions" onSubmit={recalculate}>
          <label htmlFor="hub-target">Profit you want on each order (₹)</label>
          <Input id="hub-target" inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} style={{ width: 90 }} />
          <Button type="submit">Recalculate</Button>
          <span className="ui-small ui-muted">Starts at 20% of cost, {rupees(pr.default_target)}. One piece costs {rupees(pr.unit_cost)}.</span>
        </form>
      </Card>
      <div className="ui-halves">
        {PLATFORMS.map((pl) => <PricePlatform key={pl.key} platform={pl.key} entry={pr.platforms[pl.key]} item={data.parent.item_id} onSaved={reload} unitCost={pr.unit_cost} />)}
      </div>
    </Stack>
  );
}

const FieldList = ({ fields }) => (
  <dl className="hub-fields">
    {fields.map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{f.value}</dd><CopyBtn text={f.value} what={`${f.label} copied`} /></div>)}
  </dl>
);

const MATCHED = { linked: "Linked by an admin", "made for it": "Made for this product", "SKU ids": "Found by its SKU ids", "name / SKU id": "Matched by name or SKU id" };
const LEVEL = { error: "bad", warning: "warn", info: "info" };

function ListingCard({ l, goCreate, isAdmin, onUnlink, open, setOpen }) {
  const pl = PLATFORMS.find((p) => p.key === l.platform) || PLATFORMS[0];
  const asText = (fields) => fields.map((f) => `${f.label}: ${f.value}`).join("\n");
  const errors = l.issues.filter((i) => i.level === "error").length;
  return (
    <Card title={<span style={{ overflowWrap: "anywhere" }}>{l.filename}</span>}
      desc={[fmtDate(l.created_at), l.skus.length && plural(l.skus.length, "SKU"), plural(l.fields.length, "detail"), MATCHED[l.matched_by] || l.matched_by].filter(Boolean).join(", ")}
      actions={(
        <>
          {isAdmin && l.matched_by === "linked" && <Button size="sm" variant="quiet" onClick={() => onUnlink(l)}>Unlink</Button>}
          {l.kind === "template" && l.source_url && <Button size="sm" icon="open" href={l.source_url} target="_blank" rel="noreferrer">Open form</Button>}
          {l.kind === "sheet" && <Button size="sm" icon="download" onClick={() => download(`${API}/bulk-listing/batches/${l.id}/download/`, l.filename)}>Sheet</Button>}
          <CopyBtn text={asText(l.fields)} label="Copy all" what="All details copied" />
          {l.kind === "sheet" && l.platform === "meesho" && <Button size="sm" variant="soft" onClick={() => goCreate("meesho", l.id, l.filename)}>Start from this</Button>}
        </>
      )}>
      <Stack gap={12}>
        <span className="ui-tags">
          <PlatformBadge platform={pl.key}>{l.kind === "template" ? "Extension template" : `${pl.label} sheet`}</PlatformBadge>
          <Badge>{l.category_short}</Badge>
          {errors > 0 ? <Badge tone="bad">{plural(errors, "problem")}</Badge> : !l.issues.length && <Badge tone="good">No problems found</Badge>}
        </span>
        {l.issues.map((x, k) => <Alert key={k} compact tone={LEVEL[x.level] || "info"}>{x.text}</Alert>)}
        <div><Button variant="link" iconRight={open ? "up" : "down"} onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide the details" : "Show the details"}</Button></div>
        {open && (
          <>
            <FieldList fields={l.fields} />
            {l.skus.map((x) => (
              <section key={x.sku_id} className="hub-sku">
                <div className="ui-actions ui-actions--between"><Code wrap>{x.sku_id}</Code><span className={`ui-small ${x.image_count ? "ui-muted" : "ui-bad"}`}>{plural(x.image_count, "photo")}</span></div>
                {x.images.length > 0 && <div className="hub-strip">{x.images.map((u, k) => <a key={k} href={u} target="_blank" rel="noreferrer" aria-label={`Photo ${k + 1} of ${x.sku_id}`}><Thumb src={u} size={56} /></a>)}</div>}
                {x.fields.length > 0 && <FieldList fields={x.fields} />}
              </section>
            ))}
          </>
        )}
      </Stack>
    </Card>
  );
}

function ListingsSection({ data, goCreate, reload }) {
  const [openId, setOpenId] = useState(() => (data.listings[0] ? `${data.listings[0].kind}-${data.listings[0].id}` : null));
  const [cat, setCat] = useState("");
  const [linking, setLinking] = useState(false);
  const product = data.product;
  const productFields = product ? [
    ["name", "Product name", product.name], ["size", "Size", product.size], ["weight", "Weight", product.weight],
    ["hsn", "HSN code", product.hsn_code], ["description", "Description", product.description],
  ].filter(([, , v]) => v).map(([key, label, value]) => ({ key, label, value })) : [];
  const cats = [...new Set(data.listings.map((l) => l.category_short))];
  const shown = data.listings.filter((l) => !cat || l.category_short === cat);

  const unlink = async (l) => {
    const res = await fetch(`${API}/listing-hub/link/`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: l.kind, object_id: l.id, id: null }) });
    if (res.ok) { toast("Unlinked"); reload(); } else toast("Couldn't unlink it.", false);
  };

  return (
    <Stack>
      {productFields.length > 0 && (
        <Card title="Product details" actions={(
          <>
            {product.drive_link && <Button size="sm" icon="open" href={product.drive_link} target="_blank" rel="noreferrer">Drive folder</Button>}
            <CopyBtn text={productFields.map((f) => `${f.label}: ${f.value}`).join("\n")} label="Copy all" what="Product details copied" />
          </>
        )}>
          <FieldList fields={productFields} />
        </Card>
      )}
      <Toolbar right={data.is_admin && <Button size="sm" icon="link" onClick={() => setLinking((v) => !v)}>Link a saved listing</Button>}>
        {cats.length > 1 && <FilterChips value={cat} onChange={setCat} options={[{ value: "", label: "All", count: data.listings.length }, ...cats.map((c) => ({ value: c, label: c }))]} />}
      </Toolbar>
      {linking && <LinkPanel forItem={data.parent.item_id} onClose={() => setLinking(false)} onLinked={reload} />}
      {data.listings.length === 0 ? (
        <Card>
          <EmptyState icon="doc" title="No saved listings for this product yet">
            {data.is_admin ? "No bulk listing sheet or extension template is linked to it. If an older one belongs to it, press Link a saved listing." : "No bulk listing sheet or extension template is linked to it. If one should be here, ask an admin to link it."}
          </EmptyState>
        </Card>
      ) : shown.map((l) => {
        const key = `${l.kind}-${l.id}`;
        return <ListingCard key={key} l={l} goCreate={goCreate} isAdmin={data.is_admin} onUnlink={unlink} open={openId === key} setOpen={(v) => setOpenId(v ? key : null)} />;
      })}
    </Stack>
  );
}

const TASK_TONE = { APPROVED: "good", REJECTED: "bad" };

function SkuSection({ data }) {
  const skus = data.skus;
  if (!skus.length) return <Card><EmptyState icon="tag" title="No SKU ids yet">They're added when a listing of this product is approved, or by an admin in SKU pricing.</EmptyState></Card>;
  const hasTask = skus.some((x) => x.task);
  return (
    <Card pad={false} title={<>SKU ids <Count>{skus.length}</Count></>} desc={`Most sold first${hasTask ? ". Prices are from Team tasks listings" : ""}.`}
      actions={<CopyBtn text={skus.map((x) => x.sku_id).join("\n")} label="Copy all" what="SKU ids copied" />}>
      <Columns rows={skus} rowKey={(x) => x.sku_id} cols={[
        { label: "SKU id", render: (x) => <Code wrap>{x.sku_id}</Code> },
        { label: "Orders", num: true, strong: true, render: (x) => num(x.orders) },
        { label: "Last order", nowrap: true, muted: true, render: (x) => fmtDate(x.last_order) },
        ...(hasTask ? [
          { label: "Listed at", num: true, render: (x) => (x.task?.listing_price != null ? rupees(x.task.listing_price) : "—") },
          { label: "MRP", num: true, render: (x) => (x.task?.mrp != null ? rupees(x.task.mrp) : "—") },
          { label: "HSN", render: (x) => x.task?.hsn_code || "—" },
          { label: "Task", render: (x) => (x.task ? <Badge tone={TASK_TONE[x.task.status] || "warn"}>{(x.task.status || "").charAt(0) + (x.task.status || "").slice(1).toLowerCase()}</Badge> : "—") },
        ] : []),
        { label: "", num: true, width: 48, render: (x) => <CopyBtn text={x.sku_id} what="SKU id copied" /> },
      ]} />
    </Card>
  );
}

function PauseControl({ data, reload, onCancel }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (paused) => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/listing-hub/pause/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: data.parent.item_id, paused, note }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(d.error || "Couldn't change it.", false); return; }
      toast(paused ? "Paused. Listing managers won't see it now." : "Resumed. Listing managers can see it again.");
      setNote(""); reload();
    } finally {
      setBusy(false);
    }
  };
  if (!data.is_admin) return null;
  if (data.paused) {
    return (
      <Alert tone="warn" title="Paused: listing managers can't see this product" actions={<Button size="sm" loading={busy} onClick={() => send(false)}>Resume listing</Button>}>
        {[data.paused.by && `By ${data.paused.by}`, fmtDate(data.paused.at), data.paused.note && `“${data.paused.note}”`].filter(Boolean).join(", ")}
      </Alert>
    );
  }
  return (
    <Card title="Pause listing" desc="Listing managers won't see this product until you resume it.">
      <form className="ui-actions" onSubmit={(e) => { e.preventDefault(); send(true); }}>
        <Input value={note} onChange={(e) => setNote(e.target.value)} aria-label="Reason" placeholder="Reason, e.g. out of stock (optional)" style={{ flex: "1 1 240px" }} />
        <Button type="submit" variant="primary" loading={busy}>Pause</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </form>
    </Card>
  );
}

function ProductView({ item, onBack }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState("photos");
  const [target, setTarget] = useState(() => {
    const v = Number(safeGet(TARGET_KEY));
    return Number.isFinite(v) && safeGet(TARGET_KEY) ? v : null;
  });
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const [pauseOpen, setPauseOpen] = useState(false);

  useEffect(() => {
    let off = false;
    setError(null);
    const params = new URLSearchParams({ id: item });
    if (target != null) params.set("target", target);
    fetch(`${API}/listing-hub/product/?${params}`)
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `Couldn't load (${r.status})`); return d; })
      .then((d) => { if (!off) setData(d); })
      .catch((e) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [item, target, tick]);

  const reload = () => setTick((x) => x + 1);
  const saveTarget = (v) => { setTarget(v); safeSet(TARGET_KEY, String(v)); };
  const goCreate = (platform, batchId, filename) => {
    const q = new URLSearchParams({ parent: item, platform });
    if (batchId) { q.set("duplicate", batchId); if (filename) q.set("filename", filename); }
    navigate(`/bulk-listing?${q}`);
  };

  const back = <Button size="sm" icon="back" onClick={onBack}>All products</Button>;
  if (error) return <Stack><div>{back}</div><ErrorState title="Couldn't load this product" message={error} onRetry={reload} /></Stack>;
  if (!data) return <Stack><div>{back}</div><Loading /></Stack>;
  const p = data.parent;
  const listAt = data.pricing.priced ? (data.pricing.platforms.meesho.saved?.price ?? data.pricing.platforms.meesho.recommended) : null;
  const platformsListed = [...new Set(data.listings.map((l) => l.platform))];

  return (
    <Stack>
      <div className="ui-actions ui-actions--between">
        {back}
        {data.is_admin && !data.paused && !pauseOpen && <Button size="sm" icon="pause" onClick={() => setPauseOpen(true)}>Pause listing</Button>}
      </div>
      {(data.paused || pauseOpen) && <PauseControl data={data} onCancel={() => setPauseOpen(false)} reload={() => { setPauseOpen(false); reload(); }} />}

      <Card>
        <div className="hub-head">
          <Thumb src={p.image_url} size={96} />
          <div className="hub-head__text">
            <h2>{p.item_id} <CopyBtn text={p.item_id} what="Product name copied" /></h2>
            {data.product?.name && data.product.name !== p.item_id && <p className="ui-small ui-muted">{data.product.name}</p>}
            <span className="ui-tags">
              {listAt != null ? <Badge tone="good">List on Meesho at {rupees(listAt)}</Badge> : !data.pricing.priced && <Badge tone="bad">No cost price, don't list yet</Badge>}
              {data.issue_count > 0 && <Badge tone="bad">{plural(data.issue_count, "listing problem")}</Badge>}
              {PLATFORMS.map((pl) => platformsListed.includes(pl.key) && <PlatformBadge key={pl.key} platform={pl.key}>On {pl.label}</PlatformBadge>)}
              {(data.categories || []).map((c) => <Badge key={c}>{c}</Badge>)}
            </span>
          </div>
          <div className="ui-actions">
            <Button variant="primary" onClick={() => goCreate("meesho")} disabled={!data.pricing.priced}>Create Meesho listing</Button>
            <Button onClick={() => goCreate("flipkart")} disabled={!data.pricing.priced}>Create Flipkart listing</Button>
          </div>
        </div>
      </Card>

      <Tabs value={tab} onChange={setTab} tabs={[
        { key: "photos", label: "Photos", icon: "image", count: data.photos.length }, { key: "price", label: "Price", icon: "rupee" },
        { key: "listings", label: "Saved listings", icon: "doc", count: data.listings.length }, { key: "skus", label: "SKU ids", icon: "tag", count: data.skus.length },
      ]} />
      {tab === "photos" && <PhotosSection data={data} />}
      {tab === "price" && <PriceSection data={data} target={target} setTarget={saveTarget} reload={reload} />}
      {tab === "listings" && <ListingsSection data={data} goCreate={goCreate} reload={reload} />}
      {tab === "skus" && <SkuSection data={data} />}
    </Stack>
  );
}

// ── the page ─────────────────────────────────────────────────────────────────

export function ListingHubTab() {
  const [params, setParams] = useSearchParams();
  const item = params.get("product");
  // Shown on the search screen until dismissed; on a product page only when asked for.
  const [guide, setGuide] = useState(() => safeGet(GUIDE_KEY) !== "1" && !params.get("product"));

  const hideGuide = () => { setGuide(false); safeSet(GUIDE_KEY, "1"); };
  const open = (id) => { setParams({ product: id }); setGuide(false); window.scrollTo?.(0, 0); };
  const back = () => setParams({});

  return (
    <Stack>
      <PageHeader title="Listing hub" desc="Everything you need to list a product on Meesho or Flipkart: photos, the price to list at, details from earlier listings, and SKU ids."
        actions={!guide && <Button icon="help" onClick={() => setGuide(true)}>How to use</Button>} />
      {guide && <Guide onHide={hideGuide} />}
      {item ? <ProductView key={item} item={item} onBack={back} /> : <SearchView onOpen={open} />}
    </Stack>
  );
}
