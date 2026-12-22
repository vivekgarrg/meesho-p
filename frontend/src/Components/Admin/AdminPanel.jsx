import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, C, Card, Field, Icon, Input, R, SectionTitle, Select, Table, Td, Th, confirm, useIsMobile } from "../../ui";
import { btn } from "../../legacy";
import { NAV_GROUPS, ALWAYS_VISIBLE_PATHS, ALL_PERMISSIONS } from "../../navConfig";

// The rows an access rule can switch: one per permission — a group whose pages
// share one (Meesho) shows a single row for all of them.
const permissionRows = (group) => group.items.filter((i) => !i.access || i.accessLabel)
  .map((i) => ({ ...i, path: i.access || i.path, label: i.accessLabel || i.label }));
import { useAuth } from "../../contexts/AuthContext";
import { useAccess } from "../../contexts/AccessContext";
import {
  listBusinesses, createBusiness, updateBusiness,
  listMembers, addMember, removeMember,
  listUsers, createUser, updateUser, deleteUser, updateUserBusinesses,
  getNavAccess, saveNavAccess,
} from "../../lib/adminApi";

// Format an ISO timestamp as a readable local date/time (or a dash when absent).
function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

// Small labelled read-only attribute tile used in the user detail panel.
function AttrTile({ label, children }) {
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md, padding: "8px 12px" }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: 3 }}>{label}</div>
      <div style={{ fontSize: 13, color: C.ink, fontWeight: 500 }}>{children}</div>
    </div>
  );
}

