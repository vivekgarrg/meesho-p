import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Alert, Badge, Button, Card, Chip, Code, EmptyState, FilterChips, IconButton, Input, Modal, PageHeader, Stack, Stat, StatGrid, Toolbar,
  Waiting, ago, useIsMobile,
} from "../../ui";
import { useNavigate } from "react-router-dom";
import { API } from "../../lib/apiBase";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import { PlatformToggle } from "../shared/Platform";
import { DayPicker, DeskBusinesses, DeskCard, DeskSplit, Parcel, ParcelGrid, PhoneDesk, ScanBox, ScanResult, fmtDay, fmtTime } from "../shared/ScanDesk";

/*
 * Return scan's screen, the same for Meesho's returns (ReturnDeskTab.jsx) and
 * Flipkart's (FlipkartReturnDesk.jsx). Each of those works out its own numbers,
 * lists and wording; this draws them — on a phone as a full-screen desk with the
 * camera, on a bigger screen with the scan box always in view.
 */

export const todayISO = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const dayName = (iso, today) => (iso === today ? `Today, ${fmtDay(iso)}` : fmtDay(iso));

/**
 *   tabs    the day's numbers, each opening its list: [{ key, label, n, sub, tone, desc }]
 *   board   what goes above the list (progress, courier cards)
 *   rows    the open list; `row(r)` draws one
 *   scan    { title, placeholder, idle, hint, progress }
 */
export function ReturnDesk({ desk, businesses, onScopeChanged, platform, setPlatform, desc, tabs, tab, setTab, board, courier, clearCourier, rows, row, more, empty, scan }) {
  const isMobile = useIsMobile();
  const { queue, loading, latest, busy, record, reload } = desk;
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const input = useRef(null);
  const refocus = useCallback(() => { if (!isMobile) setTimeout(() => input.current?.focus({ preventScroll: true }), 0); }, [isMobile]);
  useEffect(() => { refocus(); }, [refocus]);
  const submit = async () => { const c = code.trim(); if (!c) return; setCode(""); await record(c); refocus(); };
  const pick = (k) => { setTab(k); refocus(); };

  const open = tabs.find((t) => t.key === tab);
  const dayPicker = <DayPicker value={desk.date} days={queue?.dates} onChange={desk.setDate} label={(d) => dayName(d, desk.today)} />;
  const scope = <DeskBusinesses desk={businesses} onChanged={onScopeChanged} compact={isMobile} />;
  const toggle = <PlatformToggle platform={platform} onChange={setPlatform} />;
  const box = (
    <ScanBox ref={input} small={isMobile} value={code} onChange={setCode} onSubmit={submit} placeholder={scan.placeholder} aria-label={scan.placeholder}
      onBlur={(e) => { if (!e.relatedTarget) refocus(); }} />
  );
  const list = (
    <Card pad={false} title={isMobile ? undefined : open?.label} desc={isMobile ? undefined : open?.desc} actions={!isMobile && <IconButton icon="refresh" label="Read the list again" onClick={() => { reload(); refocus(); }} />}>
      {(isMobile || courier) && (
        <Toolbar inCard>
          {isMobile && <FilterChips label="Returns" value={tab} onChange={setTab} options={tabs.map((t) => ({ value: t.key, label: t.label, count: t.n, tone: t.n ? t.tone : undefined }))} />}
          {courier && <Chip active onRemove={() => { clearCourier(); refocus(); }}>{courier}</Chip>}
        </Toolbar>
      )}
      {!queue ? <Waiting failed={!loading} onRetry={reload} /> : rows.length === 0 ? <EmptyState compact {...empty} /> : <ParcelGrid single>{rows.map(row)}</ParcelGrid>}
      {more && rows.length > 0 && <p className="ui-foot">{more}</p>}
    </Card>
  );

  if (isMobile) {
    return (
      <PhoneDesk title="Return scan" sub={dayPicker} actions={scope}
        top={<>{toggle}<ScanResult latest={latest} busy={busy} minHeight={84} idle={scan.idle} /><DamageLatest desk={desk} /></>}
        bottom={<><Button variant="primary" size="lg" block icon="camera" onClick={() => setCamera(true)}>{scan.title}</Button>{box}</>}>
        <DamageDialog desk={desk} />
        {camera && (
          <BarcodeScanner continuous title={scan.title} hint={scan.hint} progress={scan.progress} latest={latest} busy={busy} onDetected={(c) => record(c)} onClose={() => setCamera(false)}
            latestAction={<DamageLatest desk={desk} />} />
        )}
        {!queue ? <Waiting failed={!loading} onRetry={reload} /> : <>{board}{list}</>}
      </PhoneDesk>
    );
  }
  return (
    <Stack>
      <PageHeader title="Return scan" desc={desc} actions={<>{scope}{dayPicker}{toggle}</>} />
      <DamageDialog desk={desk} />
      <StatGrid min={130}>
        {tabs.map((t) => <Stat key={t.key} label={t.label} value={queue || loading ? t.n : "—"} sub={t.sub} tone={t.n ? t.tone : undefined} active={t.key === tab} onClick={() => pick(t.key)} loading={loading && !queue} />)}
      </StatGrid>
      <DeskSplit aside={(
        <DeskCard title={scan.title}>
          {box}
          <ScanResult latest={latest} busy={busy} minHeight={150} idle={scan.idle} />
          <DamageLatest desk={desk} />
        </DeskCard>
      )}>
        {queue || loading ? <>{board}{list}</> : <Waiting failed onRetry={reload} />}
      </DeskSplit>
    </Stack>
  );
}

