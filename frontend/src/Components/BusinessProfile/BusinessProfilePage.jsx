import React, { useCallback, useEffect, useState } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Columns, Count, EmptyState, Field, FieldGrid, Input, Loading, SectionTitle, Setting, Stack, Switch,
  Textarea, Waiting, confirm, toast, words,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useAuth } from "../../contexts/AuthContext";
import { useBusiness } from "../../contexts/BusinessContext";

/*
 * Business settings → Business profile: the business's details, everything that
 * changes how its profit is worked out, fresh figures on demand, and who may see it.
 */

// Which profile fields the form exposes, in the order they're shown.
const PROFILE_FIELDS = [
  { key: "legal_name",     label: "Registered name" },
  { key: "gstin",          label: "GSTIN" },
  { key: "pan",            label: "PAN" },
  { key: "supplier_id",    label: "Meesho supplier ID" },
  { key: "contact_person", label: "Contact person" },
  { key: "phone",          label: "Phone" },
  { key: "email",          label: "Email" },
  { key: "address_line1",  label: "Address line 1" },
  { key: "address_line2",  label: "Address line 2" },
  { key: "city",           label: "City" },
  { key: "state",          label: "State" },
  { key: "pincode",        label: "Pincode" },
  { key: "notes",          label: "Notes", type: "textarea" },
];

// Every on/off switch that changes how this business's profit is calculated —
// the one place to find them. Profile flags save with the business; the cost
// flags below save through /cost-settings/.
const PROFIT_FLAGS = [
  {
    key: "deduct_transport_charges",
    title: "Deduct transport charges",
    help: "Takes the daily transport charges recorded under Expenses off net profit. They are shown either way.",
  },
  {
    key: "deduct_employee_salaries",
    title: "Deduct salaries",
    help: "Takes earned salary, extra pay and bonuses off net profit. A month counts by how much of it falls in the period.",
  },
  {
    key: "deduct_owner_spent",
    title: "Deduct what the owner took out",
    help: "Takes the payments recorded as owner draw under Employees off net profit. They never count as salary.",
  },
];

const COST_FLAGS = [
  {
    key: "exchange_uses_two_packets",
    title: "An exchange uses two packets",
    help: "It ships twice, so it uses two boxes. Turn off if you reuse the customer's packaging.",
  },
  {
    key: "sale_price_includes_gst",
    title: "Sale prices include GST",
    help: "Meesho's do: the tax is already inside the price. Turn off only if your sale amounts are before tax.",
  },
];