// ── Expanded per-user details + management panel ────────────────────────────
function UserDetailPanel({ user, businesses, onSaved, notify }) {
  const isMobile = useIsMobile();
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
      notify({ notice: "Profile updated." });
      onSaved();
    } catch (e) { notify({ error: e.message }); }
    finally { setSavingProfile(false); }
  };

  const saveBiz = async () => {
    setSavingBiz(true);
    try {
      await updateUserBusinesses(user.id, [...bizSel]);
      notify({ notice: "Businesses updated." });
      onSaved();
    } catch (e) { notify({ error: e.message }); }
    finally { setSavingBiz(false); }
  };


  return (
    <div style={{ background: C.subtle, border: `1px solid ${C.line}`, borderRadius: R.md, padding: 16, margin: "4px 0 8px" }}>
      {/* Attribute tiles */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 16 }}>
        <AttrTile label="User ID">#{user.id}</AttrTile>
        <AttrTile label="Role"><Badge tone={isAdmin ? "brand" : "info"}>{user.role}</Badge></AttrTile>
        <AttrTile label="Status"><Badge tone={user.is_active !== false ? "good" : "bad"}>{user.is_active !== false ? "Active" : "Suspended"}</Badge></AttrTile>
        <AttrTile label="Joined">{fmtDateTime(user.date_joined)}</AttrTile>
        <AttrTile label="Last sign-in">{user.last_login ? fmtDateTime(user.last_login) : "Never"}</AttrTile>
        <AttrTile label="Businesses">{isAdmin ? "All (admin)" : (user.business_ids || []).length}</AttrTile>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 16 }}>
        {/* Editable profile */}
        <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md, padding: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>Profile</span>
            <Button onClick={saveProfile} disabled={!profileDirty || savingProfile}
 variant="primary" size="sm">
              {savingProfile ? "Saving…" : "Save profile"}
            </Button>
          </div>
          <label className="ui-field__label">Email</label>
          <Input style={{ marginBottom: 8 }} type="email" placeholder="email@example.com"
            value={profile.email} onChange={(e) => setProfile((p) => ({ ...p, email: e.target.value }))} />
          <div style={{ display: "flex", gap: 8 }}>
            <Field label="First name" style={{ flex: 1 }}>
              <Input value={profile.first_name} onChange={(e) => setProfile((p) => ({ ...p, first_name: e.target.value }))} />
            </Field>
            <Field label="Last name" style={{ flex: 1 }}>
              <Input value={profile.last_name} onChange={(e) => setProfile((p) => ({ ...p, last_name: e.target.value }))} />
            </Field>
          </div>
        </div>

        {/* Businesses management */}
        <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md, padding: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>
              Businesses {!isAdmin && bizSel.size > 0 && <span style={{ color: C.info }}>· {bizSel.size}</span>}
            </span>
            {!isAdmin && (
              <Button onClick={saveBiz} disabled={!bizDirty || savingBiz}
 size="sm">
                {savingBiz ? "Saving…" : "Save businesses"}
              </Button>
            )}
          </div>
          {isAdmin ? (
            <p style={{ fontSize: 12, color: C.muted }}>Super admins can access <strong>every business</strong> — no assignment needed.</p>
          ) : businesses.length === 0 ? (
            <p style={{ fontSize: 12, color: C.faint }}>No businesses exist yet.</p>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, maxHeight: 150, overflowY: "auto" }}>
              {businesses.map((b) => {
                const on = bizSel.has(b.id);
                return (
                  <label key={b.id} style={{
                    display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer",
                    fontSize: 12, fontWeight: 500, padding: "4px 10px", borderRadius: R.lg,
                    border: `1px solid ${on ? C.info : C.line}`,
                    background: on ? C.infoSoft : C.surface, color: on ? C.info : C.ink2,
                  }}>
                    <input type="checkbox" checked={on} onChange={() => toggleBiz(b.id)} />
                    {b.name}
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Banner({ error, notice }) {
  if (!error && !notice) return null;
  const isErr = !!error;
  return (
    <Alert tone={isErr ? "bad" : "good"} style={{ marginBottom: 14 }}>
      {error || notice}
    </Alert>
  );
}

// ── Businesses section ────────────────────────────────────────────────────
function BusinessesSection({ users, onChanged, notify }) {
  const isMobile = useIsMobile();
  const [businesses, setBusinesses] = useState([]);
  const [newName, setNewName] = useState("");
  const [selected, setSelected] = useState(null);
  const [members, setMembers] = useState([]);
  const [addUserId, setAddUserId] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setBusinesses(await listBusinesses());
    } catch (e) {
      notify({ error: e.message });
    }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const loadMembers = useCallback(async (biz) => {
    setSelected(biz);
    setAddUserId("");
    try {
      setMembers(await listMembers(biz.id));
    } catch (e) {
      notify({ error: e.message });
    }
  }, [notify]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    try {
      await createBusiness(newName.trim());
      setNewName("");
      notify({ notice: "Business created." });
      await load();
      onChanged();
    } catch (e) { notify({ error: e.message }); }
    finally { setBusy(false); }
  };

  const handleRename = async (biz) => {
    const name = window.prompt("Rename business", biz.name);
    if (!name || name.trim() === biz.name) return;
    try {
      await updateBusiness(biz.id, { name: name.trim() });
      notify({ notice: "Business renamed." });
      await load();
      onChanged();
    } catch (e) { notify({ error: e.message }); }
  };

  const handleToggleActive = async (biz) => {
    try {
      await updateBusiness(biz.id, { is_active: !biz.is_active });
      notify({ notice: `Business ${biz.is_active ? "deactivated" : "activated"}.` });
      await load();
      onChanged();
    } catch (e) { notify({ error: e.message }); }
  };

  const handleAddMember = async () => {
    if (!addUserId) return;
    try {
      await addMember(selected.id, Number(addUserId));
      notify({ notice: "Member added." });
      await loadMembers(selected);
      onChanged();
    } catch (e) { notify({ error: e.message }); }
  };

  const handleRemoveMember = async (m) => {
    if (!(await confirm(`Remove ${m.user.username} from ${selected.name}?`))) return;
    try {
      await removeMember(selected.id, m.id);
      notify({ notice: "Member removed." });
      await loadMembers(selected);
      onChanged();
    } catch (e) { notify({ error: e.message }); }
  };

  const memberUserIds = new Set(members.map((m) => m.user.id));
  const assignable = users.filter((u) => !memberUserIds.has(u.id));

  return (
    <div style={{
      display: "grid",
      gridTemplateColumns: isMobile ? "1fr" : selected ? "1fr 1fr" : "1fr",
      gap: 20,
    }}>
      {/* minWidth: 0 — without it a grid item sizes to its content's
          min-content width, so the table inside widens the whole page
          instead of scrolling within its own wrapper. */}
      <Card style={{ minWidth: 0 }}>
        <SectionTitle count={businesses.length}>Businesses</SectionTitle>
        <form onSubmit={handleCreate} style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <Input style={{ flex: 1 }} placeholder="New business name"
            value={newName} onChange={(e) => setNewName(e.target.value)} />
          <Button icon="add" type="submit" disabled={busy} variant="primary">Add</Button>
        </form>

          <Table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <Th num>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {businesses.map((b) => (
                <tr key={b.id}
 style={{ background: selected?.id === b.id ? C.brandSoft : C.surface, cursor: "pointer" }}
                  onClick={() => loadMembers(b)}>
                  <td><strong>{b.name}</strong></td>
                  <td>
                    <Badge tone={b.is_active ? "good" : "neutral"}>{b.is_active ? "Active" : "Inactive"}</Badge>
                  </td>
                  <Td num>
                    <Button onClick={(e) => { e.stopPropagation(); handleRename(b); }} size="sm" style={{ marginRight: 6 }}>Rename</Button>
                    <Button onClick={(e) => { e.stopPropagation(); handleToggleActive(b); }} variant={b.is_active ? "danger" : "primary"} size="sm">
                      {b.is_active ? "Deactivate" : "Activate"}
                    </Button>
                  </Td>
                </tr>
              ))}
              {businesses.length === 0 && (
                <tr><Td colSpan={3} muted style={{ textAlign: "center" }}>No businesses yet</Td></tr>
              )}
            </tbody>
          </Table>

      </Card>

      {selected && (
        <Card>
          <SectionTitle count={members.length} actions={<button onClick={() => setSelected(null)} style={btn("ghost", "sm")}>Close</button>}>{`Members · ${selected.name}`}</SectionTitle>
          <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
            <Select style={{ flex: 1 }} value={addUserId} onChange={(e) => setAddUserId(e.target.value)}>
              <option value="">Select user to add…</option>
              {assignable.map((u) => (
                <option key={u.id} value={u.id}>{u.username} ({u.role === "super_admin" ? "admin" : "user"})</option>
              ))}
            </Select>
            <Button onClick={handleAddMember} disabled={!addUserId} >Add member</Button>
          </div>
          <Table>
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <Th num></Th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id}>
                  <td>{m.user.username}</td>
                  <td><Badge tone={m.user.role === "super_admin" ? "brand" : "info"}>{m.user.role}</Badge></td>
                  <Td num>
                    <Button onClick={() => handleRemoveMember(m)} variant="danger" size="sm">Remove</Button>
                  </Td>
                </tr>
              ))}
              {members.length === 0 && (
                <tr><Td colSpan={3} muted style={{ textAlign: "center" }}>No members</Td></tr>
              )}
            </tbody>
          </Table>
          <p style={{ fontSize: 11, color: C.faint, marginTop: 10 }}>
            Super admins can access every business regardless of membership.
          </p>
        </Card>
      )}
    </div>
  );
}