/** One return, whichever marketplace it's from. */
export function ReturnRow({ r, desk, badges, codes, canReceive, claim, showBusiness }) {
  const navigate = useNavigate();
  const label = [r.sku || r.suborder_no, r.awb].filter(Boolean).join(", ");
  const damagedList = r.bucket === "damaged";
  return (
    <Parcel wide image={r.image_url} fallback={r.image_fallback_url} sku={r.sku || r.suborder_no} qty={r.qty} courier={r.id ? r.courier || "No courier on label" : null}
      tag={r.id ? (r.rto ? "RTO" : "Customer return") : null} tone={r.bucket === "missing" ? "bad" : r.damaged && !damagedList ? "warn" : undefined}
      codes={[r.awb && <Code>{r.awb}</Code>, ...(codes || []), showBusiness && r.business_name]}
      meta={(r.return_reason || (r.damaged && r.damage_note)) && <>{r.damaged && r.damage_note && <span className="desk-warn">{r.damage_note}</span>}{r.return_reason && <span>{r.return_reason}</span>}</>}
      right={<span className="ui-actions ui-actions--end">{badges}{r.damaged && !damagedList && <Badge tone="warn">Damaged</Badge>}</span>}
      actions={(
        <>
          {damagedList ? (
            <>
              <Button size="sm" variant={r.reported_at ? "quiet" : "secondary"} icon={r.reported_at ? "check" : "alert"} onClick={() => desk.mark(r.scan_id, { reported: !r.reported_at })}>
                {r.reported_at ? `Raised with the delivery boy, ${fmtTime(r.reported_at)}` : "Mark raised with the delivery boy"}</Button>
              <Button size="sm" variant="quiet" onClick={() => desk.markDamaged(r.scan_id, false)}>Not damaged</Button>
            </>
          ) : r.scan_id ? (
            <>
              <Button size="sm" variant="quiet" onClick={() => desk.markDamaged(r.scan_id, !r.damaged, label)}>{r.damaged ? "Not damaged" : "Mark damaged"}</Button>
              <Button size="sm" variant="quiet" icon="undo" onClick={() => desk.undo(r.scan_id)}>Undo scan</Button>
            </>
          ) : canReceive && <Button size="sm" variant="quiet" onClick={() => desk.receiveDamaged(r)}>Received damaged</Button>}
          {claim && <Button size="sm" variant="quiet" icon="send" onClick={() => navigate(claim.to)}>{claim.label}</Button>}
        </>
      )} />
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
    <Modal title="Packet damaged or tampered" onClose={desk.closeDamage} busy={saving}
      desc={`${f.scanId ? "" : "It's received now and marked damaged. "}It goes on the Damaged list, to raise with the delivery boy in the evening.`}
      footer={(
        <>
          <Button onClick={desk.closeDamage} disabled={saving}>Cancel</Button>
          <Button variant="primary" onClick={save} loading={saving}>Mark damaged</Button>
        </>
      )}>
      <Stack gap={14}>
        {f.label && <Code wrap>{f.label}</Code>}
        <div className="ui-chips" role="group" aria-label="What's wrong with it">
          {NOTES.map((n) => <Chip key={n} active={picked.includes(n)} onClick={() => toggle(n)}>{n}</Chip>)}
        </div>
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Anything else (optional)" aria-label="Note" onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
      </Stack>
    </Modal>
  );
}

/** Under the latest scan: flag the packet just scanned as damaged / tampered. */
function DamageLatest({ desk }) {
  const l = desk.latest;
  if (!l?.scanId || desk.busy) return null;
  return l.damaged
    ? <Button block icon="undo" onClick={() => desk.markDamaged(l.scanId, false)}>Marked damaged. Undo</Button>
    : <Button block icon="alert" onClick={() => desk.markDamaged(l.scanId, true, l.label)}>This packet is damaged or tampered</Button>;
}

/** How each business's Flipkart returns sync stands, and a button to read them now. */
export function FlipkartSync({ desk }) {
  const accounts = desk.queue?.flipkart_accounts || [];
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  if (!accounts.length) return null;
  const run = async () => {
    setBusy(true); setNote(null);
    try {
      const res = await fetch(`${API}/return-scan/flipkart-sync/`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setNote({ bad: true, text: d.error || "Couldn't read Flipkart's returns." });
      else setNote({ bad: Object.values(d.results || {}).some((r) => r.error), text: Object.entries(d.results || {}).map(([b, r]) => `${b}: ${r.error || `${r.returns} returns, ${r.new} new`}`).join(", ") });
      desk.reload();
    } catch { setNote({ bad: true, text: "Network error. Try again." }); } finally { setBusy(false); }
  };
  const failed = accounts.filter((a) => /couldn't|logged out/i.test(a.message || ""));
  return (
    <>
      <div className="ui-actions">
        <span className="ui-small ui-muted">Flipkart's returns read {accounts.map((a) => `${accounts.length > 1 ? `${a.business} ` : ""}${ago(a.synced_at)}`).join(", ")}</span>
        <Button icon="refresh" size="sm" onClick={run} loading={busy}>{busy ? "Reading Flipkart" : "Read now"}</Button>
      </div>
      {failed.map((a) => <Alert key={a.business_id} tone="bad">{accounts.length > 1 ? `${a.business}: ` : ""}{a.message}</Alert>)}
      {note && <Alert tone={note.bad ? "bad" : "good"} onClose={() => setNote(null)}>{note.text}</Alert>}
    </>
  );
}
