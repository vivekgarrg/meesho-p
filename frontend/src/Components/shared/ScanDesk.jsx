import React, { useCallback, useEffect, useState } from "react";
import {
  Alert, Badge, Button, C, Card, Checkbox, Code, Icon, IconButton, Meter, Modal, Select, Spinner, Stack, StatusDot, Thumb, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import "./scandesk.css";

/*
 * The scanning desks (Order scan, Meesho linking, Return scan, Listing lookup)
 * are built from these, so a packer meets the same screen everywhere:
 *   PhoneDesk       a phone's full screen: title bar, notices, list, big button within thumb reach
 *   ScanBox         where a code is scanned or typed — it keeps the cursor
 *   ScanResult      the last scan, in one fixed panel that never jumps
 *   DeskProgress    "39 of 97 packed", its bar, and what is left
 *   CourierCards    one card per courier; press one to see only its parcels
 *   Parcel, ParcelGrid   one parcel: photo, SKU, units, courier, codes
 *   DeskBusinesses  which businesses the desk counts together
 */

export const fmtDay = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : "");
export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

// ── Couriers ─────────────────────────────────────────────────────────────────

export const cleanCourier = (c) => (c || "").split(/\s+/).filter(Boolean).join(" ") || "No courier on label";

/** The courier's own colour (Valmo blue, Delhivery red, XpressBees orange…), so a bag is recognised before its name is read. */
export function courierColor(name) {
  const n = (name || "").toLowerCase();
  if (n.includes("valmo")) return "#2563EB";
  if (n.includes("ekart")) return "#0891B2";
  if (/delhivery|delivery/.test(n)) return "#C81E3A";
  if (n.includes("xpress")) return "#D97706";
  if (n.includes("shadowfax")) return "#0D9488";
  return C.faint;
}

export const Courier = ({ name, children }) => (
  <span className="desk-courier"><i style={{ background: courierColor(name) }} aria-hidden />{children || cleanCourier(name)}</span>
);

/**
 * Couriers as cards — couriers [{ courier, value, unit, done, total, left, lines? }].
 * `value`/`unit` is the big number ("26 packed"); `left` what remains; `lines` smaller remarks (strings or nodes).
 */
export function CourierCards({ couriers, active, onPick, leftWord = "left to pack", doneWord = "All packed", min = 190 }) {
  if (!couriers?.length) return null;
  return (
    <div className="desk-couriers" style={{ "--min": `${min}px` }}>
      {couriers.map((c) => {
        const on = active === c.courier;
        const pct = c.total ? (100 * c.done) / c.total : 0;
        return (
          <button key={c.courier} type="button" className={`desk-card${on ? " is-on" : ""}`} aria-pressed={on} onClick={() => onPick(on ? null : c.courier)}
            aria-label={`${c.courier}: ${c.value} ${c.unit}${c.total == null ? "" : `, ${c.left ? `${c.left} ${leftWord}` : doneWord}`}`}>
            <Courier name={c.courier} />
            <span className="desk-card__big"><b>{num(c.value)}</b> {c.unit}</span>
            {c.total != null && <Meter value={pct} tone={c.left ? "brand" : "good"} height={5} />}
            {c.total != null && <span className={c.left ? "desk-card__left" : "desk-card__done"}>{c.left ? `${num(c.left)} ${leftWord}` : c.total ? doneWord : "None left"}</span>}
            {c.lines?.filter(Boolean).map((l, i) => <span key={i} className="desk-card__line">{l}</span>)}
          </button>
        );
      })}
    </div>
  );
}

// ── Scanning ─────────────────────────────────────────────────────────────────

/** The box a scanner types into. Enter sends it. */
export const ScanBox = React.forwardRef(function ScanBox({ value, onChange, onSubmit, action, busy, small, ...rest }, ref) {
  return (
    <form className={`desk-scan${small ? " desk-scan--sm" : ""}`} onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }}>
      <span className="desk-scan__box">
        <Icon name="scan" size={22} />
        <input ref={ref} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go" {...rest} />
      </span>
      {action && <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!value.trim()}>{action}</Button>}
    </form>
  );
});

const MARK = { ok: "checkCircle", warn: "alert", err: "error" };