// ── Users section ─────────────────────────────────────────────────────────
function UsersSection({ businesses, onChanged, notify, currentUserId }) {
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({ username: "", password: "", role: "business_user" });
  const [assignBiz, setAssignBiz] = useState(new Set()); // business ids to grant on create
  const [busy, setBusy] = useState(false);
  const [expandedId, setExpandedId] = useState(null); // user row expanded into detail panel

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
    catch (e) { notify({ error: e.message }); }
  }, [notify]);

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
      notify({ notice: "User created." });
      await load();
      onChanged();
    } catch (e) { notify({ error: e.message }); }
    finally { setBusy(false); }
  };

  const handleResetPassword = async (u) => {
    const pw = window.prompt(`New password for ${u.username} (min 4 chars)`);
    if (!pw) return;
    try {
      await updateUser(u.id, { password: pw });
      notify({ notice: `Password reset for ${u.username}.` });
    } catch (e) { notify({ error: e.message }); }
  };

  const handleToggleRole = async (u) => {
    const newRole = u.role === "super_admin" ? "business_user" : "super_admin";
    if (!(await confirm(`Change ${u.username}'s role to ${newRole}?`))) return;
    try {
      await updateUser(u.id, { role: newRole });
      notify({ notice: "Role updated." });
      await load();
      onChanged();
    } catch (e) { notify({ error: e.message }); }
  };

  const handleDelete = async (u) => {
    if (!(await confirm(`Delete user ${u.username}? This cannot be undone.`))) return;
    try {
      await deleteUser(u.id);
      notify({ notice: "User deleted." });
      await load();
      onChanged();
    } catch (e) { notify({ error: e.message }); }
  };

  const handleToggleActive = async (u) => {
    const suspend = u.is_active !== false;
    const verb = suspend ? "Suspend" : "Reactivate";
    if (suspend && !(await confirm(
      `Suspend ${u.username}? They will be signed out immediately and cannot log in until reactivated.`
    ))) return;
    try {
      await updateUser(u.id, { is_active: !suspend });
      notify({ notice: `${u.username} ${suspend ? "suspended" : "reactivated"}.` });
      await load();
      onChanged();
    } catch (e) { notify({ error: e.message }); }
  };

  return (
    <Card>
      <SectionTitle count={users.length}>Users</SectionTitle>
      <form onSubmit={handleCreate} style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Input style={{ flex: "1 1 160px" }} placeholder="Username"
            value={form.username} onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))} />
          <Input style={{ flex: "1 1 160px" }} type="password" placeholder="Password"
            value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
          <Select style={{ flex: "0 0 160px" }} value={form.role}
            onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}>
            <option value="business_user">Business user</option>
            <option value="super_admin">Super admin</option>
          </Select>
          <Button icon="add" type="submit" disabled={busy} variant="primary">Create user</Button>
        </div>

        {/* Assign businesses at creation (business users only — admins see all). */}
        {form.role === "business_user" && (
          <div style={{ marginTop: 10, border: `1px solid ${C.line}`, borderRadius: R.md, padding: "10px 12px", background: C.subtle }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: C.ink2, marginBottom: 8 }}>
              Assign businesses to manage {assignBiz.size > 0 && <span style={{ color: C.info }}>· {assignBiz.size} selected</span>}
            </div>
            {businesses.length === 0 ? (
              <span style={{ fontSize: 12, color: C.faint }}>No businesses yet — create one first, or assign later.</span>
            ) : (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {businesses.map((b) => {
                  const on = assignBiz.has(b.id);
                  return (
                    <label key={b.id} style={{
                      display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer",
                      fontSize: 12, fontWeight: 500, padding: "4px 10px", borderRadius: R.lg,
                      border: `1px solid ${on ? C.info : C.line}`,
                      background: on ? C.infoSoft : C.surface, color: on ? C.info : C.ink2,
                    }}>
                      <input type="checkbox" checked={on} onChange={() => toggleAssignBiz(b.id)} />
                      {b.name}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </form>

        <Table>
          <thead>
            <tr>
              <th>Username</th>
              <th>Role</th>
              <th>Status</th>
              <th>Businesses</th>
              <Th num>Actions</Th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const active = u.is_active !== false;
              const isSelf = u.id === currentUserId;
              const expanded = expandedId === u.id;
              return (
              <React.Fragment key={u.id}>
              <tr style={{ opacity: active ? 1 : 0.6, background: expanded ? C.brandSoft : undefined }}>
                <td>
                  <button onClick={() => setExpandedId(expanded ? null : u.id)}
                    style={{ background: "none", border: "none", cursor: "pointer", color: C.faint, fontSize: 11, marginRight: 6, padding: 0 }}
                    title={expanded ? "Collapse" : "Show details"}>{<Icon name={expanded ? "down" : "right"} size={16} />}</button>
                  <strong>{u.username}</strong>
                  {isSelf && <span style={{ marginLeft: 6, fontSize: 11, color: C.faint }}>(you)</span>}
                </td>
                <td><Badge tone={u.role === "super_admin" ? "brand" : "info"}>{u.role}</Badge></td>
                <td><Badge tone={active ? "good" : "bad"}>{active ? "Active" : "Suspended"}</Badge></td>
                <td>
                  {u.role === "super_admin"
                    ? <span style={{ fontSize: 12, color: C.faint }}>all</span>
                    : (u.business_ids || []).length
                      ? (u.business_ids || []).map((id) => <span key={id} style={{ marginRight: 4 }}><Badge>{bizName[id] || `#${id}`}</Badge></span>)
                      : <span style={{ fontSize: 12, color: C.faint }}>—</span>}
                </td>
                <Td num>
                  <Button onClick={() => setExpandedId(expanded ? null : u.id)}
 variant={expanded ? "secondary" : "secondary"} size="sm" style={{ marginRight: 6 }}>
                    {expanded ? "Close" : "Manage"}
                  </Button>
                  <Button onClick={() => handleResetPassword(u)} size="sm" style={{ marginRight: 6 }}>Reset PW</Button>
                  <Button onClick={() => handleToggleRole(u)} size="sm" style={{ marginRight: 6 }}>
                    {u.role === "super_admin" ? "Make user" : "Make admin"}
                  </Button>
                  <Button onClick={() => handleToggleActive(u)} disabled={isSelf}
 variant={active ? "secondary" : "primary"} size="sm" style={{ marginRight: 6 }}
                    title={isSelf ? "You cannot suspend your own account" : undefined}>
                    {active ? "Suspend" : "Activate"}
                  </Button>
                  <Button onClick={() => handleDelete(u)} disabled={isSelf}
 variant="danger" size="sm">Delete</Button>
                </Td>
              </tr>
              {expanded && (
                <tr>
                  <td colSpan={5}>
                    <UserDetailPanel user={u} businesses={businesses}
                      notify={notify}
                      onSaved={async () => { await load(); onChanged(); }} />
                  </td>
                </tr>
              )}
              </React.Fragment>
              );
            })}
          </tbody>
        </Table>

    </Card>
  );
}

// ── Access control section ──────────────────────────────────────────────────
// Three scopes, most specific wins: a user's own rule beats their business's
// rule, which beats the global default. "No rule" is not the same as "no
// areas" — an empty selection clears the rule and falls back to the next level.

const SCOPES = [
  { id: "global",   label: "Everyone",   hint: "The default for every user in every business." },
  { id: "business", label: "Businesses", hint: "Applies to everyone working in that business." },
  { id: "user",     label: "Users",      hint: "Applies to one person, wherever they log in." },
];

const ALL_NAV_PATHS = ALL_PERMISSIONS;

// Common starting points, so restricting someone to one job is a single click.
const PRESETS = [
  { label: "Everything", paths: () => ALL_NAV_PATHS },
  { label: "Labels only", paths: () => ["/labels"] },
  { label: "Labels + packing", paths: () => ["/labels", "/inventory-labels"] },
  { label: "Analytics only", paths: () => ["/", "/sku-analysis", "/daily-profit", "/return-analysis"] },
  { label: "Uploads only", paths: () => ["/upload"] },
];

/** A row in the Businesses / Users picker. */
function TargetRow({ label, sub, configured, count, active, onClick }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left",
        padding: "9px 11px", borderRadius: R.md, cursor: "pointer", minWidth: 0,
        border: `1px solid ${active ? C.brand : C.line}`,
        background: active ? C.brandSoft : C.surface,
        marginBottom: 6,
      }}
 >
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{
          display: "block", fontSize: 13, fontWeight: 600,
          color: active ? C.brand : C.ink,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>
          {label}
        </span>
        {sub && (
          <span style={{
            display: "block", fontSize: 11, color: C.faint, marginTop: 1,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          }}>
            {sub}
          </span>
        )}
      </span>
      {configured
        ? <Badge color="orange">{count} areas</Badge>
        : <span style={{ fontSize: 11, color: C.faint, fontWeight: 600, flexShrink: 0 }}>INHERITS</span>}
    </button>
  );
}

