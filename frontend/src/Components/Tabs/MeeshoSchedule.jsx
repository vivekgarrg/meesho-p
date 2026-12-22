import React, { useCallback, useEffect, useState } from "react";
import { Button, Card, Field, FieldGrid, Input, Select, Setting, StatusDot, ago, toast } from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Meesho → Settings → Sync schedule: how often each kind of data is read from
 * Meesho, and how much of it each time (MeeshoSyncSetting). The sync worker
 * follows it from the next minute.
 */

const mins = (m) => (m === 0 ? "Off" : m < 60 ? `Every ${m} min` : m === 60 ? "Every hour" : m % 60 === 0 ? `Every ${m / 60} hours` : `Every ${m} min`);
const WINDOWS = { last_2_week: "Last 2 weeks", last_1_month: "Last month" };

// What is read, and the settings for it. `every` lists the intervals offered.
const ROWS = [
  { key: "orders", title: "Orders", what: "On hold, pending, ready to ship and cancelled orders.",
    last: "sync", fields: [{ f: "orders_every", label: "How often", every: [1, 2, 5, 10, 15, 30, 60] }] },
  { key: "shipped", title: "Shipped orders", what: "Hundreds of orders, so read less often.",
    last: "sync", fields: [{ f: "shipped_every", label: "How often", every: [5, 10, 15, 30, 60, 120, 240] }] },
  { key: "inventory", title: "Inventory", what: "Every catalog, its SKUs and their stock.",
    last: "inventory", fields: [
      { f: "inventory_every", label: "How often", every: [0, 15, 30, 60, 120, 240, 720, 1440] },
      { f: "inventory_sku_reads", label: "Catalogs read each time", number: true, hint: "Meesho gives SKUs one catalog at a time. The rest follow in the next runs." },
    ] },
  { key: "payments", title: "Payments", what: "Completed and upcoming payments.",
    last: "payments", fields: [
      { f: "payments_every", label: "How often", every: [0, 30, 60, 120, 240, 720, 1440] },
      { f: "payments_paid_days", label: "Completed payments, days back", number: true },
      { f: "payments_upcoming_days", label: "Upcoming payments, days ahead", number: true, hint: "Used when Meesho lists no payout dates." },
    ] },
  { key: "returns", title: "Returns and OTPs", what: "Courier OTPs, and every return on its way, delivered or lost.",
    last: "returns", fields: [
      { f: "returns_every", label: "How often", every: [0, 5, 10, 15, 30, 60, 120, 240] },
      { f: "returns_window", label: "Delivered and lost returns", window: true },
    ] },
  { key: "ads", title: "Ads", what: "Campaigns, today's spend and orders, and the auto-pause check.",
    last: "ads", fields: [{ f: "ads_every", label: "How often", every: [0, 5, 10, 15, 30, 60] }] },
];

export function SyncScheduleCard({ isAdmin }) {
  const [s, setS] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`${API}/meesho-orders/sync-settings/`).catch(() => null);
    if (r?.ok) { const d = await r.json(); setS(d); setDraft(d); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!s || !draft) return null;
  const fields = ROWS.flatMap((r) => r.fields.map((x) => x.f));
  const changed = fields.filter((f) => String(draft[f]) !== String(s[f]));

  const save = async () => {
    setBusy(true);
    try {
      const body = Object.fromEntries(changed.map((f) => [f, f === "returns_window" ? draft[f] : Number(draft[f])]));
      const r = await fetch(`${API}/meesho-orders/sync-settings/`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(d.error || "Couldn't save it.", "bad"); return; }
      setS(d); setDraft(d); toast("Schedule saved. It applies from the next minute.", "good");
    } catch { toast("Couldn't save it. Check your connection.", "bad"); }
    finally { setBusy(false); }
  };

  const control = (x) => {
    const lim = s.limits[x.f];
    const value = draft[x.f];
    if (!isAdmin) {
      return <b>{x.every ? mins(value) : x.window ? WINDOWS[value] : value}</b>;
    }
    if (x.every) {
      return (
        <Select value={value} onChange={(e) => setDraft({ ...draft, [x.f]: Number(e.target.value) })} size="sm">
          {[...new Set([...x.every, value])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{mins(m)}</option>)}
        </Select>
      );
    }
    if (x.window) {
      return (
        <Select value={value} onChange={(e) => setDraft({ ...draft, [x.f]: e.target.value })} size="sm">
          {s.returns_windows.map((w) => <option key={w} value={w}>{WINDOWS[w] || w}</option>)}
        </Select>
      );
    }
    const bad = value === "" || Number(value) < lim.min || Number(value) > lim.max;
    return (
      <Input type="number" min={lim.min} max={lim.max} value={value} onChange={(e) => setDraft({ ...draft, [x.f]: e.target.value })} invalid={bad} size="sm" />
    );
  };

  return (
    <Card title="Sync schedule" desc="How often each kind of data is read from Meesho. Meesho refuses requests that come too fast, so read only as often as you need."
      actions={isAdmin && changed.length > 0 && <><Button size="sm" onClick={() => setDraft(s)}>Undo</Button><Button size="sm" variant="primary" onClick={save} loading={busy}>Save {changed.length} {changed.length === 1 ? "change" : "changes"}</Button></>}>
      {ROWS.map((row) => (
        <Setting key={row.key} title={row.title} desc={row.what} control={<StatusDot tone={s.last_read[row.last] ? "good" : "neutral"}>Read {ago(s.last_read[row.last])}</StatusDot>}>
          <FieldGrid min={210} fill>
            {row.fields.map((x) => <Field key={x.f} label={x.label} hint={[x.number && isAdmin && `${s.limits[x.f].min} to ${s.limits[x.f].max}.`, x.hint].filter(Boolean).join(" ") || undefined}>{control(x)}</Field>)}
          </FieldGrid>
        </Setting>
      ))}
    </Card>
  );
}