/** What the last scan was: latest { kind: ok|warn|err, title, lines[], image_url, image_fallback_url } */
export function ScanResult({ latest, busy, idle = "Scan a parcel. What it is, and whether it's good to go, shows here.", minHeight = 116, children }) {
  return (
    <div role="status" aria-live="polite" className={`desk-result${latest && !busy ? ` is-${latest.kind}` : ""}`} style={{ minHeight }}>
      {busy ? <span className="desk-result__idle"><Spinner size={20} /> Checking…</span> : latest ? (
        <>
          <Photo url={latest.image_url} fallback={latest.image_fallback_url} size={76} />
          <div className="desk-result__text">
            <strong><Icon name={MARK[latest.kind] || MARK.ok} size={22} />{latest.title}</strong>
            {(latest.lines || []).map((l, i) => <div key={i} className={i === 0 ? "is-first" : undefined}>{l}</div>)}
            {children}
          </div>
        </>
      ) : <span className="desk-result__idle">{idle}</span>}
    </div>
  );
}

/** With `link`, a click opens it full size. Meesho's photo first; if it doesn't load, the parent SKU's (`fallback`); then a placeholder. */
export function Photo({ url, fallback, size = 48, link = false }) {
  const [tries, setTries] = useState(0);
  useEffect(() => setTries(0), [url, fallback]);
  const src = [url, fallback].filter((u, i, all) => u && all.indexOf(u) === i)[tries];
  if (!src) return <Thumb size={size} />;
  const img = <img className="ui-thumb" src={src} alt="" loading="lazy" decoding="async" style={{ width: size, height: size }} onError={() => setTries((n) => n + 1)} />;
  return link ? <a className="ui-zoom" href={src} target="_blank" rel="noreferrer" title="Open the full photo">{img}</a> : img;
}

/** Whether what's on screen is being kept up to date. */
export function LiveDot({ at, everySeconds = 20 }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 5000); return () => clearInterval(t); }, []);
  const stale = !at || Date.now() - at.getTime() > everySeconds * 1000;
  return <StatusDot tone={stale ? "neutral" : "good"} title={at ? `Read at ${at.toLocaleTimeString("en-IN")}` : "Not read yet"}>{stale ? "Reconnecting" : "Live"}</StatusDot>;
}

// ── Progress ─────────────────────────────────────────────────────────────────

/** "39 of 97 packed … 58 left to pack" with its bar; anything else about the day goes underneath as `facts`. */
export function DeskProgress({ done, total, left, doneWord = "packed", leftWord = "left to pack", allDone = "All packed", none = "Nothing waiting", right, facts }) {
  return (
    <div className="desk-progress">
      <div className="desk-progress__top">
        {total > 0 && <span><b>{num(done)}</b> of {num(total)} {doneWord}</span>}
        <span className={total && !left ? "is-done" : "is-left"}>{!total ? none : left ? `${num(left)} ${leftWord}` : allDone}</span>
        {right && <span className="desk-progress__right">{right}</span>}
      </div>
      {total > 0 && <Meter value={(100 * done) / total} tone={total && !left ? "good" : "brand"} height={8} label={doneWord} />}
      {facts?.filter(Boolean).length > 0 && <div className="desk-progress__facts">{facts.filter(Boolean).map((f, i) => <span key={i}>{f}</span>)}</div>}
    </div>
  );
}

// ── Parcels ──────────────────────────────────────────────────────────────────

/**
 * One parcel: photo, SKU and units, courier and codes; `meta` smaller remarks,
 * `right` its state or buttons. With a checkbox as `lead`, the whole row ticks it.
 */
export function Parcel({ image, fallback, noImage, sku, size, qty, tag, courier, codes, meta, actions, right, tone, lead, active, wide }) {
  const Tag = lead ? "label" : "div";
  return (
    <Tag className={["desk-parcel", tone && `is-${tone}`, active && "is-active", lead && "is-click", wide && "desk-parcel--wide"].filter(Boolean).join(" ")}>
      {lead}
      {!noImage && <Photo url={image} fallback={fallback} size={48} />}
      <div className="desk-parcel__main">
        <div className="desk-parcel__sku">
          <Code wrap>{sku || "—"}</Code>
          {size && size !== "Free Size" && <small>{size}</small>}
          {tag && <Badge>{tag}</Badge>}
          {Number(qty) > 1 && <Badge tone="bad" title={`${qty} units in this parcel`}>× {qty}</Badge>}
        </div>
        <div className="desk-parcel__sub">
          {courier && <Courier name={courier} />}
          {(codes || []).filter(Boolean).map((c, n) => <span key={n}>{c}</span>)}
        </div>
        {meta && <div className="desk-parcel__meta">{meta}</div>}
        {actions && <div className="desk-parcel__actions">{actions}</div>}
      </div>
      {right && <div className="desk-parcel__right">{right}</div>}
    </Tag>
  );
}