function AccessSection({ notify }) {
  const isMobile = useIsMobile();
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
      notify({ error: e.message });
    }
  }, [notify]);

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
      notify({ notice: paths.length ? "Access updated." : "Rule cleared — this scope now inherits." });
    } catch (e) {
      notify({ error: e.message });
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

  if (!data) {
    return <Card style={{ fontSize: 13, color: C.muted }}>Loading access rules…</Card>;
  }

  const restrictedBusinesses = data.businesses.filter((b) => b.configured).length;
  const restrictedUsers = data.users.filter((u) => u.configured).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>

      {/* Scope picker + what's configured right now */}
      <Card>
        <SectionTitle count={data.global.configured ? "custom default" : "open by default"}>Access Control</SectionTitle>
        <p style={{ fontSize: 12, color: C.muted, marginBottom: 14, lineHeight: 1.6 }}>
          Choose which areas of the app each business and each user can reach.
          The most specific rule wins: <strong>a user's own rule</strong> beats
          <strong> their business's rule</strong>, which beats
          <strong> the default for everyone</strong>. Hidden areas are blocked on the
          server too, not just removed from the sidebar.
        </p>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {SCOPES.map((sc) => {
            const active = scope === sc.id;
            const badge =
              sc.id === "business" ? restrictedBusinesses
                : sc.id === "user" ? restrictedUsers
                  : null;
            return (
              <Button
                key={sc.id}
                onClick={() => { setScope(sc.id); setTargetId(null); setQuery(""); }}
                title={sc.hint}
 variant={active ? "primary" : "secondary"}
 >
                {sc.label}
                {badge ? (
                  <span style={{
                    fontSize: 11, fontWeight: 600, padding: "1px 6px", borderRadius: R.full,
                    background: active ? "rgba(255,255,255,0.25)" : C.brandSoft,
                    color: active ? C.onBrand : C.brand,
                  }}>
                    {badge} restricted
                  </span>
                ) : null}
              </Button>
            );
          })}
        </div>
        <p style={{ fontSize: 12, color: C.faint, marginTop: 10 }}>
          {SCOPES.find((sc) => sc.id === scope)?.hint}
        </p>
      </Card>

      <div style={{
        display: "grid",
        gridTemplateColumns: isMobile || scope === "global" ? "1fr" : "minmax(0, 280px) minmax(0, 1fr)",
        gap: 14, alignItems: "start",
      }}>
        {/* Target picker */}
        {scope !== "global" && (
          <Card style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: C.ink2, marginBottom: 10 }}>
              {scope === "business" ? "Select a business" : "Select a user"}
            </div>
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={scope === "business" ? "Search businesses…" : "Search users…"}
 size="sm" style={{ marginBottom: 10 }}
 />
            <div style={{ maxHeight: 420, overflowY: "auto", margin: "0 -2px", padding: "0 2px" }}>
              {targets.length === 0 && (
                <p style={{ fontSize: 12, color: C.faint }}>Nothing matches that search.</p>
              )}
              {targets.map((t) => (
                <TargetRow
                  key={t.id}
                  label={t.name || t.username}
                  sub={
                    scope === "user"
                      ? [
                          t.role === "super_admin" ? "Super admin · not restricted" : null,
                          (t.businesses || []).length
                            ? (t.businesses || []).map((b) => b.name).join(", ")
                            : "No business assigned",
                        ].filter(Boolean).join(" · ")
                      : null
                  }
                  configured={t.configured}
                  count={(t.visible_paths || []).length}
                  active={t.id === targetId}
                  onClick={() => setTargetId(t.id)}
 />
              ))}
            </div>
          </Card>
        )}

        {/* Area matrix */}
        <Card style={{ minWidth: 0 }}>
          {targetIsSuperAdmin ? (
            <div style={{ padding: "26px 4px", textAlign: "center" }}>
              <Icon name="shield" size={28} style={{ marginBottom: 8, marginInline: "auto" }} />
              <p style={{ fontSize: 14, fontWeight: 600, color: C.ink, marginBottom: 6 }}>
                {targetLabel} is a super admin
              </p>
              <p style={{ fontSize: 13, color: C.muted, lineHeight: 1.6, maxWidth: 380, margin: "0 auto" }}>
                Super admins are never restricted — they manage these rules, so limiting
                one could lock them out of the screen needed to undo it. To restrict this
                person, change their role to Business User under <strong>Users</strong> first.
              </p>
            </div>
          ) : needsTarget ? (
            <div style={{ padding: "26px 4px", textAlign: "center" }}>
              <div style={{ fontSize: 24, marginBottom: 8 }}>{scope === "business" ? "" : ""}</div>
              <p style={{ fontSize: 13, color: C.muted }}>
                Pick {scope === "business" ? "a business" : "a user"} to set what they can see.
              </p>
            </div>
          ) : (
            <>
              <SectionTitle count={`${selected.size}/${ALL_NAV_PATHS.length}`} actions={
                  <button
                    onClick={() => save([...selected])}
                    disabled={busy || !dirty}
                    style={btn(dirty ? "primary" : "ghost", "sm")}
 >
                    {busy ? "Saving…" : dirty ? "Save changes" : "Saved"}
                  </button>
                }>{`Areas for ${targetLabel}`}</SectionTitle>

              {/* Where this target's access comes from right now */}
              <div style={{
                display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
                padding: "8px 11px", borderRadius: R.md, marginBottom: 12,
                background: currentRule?.configured ? C.brandSoft : C.subtle,
                border: `1px solid ${currentRule?.configured ? C.brandLine : C.line}`,
              }}>
                <span style={{ fontSize: 12, color: C.ink2, fontWeight: 500 }}>
                  {currentRule?.configured
                    ? `Custom rule active — ${(currentRule.visible_paths || []).length} area(s).`
                    : scope === "global"
                      ? "No default set — everyone sees every area."
                      : scope === "business"
                        ? "No rule — this business follows the default for everyone."
                        : "No rule — this user follows their business, then the default."}
                </span>
                {currentRule?.configured && (
                  <Button
                    onClick={async () => {
                      if (!(await confirm(
                        scope === "global"
                          ? "Clear the default so everyone sees every area again?"
                          : `Clear this rule? ${targetLabel} will fall back to the next level.`
                      ))) return;
                      save([]);
                    }}
                    disabled={busy}
 size="sm"
 >
                    Clear rule
                  </Button>
                )}
              </div>

              {/* Presets */}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: C.faint, alignSelf: "center", marginRight: 2 }}>
                  QUICK SET
                </span>
                {PRESETS.map((preset) => (
                  <Button key={preset.label} onClick={() => apply(preset.paths())}
 size="sm">
                    {preset.label}
                  </Button>
                ))}
                <Button onClick={() => apply([])} size="sm">
                  Clear all
                </Button>
              </div>

              <div style={{
                display: "grid",
                gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 12,
              }}>
                {NAV_GROUPS.map((group) => {
                  const rows = permissionRows(group);
                  const paths = rows.map((i) => i.path);
                  const onCount = paths.filter((p) => selected.has(p)).length;
                  return (
                    <div key={group.label} style={{ border: `1px solid ${C.line}`, borderRadius: R.md, padding: "11px 13px", minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 9 }}>
                        <span style={{ width: 8, height: 8, borderRadius: "50%", background: group.color, flexShrink: 0 }} />
                        <span style={{ fontSize: 11, fontWeight: 600, color: C.ink2, flex: 1, minWidth: 0 }}>
                          {group.label}
                        </span>
                        <button
                          onClick={() => toggleGroup(group)}
                          style={{ background: "none", border: "none", cursor: "pointer", fontSize: 11, fontWeight: 600, color: C.faint, padding: 0 }}
 >
                          {onCount === paths.length ? "NONE" : "ALL"}
                        </button>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        {rows.map((item) => {
                          const locked = isLocked(item.path);
                          return (
                            <label
                              key={item.path}
                              title={locked ? "Only super admins can reach this, and they are never restricted" : undefined}
                              style={{
                                display: "flex", alignItems: "center", gap: 9, minWidth: 0,
                                fontSize: 13, color: C.ink2, cursor: "pointer",
                                padding: "3px 5px", borderRadius: R.sm,
                              }}
 >
                              <input
                                type="checkbox"
                                checked={selected.has(item.path)}
                                onChange={() => toggle(item.path)}
 />
                              <span style={{ fontSize: 14, width: 18, textAlign: "center", flexShrink: 0 }}>{item.icon}</span>
                              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {item.label}
                              </span>
                              {locked && <Icon name="lock" size={15} style={{ color: C.faint }} />}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <p style={{ fontSize: 12, color: C.faint, marginTop: 14, lineHeight: 1.6 }}>
                Unchecking everything and saving clears the rule rather than hiding
                everything — use it to hand access back to the level above.
                Rules apply to business users; super admins are never restricted.
              </p>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

// ── Admin panel root ────────────────────────────────────────────────────────
export default function AdminPanel() {
  const { user, isSuperAdmin, refreshUser } = useAuth();
  const [tab, setTab] = useState("businesses");
  const [businesses, setBusinesses] = useState([]);
  const [users, setUsers] = useState([]);
  const [msg, setMsg] = useState({ error: "", notice: "" });

  const notify = useCallback((m) => {
    setMsg({ error: m.error || "", notice: m.notice || "" });
    if (m.notice) setTimeout(() => setMsg((cur) => (cur.notice === m.notice ? { error: "", notice: "" } : cur)), 3000);
  }, []);

  // Shared refresh: keep businesses+users lists (used for cross-references and
  // the switcher) and the auth user (switcher/permissions) in sync.
  const refreshShared = useCallback(async () => {
    try {
      const [bs, us] = await Promise.all([listBusinesses(), listUsers()]);
      setBusinesses(bs);
      setUsers(us);
    } catch {
      // section-level errors already surface via notify
    }
    refreshUser();
  }, [refreshUser]);

  useEffect(() => { refreshShared(); }, [refreshShared]);

  if (!isSuperAdmin) {
    return (
      <Card style={{ maxWidth: 480 }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: C.ink, marginBottom: 8 }}>Admin Panel</h2>
        <p style={{ fontSize: 13, color: C.muted }}>You need super-admin access to view this page.</p>
      </Card>
    );
  }

  const TabBtn = ({ id, label }) => (
    <Button onClick={() => setTab(id)}
 variant={tab === id ? "primary" : "secondary"}>{label}</Button>
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18, flexWrap: "wrap" }}>
        <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink }}>Admin Panel</h1>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <TabBtn id="businesses" label="Businesses & Members" />
          <TabBtn id="users" label="Users" />
          <TabBtn id="access" label="Access Control" />
        </div>
      </div>

      <Banner error={msg.error} notice={msg.notice} />

      {tab === "businesses" && (
        <BusinessesSection users={users} onChanged={refreshShared} notify={notify} />
      )}
      {tab === "users" && (
        <UsersSection businesses={businesses} onChanged={refreshShared} notify={notify} currentUserId={user?.id} />
      )}
      {tab === "access" && (
        <AccessSection notify={notify} />
      )}
    </div>
  );
}
