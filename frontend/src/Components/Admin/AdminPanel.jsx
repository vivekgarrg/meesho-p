import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Columns, Count, EmptyState, Facts, Field, FieldGrid, Grid, Icon, Input, List, ListRow, Loading,
  Modal, PageHeader, SearchInput, SectionTitle, Segmented, Select, Stack, Tabs, confirm, toast,
} from "../../ui";
import { NAV_GROUPS, ALWAYS_VISIBLE_PATHS, ALL_PERMISSIONS } from "../../navConfig";
import { useAuth } from "../../contexts/AuthContext";
import { useAccess } from "../../contexts/AccessContext";
import {
  listBusinesses, createBusiness, updateBusiness,
  listMembers, addMember, removeMember,
  listUsers, createUser, updateUser, deleteUser, updateUserBusinesses,
  getNavAccess, saveNavAccess,
} from "../../lib/adminApi";

/*
 * Admin panel (super admins only): the businesses and who works in them, the
 * users, and which pages each of them can open.
 */

// The rows an access rule can switch: one per permission — a group whose pages
// share one (Meesho) shows a single row for all of them.
const permissionRows = (group) => group.items.filter((i) => !i.access || i.accessLabel)
  .map((i) => ({ ...i, path: i.access || i.path, label: i.accessLabel || i.label }));

const when = (iso) => {
  const d = new Date(iso || "");
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
};
const RoleBadge = ({ role }) => <Badge tone={role === "super_admin" ? "brand" : "neutral"}>{role === "super_admin" ? "Super admin" : "Business user"}</Badge>;

/** Which businesses someone can open, as ticks. */
const BusinessTicks = ({ businesses, selected, onToggle }) => (
  <div className="ui-actions" style={{ gap: "8px 18px", maxHeight: 170, overflowY: "auto" }}>
    {businesses.map((b) => <Checkbox key={b.id} label={b.name} checked={selected.has(b.id)} onChange={() => onToggle(b.id)} />)}
  </div>
);

// ── One user: details, businesses and account ────────────────────────────────
function UserDetail({ user, businesses, onSaved, children }) {
  const isAdmin = user.role === "super_admin";
  const [profile, setProfile] = useState({
    email: user.email || "", first_name: user.first_name || "", last_name: user.last_name || "",
  });
  const [bizSel, setBizSel] = useState(new Set(user.business_ids || []));
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingBiz, setSavingBiz] = useState(false);

  useEffect(() => {
    setProfile({ email: user.email || "", first_name: user.first_name || "", last_name: user.last_name || "" });
    setBizSel(new Set(user.business_ids || []));
  }, [user]);

  const toggleBiz = (id) => setBizSel((prev) => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });

  const profileDirty =
    profile.email !== (user.email || "") ||
    profile.first_name !== (user.first_name || "") ||
    profile.last_name !== (user.last_name || "");

  const bizDirty = (() => {
    const cur = new Set(user.business_ids || []);
    if (cur.size !== bizSel.size) return true;
    for (const id of bizSel) if (!cur.has(id)) return true;
    return false;
  })();

  const saveProfile = async () => {
    setSavingProfile(true);
    try {
      await updateUser(user.id, profile);
      toast("Profile updated.", "good");
      onSaved();
    } catch (e) { toast(e.message, "bad"); }
    finally { setSavingProfile(false); }
  };

  const saveBiz = async () => {
    setSavingBiz(true);
    try {
      await updateUserBusinesses(user.id, [...bizSel]);
      toast("Businesses updated.", "good");
      onSaved();
    } catch (e) { toast(e.message, "bad"); }
    finally { setSavingBiz(false); }
  };


  const text = (key, label, type) => <Field label={label}><Input type={type} value={profile[key]} onChange={(e) => setProfile((p) => ({ ...p, [key]: e.target.value }))} /></Field>;
  return (
    <Stack gap={20}>
      <Facts items={[["User number", user.id], ["Joined", when(user.date_joined)], ["Last sign-in", user.last_login ? when(user.last_login) : "Never"]]} />
      <section>
        <SectionTitle small actions={<Button size="sm" onClick={saveProfile} disabled={!profileDirty} loading={savingProfile}>Save details</Button>}>Details</SectionTitle>
        <FieldGrid min={170} style={{ marginTop: 10 }}>{text("first_name", "First name")}{text("last_name", "Last name")}{text("email", "Email", "email")}</FieldGrid>
      </section>
      <section>
        <SectionTitle small desc={isAdmin ? "Super admins open every business." : "The ones this user can open."}
          actions={!isAdmin && <Button size="sm" onClick={saveBiz} disabled={!bizDirty} loading={savingBiz}>Save businesses</Button>}>Businesses</SectionTitle>
        {!isAdmin && <div style={{ marginTop: 10 }}>{businesses.length ? <BusinessTicks businesses={businesses} selected={bizSel} onToggle={toggleBiz} /> : <p className="ui-small ui-muted">There are no businesses yet.</p>}</div>}
      </section>
      <section>
        <SectionTitle small>Account</SectionTitle>
        <div className="ui-actions" style={{ marginTop: 10 }}>{children}</div>
      </section>
    </Stack>
  );
}