/** Parcels side by side where there's room, or one to a row (`single`). */
export const ParcelGrid = ({ children, maxHeight, single }) => (
  <div className={`desk-parcels${single ? " desk-parcels--single" : ""}`} style={maxHeight ? { maxHeight, overflowY: "auto" } : undefined}>{children}</div>
);

// ── Screen ───────────────────────────────────────────────────────────────────

/** The packing-day picker, the same on every desk. */
export function DayPicker({ value, days, onChange, label, ...rest }) {
  const list = [...new Set([value, ...(days || [])])].filter(Boolean).sort().reverse();
  return <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Day" {...rest}>{list.map((d) => <option key={d} value={d}>{label(d)}</option>)}</Select>;
}

/**
 * A phone's scanning desk: it covers the app, so it carries the menu itself and
 * nothing moves while someone works. `top` stays under the bar, `bottom` stays
 * within thumb reach, the rest scrolls.
 */
export function PhoneDesk({ title, sub, actions, top, bottom, children }) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);
  return (
    <div className="desk-phone">
      <div className="desk-phone__bar">
        <IconButton icon="menu" label="Menu, other pages" onClick={() => window.dispatchEvent(new Event("app:open-menu"))} />
        <div className="desk-phone__title"><strong>{title}</strong>{sub}</div>
        {actions}
      </div>
      {top && <div className="desk-phone__top">{top}</div>}
      <div className="desk-phone__body"><Stack gap={12}>{children}</Stack></div>
      {bottom && <div className="desk-phone__bottom">{bottom}</div>}
    </div>
  );
}

/** Desktop: the work on the left, the scan box always in view on the right. */
export const DeskSplit = ({ aside, children }) => (
  <div className="desk-split"><Stack style={{ minWidth: 0 }}>{children}</Stack><div className="desk-split__aside">{aside}</div></div>
);
export const DeskCard = ({ title, children }) => <Card title={title}><Stack gap={14}>{children}</Stack></Card>;

// ── Which businesses the desk counts together ────────────────────────────────

/**
 * Order Scan merges every business the person is assigned to. An admin can
 * choose which ones are counted together; that choice is saved to their
 * account on the server, so it holds on every device.
 */
export function useDeskBusinesses() {
  const [info, setInfo] = useState(null);
  const load = useCallback(() => {
    fetch(`${API}/order-scan/settings/`).then((r) => (r.ok ? r.json() : null)).then(setInfo).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (ids) => {
    const res = await fetch(`${API}/order-scan/settings/`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ business_ids: ids }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "Couldn't save.");
    setInfo(d);
    return d;
  };
  return { info, save, reload: load };
}

/** Shows which businesses are combined; an admin can change it. Nothing to choose with one business. */
export function DeskBusinesses({ desk, onChanged, compact }) {
  const { info, save } = desk;
  const [picked, setPicked] = useState(null);           // the ticked ones, while the dialog is open
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  if (!info || info.available.length < 2) return null;

  const names = info.available.filter((b) => info.selected.includes(b.id)).map((b) => b.name);
  const everyOne = names.length === info.available.length && info.all;
  const label = everyOne || names.length > 2 ? `${names.length} businesses` : names.join(" + ");
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await save([...picked]); setPicked(null); onChanged?.(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const flip = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const title = `Counting ${names.join(" + ")} together`;

  return (
    <>
      {!info.is_admin ? (!compact && <Badge icon="business" title={title}>{label}</Badge>)
        : compact ? <IconButton icon="business" label={`${title}. Change`} onClick={() => { setErr(null); setPicked(new Set(info.selected)); }} />
        : <Button icon="business" onClick={() => { setErr(null); setPicked(new Set(info.selected)); }} title={title}>{label}</Button>}
      {picked && (
        <Modal onClose={() => setPicked(null)} busy={busy} size="sm" title="Businesses on this desk" desc="Their parcels are listed and counted together. Saved to your account, so it's the same on every device."
          footer={(
            <>
              <Button onClick={() => setPicked(null)} disabled={busy}>Cancel</Button>
              <Button variant="primary" onClick={submit} loading={busy} disabled={!picked.size}>Save</Button>
            </>
          )}>
          <Stack gap={10}>
            {info.available.map((b) => <Checkbox key={b.id} checked={picked.has(b.id)} onChange={() => flip(b.id)} label={b.name} />)}
            {picked.size < info.available.length && <div><Button size="sm" variant="link" onClick={() => setPicked(new Set(info.available.map((b) => b.id)))}>Tick all</Button></div>}
            {err && <Alert tone="bad">{err}</Alert>}
          </Stack>
        </Modal>
      )}
    </>
  );
}
