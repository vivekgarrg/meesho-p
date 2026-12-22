import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Badge, Button, Card, Code, Count, ErrorState, Icon, List, ListRow, Loading, Row, SearchInput, Stack, StatusDot, Toolbar,
} from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Delivery OTPs, live. Every business's couriers and the OTP each needs to hand
 * returns back, asked of Meesho directly (meesho-orders/otps/live/) every 30
 * seconds while the page is open and on screen — and the moment it comes back
 * into view. Compact: one line per courier, grouped by business.
 */

const EVERY = 30;   // seconds

const left = (exp, now) => {
  if (!exp) return { text: "", tone: "neutral" };
  const ms = new Date(exp) - now;
  if (ms <= 0) return { text: "Expired", tone: "bad" };
  const m = Math.round(ms / 60000);
  return { text: m < 60 ? `${m} min left` : `${Math.floor(m / 60)} h ${m % 60} min left`, tone: m < 30 ? "warn" : "good" };
};
const ago = (iso, now) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

function OtpRow({ o, now, needle }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const l = left(o.expires_at, now);
  const hit = needle && o.awbs.some((a) => a.toUpperCase().includes(needle));
  const copy = async () => {
    try { await navigator.clipboard.writeText(o.otp); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* blocked */ }
  };
  return (
    <ListRow active={!!hit} title={<Row gap={6}>{o.courier_icon && <img src={o.courier_icon} alt="" style={{ width: 18, height: 18, objectFit: "contain" }} />}{o.courier || "Courier"}</Row>}
      sub={<>{o.shipments} parcel{o.shipments === 1 ? "" : "s"}
        {o.awbs.length > 0 && !hit && <> · <button type="button" className="ui-link" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} {o.awbs.length} AWB{o.awbs.length === 1 ? "" : "s"}</button></>}</>}
      right={l.text && <StatusDot tone={l.tone}>{l.text}</StatusDot>}
      actions={<button type="button" className={`ui-otp${l.tone === "bad" ? " is-old" : ""}`} onClick={copy} disabled={!o.otp} title="Copy" aria-label={`OTP ${o.otp.split("").join(" ")}, copy`}>
        {copied ? "Copied" : o.otp || "—"}<Icon name={copied ? "check" : "copy"} size={15} /></button>}>
      {(open || hit) && (
        <Row gap={6} style={{ marginTop: 6 }}>
          {o.awbs.map((a) => <Badge key={a} tone={needle && a.toUpperCase().includes(needle) ? "warn" : "neutral"}><Code>{a}</Code></Badge>)}
        </Row>
      )}
    </ListRow>
  );
}

export function MeeshoOtps() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [q, setQ] = useState("");
  const [nextIn, setNextIn] = useState(EVERY);
  const inflight = useRef(null);
  const countdown = useRef(EVERY);

  const load = useCallback(async () => {
    inflight.current?.abort();
    const ctrl = new AbortController();
    inflight.current = ctrl;
    setBusy(true);
    try {
      const r = await fetch(`${API}/meesho-orders/otps/live/`, { signal: ctrl.signal });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error || j?.detail || `HTTP ${r.status}`);
      setD(j); setErr(null);
    } catch (e) {
      if (e.name !== "AbortError") setErr(e.message || "Couldn't read the OTPs");
    } finally {
      if (inflight.current === ctrl) { setBusy(false); countdown.current = EVERY; setNextIn(EVERY); }
    }
  }, []);

  // Every 30 s while on screen; at once when the page comes back into view.
  useEffect(() => {
    load();
    const tick = setInterval(() => {
      setNow(new Date());
      if (document.visibilityState !== "visible") return;
      countdown.current -= 1;
      if (countdown.current <= 0) { countdown.current = EVERY; load(); }
      setNextIn(countdown.current);
    }, 1000);
    const onShow = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { clearInterval(tick); document.removeEventListener("visibilitychange", onShow); inflight.current?.abort(); };
  }, [load]);

  const needle = q.replace(/\s+/g, "").toUpperCase();
  const groups = useMemo(() => (d?.businesses || []).map((b) => ({
    ...b,
    rows: (d.otps || []).filter((o) => o.business_id === b.business_id
      && (!needle || o.courier.toUpperCase().includes(needle) || o.awbs.some((a) => a.toUpperCase().includes(needle)))),
  })), [d, needle]);

  if (!d) return err ? <Card><ErrorState title="The OTPs didn't load" message={err} onRetry={load} /></Card> : <Loading>Asking Meesho for the OTPs…</Loading>;

  return (
    <Stack>
      <Toolbar right={<Button icon="refresh" onClick={load} disabled={busy}>Read now</Button>}>
        <SearchInput value={q} onChange={setQ} placeholder="AWB or courier" aria-label="Find an AWB or courier" />
        <StatusDot tone={busy ? "neutral" : "good"}>{busy ? "Asking Meesho…" : `Live, next in ${nextIn} s`}</StatusDot>
      </Toolbar>
      {err && <Alert tone="bad">{err}. Showing the last OTPs read.</Alert>}

      {groups.map((g) => (
        <Card key={g.business_id} pad={false} title={<>{g.business_name} <Count>{g.rows.length}</Count></>}
          desc={g.problem ? undefined : `${g.live ? "Live, read" : "Last read"} ${ago(g.read_at, now)}`} actions={g.problem && <StatusDot tone="bad">{g.problem}</StatusDot>}>
          <List empty={needle ? `No OTP here covers “${q}”.` : "No courier has returns to hand over right now."}>
            {g.rows.map((o) => <OtpRow key={`${o.courier}-${o.otp}`} o={o} now={now} needle={needle} />)}
          </List>
        </Card>
      ))}
    </Stack>
  );
}