// ── Businesses ───────────────────────────────────────────────────────────────
function BusinessesSection({ users, onChanged }) {
  const [businesses, setBusinesses] = useState([]);
  const [naming, setNaming] = useState(null);     // { id, name }: a business being added (no id) or renamed
  const [selected, setSelected] = useState(null);
  const [members, setMembers] = useState([]);
  const [addUserId, setAddUserId] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setBusinesses(await listBusinesses());
    } catch (e) {
      toast(e.message, "bad");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const loadMembers = useCallback(async (biz) => {
    setSelected(biz);
    setAddUserId("");
    try {
      setMembers(await listMembers(biz.id));
    } catch (e) {
      toast(e.message, "bad");
    }
  }, []);

  const saveName = async (e) => {
    e.preventDefault();
    const name = naming.name.trim();
    if (!name) return;
    setBusy(true);
    try {
      if (naming.id) await updateBusiness(naming.id, { name });
      else await createBusiness(name);
      toast(naming.id ? "Business renamed." : "Business added.", "good");
      setNaming(null);
      await load();
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
    finally { setBusy(false); }
  };

  const handleToggleActive = async (biz) => {
    try {
      await updateBusiness(biz.id, { is_active: !biz.is_active });
      toast(`Business ${biz.is_active ? "deactivated" : "activated"}.`, "good");
      await load();
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
  };

  const handleAddMember = async () => {
    if (!addUserId) return;
    try {
      await addMember(selected.id, Number(addUserId));
      toast("Member added.", "good");
      await loadMembers(selected);
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
  };

  const handleRemoveMember = async (m) => {
    if (!(await confirm({ title: `Remove ${m.user.username} from ${selected.name}?`, action: "Remove", danger: true }))) return;
    try {
      await removeMember(selected.id, m.id);
      toast("Member removed.", "good");
      await loadMembers(selected);
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
  };

  const memberUserIds = new Set(members.map((m) => m.user.id));
  const assignable = users.filter((u) => !memberUserIds.has(u.id));

  return (
    <>
      <Card pad={false} title={<>Businesses <Count>{businesses.length}</Count></>} desc="Choose one to see who works in it."
        actions={<Button size="sm" variant="primary" icon="add" onClick={() => setNaming({ name: "" })}>Add business</Button>}>
        <Columns rows={businesses} rowKey={(b) => b.id} onRow={loadMembers} minWidth={520} empty="No businesses yet." cols={[
          { label: "Name", strong: true, render: (b) => b.name },
          { label: "Status", render: (b) => <Badge tone={b.is_active ? "good" : "neutral"}>{b.is_active ? "Active" : "Inactive"}</Badge> },
          { label: "", num: true, render: (b) => (
            <span className="ui-actions ui-actions--end" style={{ flexWrap: "nowrap" }} onClick={(e) => e.stopPropagation()}>
              <Button size="sm" icon="group" onClick={() => loadMembers(b)}>Members</Button>
              <Button size="sm" onClick={() => setNaming({ id: b.id, name: b.name })}>Rename</Button>
              <Button size="sm" variant={b.is_active ? "danger" : "secondary"} onClick={() => handleToggleActive(b)}>{b.is_active ? "Deactivate" : "Activate"}</Button>
            </span>
          ) },
        ]} />
      </Card>

      <Modal open={!!naming} size="sm" busy={busy} onClose={() => setNaming(null)} title={naming?.id ? "Rename business" : "Add a business"}
        footer={<><Button onClick={() => setNaming(null)} disabled={busy}>Cancel</Button><Button type="submit" form="business-name" variant="primary" loading={busy} disabled={!naming?.name.trim()}>{naming?.id ? "Rename" : "Add"}</Button></>}>
        <form id="business-name" onSubmit={saveName}><Field label="Name" required><Input autoFocus required value={naming?.name || ""} onChange={(e) => setNaming({ ...naming, name: e.target.value })} /></Field></form>
      </Modal>

      <Modal open={!!selected} onClose={() => setSelected(null)} title={`Who works in ${selected?.name}`} desc="Super admins open every business, whether they are listed here or not.">
        <Stack gap={14}>
          <div className="ui-actions" style={{ flexWrap: "nowrap" }}>
            <Select aria-label="User to add" style={{ flex: 1 }} value={addUserId} onChange={(e) => setAddUserId(e.target.value)}>
              <option value="">Choose a user to add</option>
              {assignable.map((u) => <option key={u.id} value={u.id}>{u.username}{u.role === "super_admin" ? " (super admin)" : ""}</option>)}
            </Select>
            <Button onClick={handleAddMember} disabled={!addUserId}>Add</Button>
          </div>
          <div className="ui-frame">
            <Columns rows={members} rowKey={(m) => m.id} empty="Nobody has been added yet." cols={[
              { label: "User", strong: true, render: (m) => m.user.username }, { label: "Role", render: (m) => <RoleBadge role={m.user.role} /> },
              { label: "", num: true, render: (m) => <Button size="sm" variant="danger" onClick={() => handleRemoveMember(m)}>Remove</Button> },
            ]} />
          </div>
        </Stack>
      </Modal>
    </>
  );
}

// ── Users ────────────────────────────────────────────────────────────────────
function UsersSection({ businesses, onChanged, currentUserId }) {
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({ username: "", password: "", role: "business_user" });
  const [assignBiz, setAssignBiz] = useState(new Set()); // business ids to grant on create
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState(null);     // the user open in the dialog
  const [reset, setReset] = useState(null);       // { user, password } while a new password is typed

  const toggleAssignBiz = (id) => {
    setAssignBiz((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const bizName = useMemo(() => {
    const map = {};
    businesses.forEach((b) => { map[b.id] = b.name; });
    return map;
  }, [businesses]);

  const load = useCallback(async () => {
    try { setUsers(await listUsers()); }
    catch (e) { toast(e.message, "bad"); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!form.username.trim() || !form.password) return;
    setBusy(true);
    try {
      const payload = { username: form.username.trim(), password: form.password, role: form.role };
      // Business assignment only applies to business users (admins see all).
      if (form.role === "business_user" && assignBiz.size) {
        payload.business_ids = [...assignBiz];
      }
      await createUser(payload);
      setForm({ username: "", password: "", role: "business_user" });
      setAssignBiz(new Set());
      toast("User added.", "good");
      setAdding(false);
      await load();
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
    finally { setBusy(false); }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    try {
      await updateUser(reset.user.id, { password: reset.password });
      toast(`Password changed for ${reset.user.username}.`, "good");
      setReset(null);
    } catch (e) { toast(e.message, "bad"); }
  };

  const handleToggleRole = async (u) => {
    const newRole = u.role === "super_admin" ? "business_user" : "super_admin";
    if (!(await confirm(newRole === "super_admin"
      ? { title: `Make ${u.username} a super admin?`, body: "They will be able to open every business and every page, and manage users.", action: "Make admin" }
      : { title: `Make ${u.username} a business user?`, body: "They will only open the businesses they are added to.", action: "Make business user" }))) return;
    try {
      await updateUser(u.id, { role: newRole });
      toast("Role updated.", "good");
      await load();
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
  };

  const handleDelete = async (u) => {
    if (!(await confirm({ title: `Delete ${u.username}?`, body: "This can't be undone. To keep them out for now, suspend them instead.", action: "Delete", danger: true }))) return;
    try {
      await deleteUser(u.id);
      toast("User deleted.", "good");
      setOpenId(null);
      await load();
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
  };

  const handleToggleActive = async (u) => {
    const suspend = u.is_active !== false;
    if (suspend && !(await confirm({ title: `Suspend ${u.username}?`, body: "They are signed out at once, and can't log in until you activate them again.", action: "Suspend", danger: true }))) return;
    try {
      await updateUser(u.id, { is_active: !suspend });
      toast(`${u.username} ${suspend ? "suspended" : "reactivated"}.`, "good");
      await load();
      onChanged();
    } catch (e) { toast(e.message, "bad"); }
  };

  const open = users.find((u) => u.id === openId);
  const active = (u) => u.is_active !== false;
  const isSelf = open?.id === currentUserId;
  return (
    <>
      <Card pad={false} title={<>Users <Count>{users.length}</Count></>} desc="Everyone who can sign in."
        actions={<Button size="sm" variant="primary" icon="add" onClick={() => setAdding(true)}>Add user</Button>}>
        <Columns rows={users} rowKey={(u) => u.id} onRow={(u) => setOpenId(u.id)} minWidth={760} empty="No users yet." cols={[
          { label: "Number", num: true, muted: true, width: 80, render: (u) => u.id },
          { label: "Username", render: (u) => <><b>{u.username}</b>{u.id === currentUserId && <span className="ui-muted"> (you)</span>}{u.email && <div className="ui-small ui-muted">{u.email}</div>}</> },
          { label: "Role", nowrap: true, render: (u) => <RoleBadge role={u.role} /> },
          { label: "Status", nowrap: true, render: (u) => <Badge tone={active(u) ? "good" : "bad"}>{active(u) ? "Active" : "Suspended"}</Badge> },
          { label: "Businesses", render: (u) => (u.role === "super_admin" ? "All" : (u.business_ids || []).map((id) => bizName[id] || `Number ${id}`).join(", ") || "None") },
          { label: "", num: true, render: (u) => <Button size="sm" onClick={(e) => { e.stopPropagation(); setOpenId(u.id); }}>Manage</Button> },
        ]} />
      </Card>

      <Modal open={adding} busy={busy} onClose={() => setAdding(false)} title="Add a user"
        footer={<><Button onClick={() => setAdding(false)} disabled={busy}>Cancel</Button><Button type="submit" form="user-add" variant="primary" loading={busy} disabled={!form.username.trim() || !form.password}>Add user</Button></>}>
        <form id="user-add" onSubmit={handleCreate} autoComplete="off">
          <Stack gap={14}>
            <FieldGrid min={200}>
              <Field label="Username" required><Input autoFocus autoComplete="off" value={form.username} onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))} /></Field>
              <Field label="Password" required hint="At least 4 characters."><Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} /></Field>
            </FieldGrid>
            <Field label="Role" hint={form.role === "super_admin" ? "Opens every business and every page, and manages users." : "Opens only the businesses ticked below, and the pages allowed under Access."}>
              <Select value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}><option value="business_user">Business user</option><option value="super_admin">Super admin</option></Select>
            </Field>
            {form.role === "business_user" && (
              <section>
                <SectionTitle small desc={businesses.length ? undefined : "There are none yet. Add one first, or choose later."}>Businesses</SectionTitle>
                <div style={{ marginTop: 8 }}><BusinessTicks businesses={businesses} selected={assignBiz} onToggle={toggleAssignBiz} /></div>
              </section>
            )}
          </Stack>
        </form>
      </Modal>

      <Modal open={!!open} size="lg" onClose={() => setOpenId(null)} title={open && <>{open.username} <RoleBadge role={open.role} /> {!active(open) && <Badge tone="bad">Suspended</Badge>}</>}>
        {open && (
          <UserDetail user={open} businesses={businesses} onSaved={async () => { await load(); onChanged(); }}>
            <Button size="sm" icon="key" onClick={() => setReset({ user: open, password: "" })}>Change password</Button>
            <Button size="sm" onClick={() => handleToggleRole(open)}>{open.role === "super_admin" ? "Make business user" : "Make super admin"}</Button>
            <Button size="sm" onClick={() => handleToggleActive(open)} disabled={isSelf}>{active(open) ? "Suspend" : "Activate"}</Button>
            <Button size="sm" variant="danger" onClick={() => handleDelete(open)} disabled={isSelf}>Delete</Button>
            {isSelf && <span className="ui-small ui-muted">You can't suspend or delete your own account.</span>}
          </UserDetail>
        )}
      </Modal>

      <Modal open={!!reset} size="sm" onClose={() => setReset(null)} title={`New password for ${reset?.user.username}`}
        footer={<><Button onClick={() => setReset(null)}>Cancel</Button><Button type="submit" form="user-password" variant="primary" disabled={!reset?.password}>Change password</Button></>}>
        <form id="user-password" onSubmit={handleResetPassword}><Field label="New password" required hint="At least 4 characters."><Input autoFocus type="password" autoComplete="new-password" value={reset?.password || ""} onChange={(e) => setReset({ ...reset, password: e.target.value })} /></Field></form>
      </Modal>
    </>
  );
}

// ── Access control section ──────────────────────────────────────────────────
// Three scopes, most specific wins: a user's own rule beats their business's
// rule, which beats the global default. "No rule" is not the same as "no
// areas" — an empty selection clears the rule and falls back to the next level.

const SCOPES = [
  { id: "global",   label: "Everyone",   hint: "The rule for every user in every business, unless they have their own." },
  { id: "business", label: "Businesses", hint: "Applies to everyone working in that business." },
  { id: "user",     label: "Users",      hint: "Applies to one person, in every business." },
];

const ALL_NAV_PATHS = ALL_PERMISSIONS;

// Common starting points, so restricting someone to one job is a single click.
const PRESETS = [
  { label: "Everything", paths: () => ALL_NAV_PATHS },
  { label: "Labels only", paths: () => ["/labels"] },
  { label: "Labels and packing", paths: () => ["/labels", "/inventory-labels"] },
  { label: "Analytics only", paths: () => ["/", "/sku-analysis", "/daily-profit", "/return-analysis"] },
  { label: "Uploads only", paths: () => ["/upload"] },
];

function AccessSection() {
  const { refreshAccess } = useAccess();

  const [data, setData] = useState(null);
  const [scope, setScope] = useState("global");
  const [targetId, setTargetId] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await getNavAccess());
    } catch (e) {
      toast(e.message, "bad");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // The rule currently being edited, whatever the scope.
  const currentRule = useMemo(() => {
    if (!data) return null;
    if (scope === "global") return data.global;
    const list = scope === "business" ? data.businesses : data.users;
    return list.find((t) => t.id === targetId) || null;
  }, [data, scope, targetId]);

  // Reset the checkboxes whenever the target changes. An unconfigured target
  // starts with everything checked, mirroring what that target sees today.
  useEffect(() => {
    if (!currentRule) { setSelected(new Set()); setDirty(false); return; }
    setSelected(new Set(
      currentRule.configured ? currentRule.visible_paths : ALL_NAV_PATHS
    ));
    setDirty(false);
  }, [currentRule]);

  const isLocked = (path) => ALWAYS_VISIBLE_PATHS.includes(path);

  const toggle = (path) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(path) ? next.delete(path) : next.add(path);
      return next;
    });
    setDirty(true);
  };

  const apply = (paths) => { setSelected(new Set(paths)); setDirty(true); };

  const toggleGroup = (group) => {
    const paths = permissionRows(group).map((i) => i.path);
    const allOn = paths.every((p) => selected.has(p));
    setSelected((prev) => {
      const next = new Set(prev);
      paths.forEach((p) => (allOn ? next.delete(p) : next.add(p)));
      return next;
    });
    setDirty(true);
  };

  const save = async (paths) => {
    setBusy(true);
    try {
      await saveNavAccess({ scope, targetId, visiblePaths: paths });
      await load();
      // The rule may apply to whoever is signed in — re-resolve so the sidebar
      // reflects the change immediately instead of after a reload.
      await refreshAccess();
      setDirty(false);
      toast(paths.length ? "Access saved." : "Rule cleared.", "good");
    } catch (e) {
      toast(e.message, "bad");
    } finally {
      setBusy(false);
    }
  };

  const targetLabel =
    scope === "global" ? "Everyone"
      : currentRule ? (currentRule.name || currentRule.username)
        : null;

  const needsTarget = scope !== "global" && !currentRule;
  const targetIsSuperAdmin = scope === "user" && currentRule?.role === "super_admin";

  const targets = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const list = scope === "business" ? data.businesses : data.users;
    if (!q) return list;
    return list.filter((t) => (t.name || t.username || "").toLowerCase().includes(q));
  }, [data, scope, query]);

  if (!data) return <Card><Loading /></Card>;

  const pick = (id) => { setScope(id); setTargetId(null); setQuery(""); };
  const ruleCount = { business: data.businesses.filter((b) => b.configured).length, user: data.users.filter((u) => u.configured).length };
  const about = (t) => (scope !== "user" ? null
    : t.role === "super_admin" ? "Super admin, never restricted" : (t.businesses || []).map((b) => b.name).join(", ") || "No business");
  const clear = async () => {
    if (await confirm({ title: "Clear this rule?", body: scope === "global" ? "Everyone opens every page again." : `${targetLabel} goes back to following ${scope === "user" ? "their business's rule, or the one for everyone" : "the rule for everyone"}.`, action: "Clear rule" })) save([]);
  };

  const areas = targetIsSuperAdmin ? (
    <Card><EmptyState icon="shield" title={`${targetLabel} is a super admin`}>Super admins manage these rules, so they are never restricted. To restrict this person, make them a business user under Users first.</EmptyState></Card>
  ) : needsTarget ? (
    <Card><EmptyState icon="lock" title={scope === "business" ? "Choose a business" : "Choose a user"}>Then tick the pages {scope === "business" ? "its people" : "they"} can open.</EmptyState></Card>
  ) : (
    <Card title={<>{targetLabel} <Count>{selected.size} of {ALL_NAV_PATHS.length}</Count></>}
      desc={currentRule?.configured ? "Has its own rule. Only the ticked pages can be opened." : scope === "global" ? "No rule yet, so everyone opens every page." : scope === "business" ? "No rule of its own. It follows the one for everyone." : "No rule of their own. They follow their business, then the one for everyone."}
      actions={(
        <>
          {currentRule?.configured && <Button size="sm" onClick={clear} disabled={busy}>Clear rule</Button>}
          <Button size="sm" variant="primary" onClick={() => save([...selected])} disabled={!dirty} loading={busy}>Save</Button>
        </>
      )}>
      <Stack gap={16}>
        <div className="ui-actions">
          <span className="ui-small ui-muted">Tick</span>
          {PRESETS.map((p) => <Button key={p.label} size="sm" onClick={() => apply(p.paths())}>{p.label}</Button>)}
          <Button size="sm" onClick={() => apply([])}>Nothing</Button>
        </div>
        {dirty && selected.size === 0 && <Alert tone="info">Saving with nothing ticked clears the rule. It doesn't hide every page.</Alert>}
        <Grid min={230} gap={24}>
          {NAV_GROUPS.map((group) => {
            const rows = permissionRows(group);
            const allOn = rows.every((i) => selected.has(i.path));
            return (
              <section key={group.label}>
                <SectionTitle small actions={<Button size="sm" variant="quiet" onClick={() => toggleGroup(group)} aria-label={`${allOn ? "Untick" : "Tick"} all of ${group.label}`}>{allOn ? "Untick all" : "Tick all"}</Button>}>{group.label}</SectionTitle>
                <Stack gap={9} style={{ marginTop: 6 }}>
                  {rows.map((item) => (
                    <Checkbox key={item.path} checked={selected.has(item.path)} onChange={() => toggle(item.path)}
                      label={<span className="ui-inline"><Icon name={item.icon} size={16} /> {item.label}{isLocked(item.path) && <Icon name="lock" size={14} title="Only super admins open this, and they are never restricted" />}</span>} />
                  ))}
                </Stack>
              </section>
            );
          })}
        </Grid>
      </Stack>
    </Card>
  );

  return (
    <Stack>
      <Card title="Who can open what" desc="A user's own rule comes first, then their business's, then the one for everyone. Pages that aren't ticked are blocked on the server too, not just taken off the menu. Super admins are never restricted.">
        <Segmented label="Rules for" value={scope} onChange={pick} options={SCOPES.map((sc) => ({ value: sc.id, label: ruleCount[sc.id] ? `${sc.label} (${ruleCount[sc.id]} with a rule)` : sc.label }))} />
        <p className="ui-small ui-muted" style={{ marginTop: 8 }}>{SCOPES.find((sc) => sc.id === scope)?.hint}</p>
      </Card>
      {scope === "global" ? areas : (
        <div className="ui-pick">
          <Card pad={false} title={scope === "business" ? "Businesses" : "Users"}>
            <div className="ui-card__body"><SearchInput value={query} onChange={setQuery} placeholder={scope === "business" ? "Search businesses" : "Search users"} /></div>
            <List maxHeight={460} empty="Nothing matches that search.">
              {targets.map((t) => (
                <ListRow key={t.id} title={t.name || t.username} sub={about(t)} active={t.id === targetId} onClick={() => setTargetId(t.id)}
                  right={t.configured ? <Badge tone="brand">{(t.visible_paths || []).length} {(t.visible_paths || []).length === 1 ? "page" : "pages"}</Badge> : <span className="ui-small ui-muted">No rule</span>} />
              ))}
            </List>
          </Card>
          {areas}
        </div>
      )}
    </Stack>
  );
}

// ── The page ─────────────────────────────────────────────────────────────────
const TABS = [{ key: "businesses", label: "Businesses", icon: "business" }, { key: "users", label: "Users", icon: "group" }, { key: "access", label: "Access", icon: "lock" }];

export default function AdminPanel() {
  const { user, isSuperAdmin, refreshUser } = useAuth();
  const [tab, setTab] = useState("businesses");
  const [businesses, setBusinesses] = useState([]);
  const [users, setUsers] = useState([]);

  // Shared refresh: keep businesses+users lists (used for cross-references and
  // the switcher) and the auth user (switcher/permissions) in sync.
  const refreshShared = useCallback(async () => {
    try {
      const [bs, us] = await Promise.all([listBusinesses(), listUsers()]);
      setBusinesses(bs);
      setUsers(us);
    } catch {
      // each section shows its own errors
    }
    refreshUser();
  }, [refreshUser]);

  useEffect(() => { refreshShared(); }, [refreshShared]);

  if (!isSuperAdmin) return <Card><EmptyState icon="lock" title="Super admins only">Ask a super admin to change businesses, users or access.</EmptyState></Card>;

  return (
    <Stack>
      <PageHeader title="Admin panel" desc="Businesses, the people who use them, and the pages each can open." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="Admin panel" />
      {tab === "businesses" && <BusinessesSection users={users} onChanged={refreshShared} />}
      {tab === "users" && <UsersSection businesses={businesses} onChanged={refreshShared} currentUserId={user?.id} />}
      {tab === "access" && <AccessSection />}
    </Stack>
  );
}