export default function BusinessProfilePage() {
  const { user } = useAuth();
  const { activeBusiness, activeBusinessId } = useBusiness();
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [userId, setUserId] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState("");

  // Business profile — details plus the calculation switches.
  const [profile, setProfile] = useState(null);
  const [profileFailed, setProfileFailed] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);

  // Cost settings — packaging outcomes and GST/exchange switches (per business).
  const [cost, setCost] = useState(null);
  const loadCost = useCallback(async () => {
    if (!activeBusinessId) return;
    try {
      const res = await fetch(`${API}/cost-settings/`);
      if (res.ok) setCost(await res.json());
    } catch { /* section just stays hidden */ }
  }, [activeBusinessId]);
  useEffect(() => { loadCost(); }, [loadCost]);

  const saveCost = async (patch) => {
    setProfileSaving(true);
    setCost((c) => ({ ...(c || {}), ...patch }));
    try {
      const res = await fetch(`${API}/cost-settings/`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast(data?.error || "Couldn't save it.", "bad");
        loadCost();
        return;
      }
      setCost(data);
      toast("Saved.", "good");
    } catch {
      toast("Couldn't save it. Check your connection.", "bad");
      loadCost();
    } finally {
      setProfileSaving(false);
    }
  };

  // Data cache — answers are kept until something is uploaded or edited; this
  // lets the owner force a fresh recompute.
  const [cacheInfo, setCacheInfo] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const loadCacheInfo = useCallback(async () => {
    if (!activeBusinessId) return;
    try {
      const res = await fetch(`${API}/cache/status/`);
      if (res.ok) setCacheInfo(await res.json());
    } catch { /* card just shows no timestamp */ }
  }, [activeBusinessId]);
  useEffect(() => { loadCacheInfo(); }, [loadCacheInfo]);

  const refreshData = async (scope) => {
    setRefreshing(true);
    try {
      const res = await fetch(`${API}/cache/refresh/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast(data?.error || "Couldn't refresh it.", "bad");
        return;
      }
      toast("Refreshed. Reloading with fresh data.", "good");
      // Every screen fetched its numbers earlier; a reload makes all of them
      // ask again rather than leaving stale figures on the open page.
      setTimeout(() => window.location.reload(), 700);
    } catch {
      toast("Couldn't refresh it. Check your connection.", "bad");
    } finally {
      setRefreshing(false);
    }
  };

  const loadProfile = useCallback(async () => {
    if (!activeBusinessId) return;
    try {
      const res = await fetch(`/api/businesses/${activeBusinessId}/`);
      setProfileFailed(!res.ok);
      if (!res.ok) return;
      const data = await res.json();
      setProfile(data?.profile ?? {});
    } catch { setProfileFailed(true); }
  }, [activeBusinessId]);

  useEffect(() => { loadProfile(); }, [loadProfile]);

  const saveProfile = async (patch) => {
    setProfileSaving(true);
    const next = { ...(profile || {}), ...patch };
    setProfile(next);                       // optimistic, so a toggle feels instant
    try {
      const res = await fetch(`/api/businesses/${activeBusinessId}/`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile: next }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast(data?.error || "Couldn't save it. Only a super admin can edit a business.", "bad");
        loadProfile();                      // roll back to what the server has
        return;
      }
      setProfile(data?.profile ?? next);
      toast("Saved.", "good");
    } catch {
      toast("Couldn't save it. Check your connection.", "bad");
      loadProfile();
    } finally {
      setProfileSaving(false);
    }
  };

  const loadMembers = useCallback(async () => {
    if (!activeBusinessId) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/businesses/${activeBusinessId}/memberships/`);
      if (!res.ok) throw new Error("Couldn't load the members.");
      const data = await res.json();
      setMembers(data);
    } catch (err) {
      setError(err.message || "Couldn't load the members.");
    } finally {
      setLoading(false);
    }
  }, [activeBusinessId]);

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  const handleAssign = async (e) => {
    e.preventDefault();
    if (!userId) return;
    setAssigning(true);
    setAssignError("");
    try {
      const res = await fetch(`/api/businesses/${activeBusinessId}/memberships/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: Number(userId) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || body.error || "Couldn't add that user.");
      }
      setUserId("");
      await loadMembers();
    } catch (err) {
      setAssignError(err.message || "Couldn't add that user.");
    } finally {
      setAssigning(false);
    }
  };

  if (!activeBusiness) return <Card><EmptyState compact icon="business" title="No business chosen">Choose one at the top of the app.</EmptyState></Card>;

  const canEdit = user?.role === "super_admin";
  const locked = !canEdit || profileSaving || !profile;
  const charged = cost?.packaging_statuses || [];

  return (
    <Stack>
      {!canEdit && <Alert tone="info">Only a super admin can change these settings.</Alert>}

      <Card title={<>{activeBusiness.name} <Badge tone={activeBusiness.is_active ? "good" : "neutral"}>{activeBusiness.is_active ? "Active" : "Inactive"}</Badge></>} desc={`Business number ${activeBusiness.id}`}
        actions={canEdit && profile && <Button variant="primary" size="sm" onClick={() => saveProfile({})} loading={profileSaving}>Save details</Button>}>
        {!profile ? <Waiting failed={profileFailed} onRetry={loadProfile} /> : <FieldGrid min={210}>
          {PROFILE_FIELDS.map(({ key, label, type }) => {
            const p = { disabled: !canEdit, value: profile?.[key] ?? "", onChange: (e) => setProfile((prev) => ({ ...(prev || {}), [key]: e.target.value })) };
            return <Field key={key} label={label} style={type === "textarea" ? { gridColumn: "1 / -1" } : undefined}>{type === "textarea" ? <Textarea rows={3} {...p} /> : <Input {...p} />}</Field>;
          })}
        </FieldGrid>}
      </Card>

      <Card title="How profit is worked out" desc="Every switch that changes this business's profit figures.">
        {PROFIT_FLAGS.map((f) => <Setting key={f.key} title={f.title} desc={f.help} control={<Switch aria-label={f.title} disabled={locked} checked={!!profile?.[f.key]} onChange={(on) => saveProfile({ [f.key]: on })} />} />)}
        {cost && (
          <>
            {COST_FLAGS.map((f) => <Setting key={f.key} title={f.title} desc={f.help} control={<Switch aria-label={f.title} disabled={locked} checked={!!cost[f.key]} onChange={(on) => saveCost({ [f.key]: on })} />} />)}
            <Setting title="Orders whose packaging counts" desc="A box is used the moment an order is packed. Tick the outcomes whose packaging cost comes off profit.">
              <div className="ui-actions" style={{ gap: "8px 18px" }}>
                {(cost.available_statuses || []).map(({ value, label }) => (
                  <Checkbox key={value} label={label} disabled={locked} checked={charged.includes(value)} onChange={(on) => saveCost({ packaging_statuses: on ? [...charged, value] : charged.filter((x) => x !== value) })} />
                ))}
              </div>
            </Setting>
          </>
        )}
      </Card>

      <Card title="Fresh figures" desc={`Answers are kept so screens open fast. They are worked out again after every upload or edit, and at the latest every ${cacheInfo ? Math.round(cacheInfo.ttl_seconds / 60) : 15} minutes. If a number looks out of date, refresh it here.`}
        actions={(
          <>
            {canEdit && <Button size="sm" disabled={refreshing} onClick={async () => { if (await confirm({ title: "Refresh every business's figures?", action: "Refresh all" })) refreshData("all"); }}>Refresh all businesses</Button>}
            <Button size="sm" icon="refresh" loading={refreshing} onClick={() => refreshData("business")}>Refresh</Button>
          </>
        )}>
        {(cacheInfo?.enabled === false || cacheInfo?.last_change) && <p className="ui-small ui-muted">{cacheInfo.enabled === false ? "Keeping answers is switched off on this server." : `This business's data last changed ${new Date(cacheInfo.last_change * 1000).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}.`}</p>}
      </Card>

      <Card pad={false} title={<>Members <Count>{members.length}</Count></>} desc="Who can open this business.">
        {loading ? <Loading /> : error ? <div className="ui-card__body"><Alert tone="bad">{error}</Alert></div> : (
          <Columns rows={members} rowKey={(m) => m.id} empty="No members yet." cols={[{ label: "Username", strong: true, render: (m) => m.user.username }, { label: "Email", render: (m) => m.user.email || "—" }, { label: "Role", render: (m) => words(m.user.role) }]} />
        )}
        {canEdit && (
          <form className="ui-card__body" onSubmit={handleAssign}>
            <SectionTitle small desc="Each user's number is listed in the Admin panel, under Users.">Add a user to this business</SectionTitle>
            <div className="ui-actions" style={{ marginTop: 10 }}>
              <Input type="number" min="1" value={userId} onChange={(e) => setUserId(e.target.value)} required aria-label="User number" placeholder="User number" style={{ width: 160 }} />
              <Button type="submit" loading={assigning}>Add</Button>
            </div>
            {assignError && <Alert tone="bad" style={{ marginTop: 10 }}>{assignError}</Alert>}
          </form>
        )}
      </Card>
    </Stack>
  );
}
