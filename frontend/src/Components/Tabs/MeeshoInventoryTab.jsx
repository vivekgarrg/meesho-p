import React, { useState, useEffect, useRef, useCallback } from "react";
import { Badge, Button, C, Card, Icon, Input, Loading, MONO, R, SHADOW, Spinner, Table, Td } from "../../ui";
import { API } from "../../lib/apiBase";
import { Tooltip } from "@mui/material";

const PAGE_SIZE = 50;

function StatPill({ label, value, accent }) {
  return (
    <div style={{
      background: C.surface, border: `1px solid ${C.line}`,
      borderRadius: R.lg, padding: "14px 22px",
      display: "flex", flexDirection: "column", gap: 4, minWidth: 140,
    }}>
      <span style={{ fontSize: 11, fontWeight: 600, color: C.faint }}>{label}</span>
      <span style={{ fontSize: 24, fontWeight: 600, color: C.ink }}>{value ?? "—"}</span>
    </div>
  );
}

export function MeeshoInventoryTab() {
  const [items, setItems]           = useState([]);
  const [total, setTotal]           = useState(0);
  const [lowCount, setLowCount]     = useState(0);
  const [loading, setLoading]       = useState(false);
  const [uploading, setUploading]   = useState(false);
  const [saving, setSaving]         = useState(false);
  const [activeTab, setActiveTab]   = useState("low"); // "all" | "low"
  const [search, setSearch]         = useState("");
  const [page, setPage]             = useState(1);
  const [uploadMsg, setUploadMsg]   = useState(null); // {type, text}
  const [edits, setEdits]           = useState({});   // {id: value}
  const [savedIds, setSavedIds]     = useState(new Set());
  const fileRef                     = useRef();
  const [dragging, setDragging]     = useState(false);
  const [sync, setSync]             = useState(null);   // kept up to date from the Meesho panel?
  const [showUpload, setShowUpload] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (activeTab === "low") params.set("low_stock", "1");
      if (search.trim())       params.set("q", search.trim());
      const res  = await fetch(`${API}/meesho-inventory/?${params}`);
      const data = await res.json();
      setItems(data.items || []);
      setTotal(data.total ?? 0);
      setLowCount(data.low_stock_count ?? 0);
      setSync(data.sync || null);
    } finally {
      setLoading(false);
    }
  }, [activeTab, search]);

  useEffect(() => { fetchData(); }, [fetchData]);
  useEffect(() => { setPage(1); }, [activeTab, search]);

  const handleFile = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    setUploading(true);
    setUploadMsg(null);
    try {
      const res  = await fetch(`${API}/meesho-inventory/upload/`, { method: "POST", body: form });
      const data = await res.json();
      if (data.success) {
        setUploadMsg({ type: "success", text: `Uploaded — ${data.created} new, ${data.updated} updated, ${data.skipped} skipped.` });
        setEdits({});
        setSavedIds(new Set());
        fetchData();
      } else {
        setUploadMsg({ type: "error", text: data.error || "Upload failed." });
      }
    } catch {
      setUploadMsg({ type: "error", text: "Network error during upload." });
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    const pending = Object.entries(edits).map(([id, val]) => ({
      id: Number(id),
      seller_stock_count: val === "" ? null : Number(val),
    }));
    if (!pending.length) return;
    setSaving(true);
    try {
      const res  = await fetch(`${API}/meesho-inventory/`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pending),
      });
      const data = await res.json();
      setSavedIds(prev => {
        const next = new Set(prev);
        pending.forEach(p => next.add(p.id));
        return next;
      });
      setEdits({});
      setUploadMsg({ type: "success", text: `Saved ${data.updated} stock update(s).` });
      fetchData();
    } catch {
      setUploadMsg({ type: "error", text: "Failed to save changes." });
    } finally {
      setSaving(false);
    }
  };

  // While the sync worker reads the panel, check back until it's done.
  useEffect(() => {
    if (!sync?.running) return undefined;
    const t = setTimeout(fetchData, 5000);
    return () => clearTimeout(t);
  }, [sync, fetchData]);

  const syncNow = async () => {
    setUploadMsg(null);
    const res = await fetch(`${API}/meesho-live-inventory/refresh/`, { method: "POST" }).catch(() => null);
    if (!res || !res.ok) {
      const d = res ? await res.json().catch(() => ({})) : {};
      setUploadMsg({ type: "error", text: d.error || "Couldn't start a sync." });
      return;
    }
    setSync((s) => ({ ...s, running: true }));
  };

  const handleDownload = () => {
    window.location.href = `${API}/meesho-inventory/download/`;
  };

  // Pagination slice
  const pageItems = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));

  const stockColor = (n) => {
    if (n === 0)   return C.bad;
    if (n < 20)    return "#E11D48";
    if (n < 50)    return C.warn;
    if (n < 100)   return "#D97706";
    return C.good;
  };

  const pendingCount = Object.keys(edits).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>

      {/* ── Header ── */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Icon name="inventory" size={24} style={{ color: C.brand }} />
          <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink }}>Meesho Inventory</h1>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          {pendingCount > 0 && (
            <Button onClick={handleSave} disabled={saving} variant="primary">
              {saving ? <Spinner size={14} /> : <Icon name="save" size={16} />}
              &nbsp;Save {pendingCount} change{pendingCount !== 1 ? "s" : ""}
            </Button>
          )}
          <Button onClick={handleDownload} variant="soft">
            <Icon name="download" size={16} />&nbsp;Download Excel
          </Button>
        </div>
      </div>

      {/* ── Kept in step with the Meesho panel ── */}
      {sync?.connected && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "12px 16px", borderRadius: R.lg,
          background: C.goodSoft, border: `1px solid ${C.goodLine}`, color: C.good, fontSize: 13 }}>
          <Icon name="checkCircle" size={20} style={{ color: C.good }} />
          <span style={{ flex: 1, minWidth: 220 }}>
            <b>Synced from Meesho</b> — catalog IDs, products, variations and stock update by themselves every half hour; no sheet to upload.
            {" "}{sync.running ? "Syncing now…" : sync.last_ok_at ? `Last synced ${new Date(sync.last_ok_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}.` : "First sync not done yet."}
            {sync.last_status === "FAILED" && <span style={{ color: C.bad }}> Last attempt failed: {sync.last_message}</span>}
          </span>
          <Button icon="refresh" onClick={syncNow} disabled={sync.running} size="sm">
            {sync.running ? <Spinner size={12} /> : ""}&nbsp;Sync now
          </Button>
          <Button onClick={() => setShowUpload((v) => !v)} size="sm">
            {showUpload ? "Hide upload" : "Upload a sheet instead"}
          </Button>
        </div>
      )}
      {sync && !sync.connected && (
        <div style={{ fontSize: 13, color: C.muted }}>
          Connect this business's Meesho account on <a href="/meesho/settings" style={{ color: C.brand, fontWeight: 600 }}>Meesho → Settings</a> and this list keeps itself up to date — no more sheet uploads.
        </div>
      )}

      {/* ── Upload card ── */}
      {(!sync?.connected || showUpload) && <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]); }}
        onClick={() => fileRef.current?.click()}
        style={{
          border: `2px dashed ${dragging ? C.brand : C.line}`,
          borderRadius: R.lg, padding: "28px 20px",
          background: dragging ? C.brandSoft : C.subtle,
          textAlign: "center", cursor: "pointer",
        }}
 >
        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }}
          onChange={(e) => handleFile(e.target.files[0])} />
        {uploading ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
            <Spinner size={20} />
            <span style={{ color: C.muted, fontSize: 14 }}>Uploading…</span>
          </div>
        ) : (
          <>
            <Icon name="upload" size={36} style={{ color: C.lineStrong, marginBottom: 6 }} />
            <p style={{ fontSize: 14, fontWeight: 500, color: C.ink2 }}>Drop Meesho Inventory Excel here, or click to browse</p>
            <p style={{ fontSize: 12, color: C.faint, marginTop: 4 }}>Supports .xlsx / .xls / .csv — matches Meesho stock upload format</p>
          </>
        )}
      </div>}

      {/* ── Upload message ── */}
      {uploadMsg && (
        <div style={{
          padding: "12px 18px", borderRadius: R.md, fontSize: 13, fontWeight: 500,
          background: uploadMsg.type === "success" ? C.goodSoft : C.badSoft,
          color:      uploadMsg.type === "success" ? C.good       : C.bad,
          border: `1px solid ${uploadMsg.type === "success" ? C.goodLine : C.badLine}`,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          {uploadMsg.type === "success"
            ? <Icon name="checkCircle" size={20} />
            : <Icon name="alert" size={20} />}
          {uploadMsg.text}
          <button onClick={() => setUploadMsg(null)} style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: 16 }}>×</button>
        </div>
      )}

      {/* ── Stats ── */}
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        <StatPill label="Total Products"   value={total}    accent={C.brand} />
        <StatPill label="Low Stock (<100)" value={lowCount} accent={C.warn} />
        <StatPill label="Zero Stock"       value={items.filter(i => i.system_stock_count === 0).length || (activeTab === "all" ? undefined : undefined)} accent={C.bad} />
      </div>

      {/* ── Tab switcher + search ── */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div style={{ display: "flex", gap: 4, background: C.sunken, borderRadius: R.md, padding: 4 }}>
          {[
            { id: "low", label: `⚠ Low Stock (<100)`, count: lowCount },
            { id: "all", label: "All Products",        count: total },
          ].map(t => (
            <Button key={t.id} onClick={() => setActiveTab(t.id)} variant={activeTab === t.id ? "primary" : "secondary"} size="sm">
              {t.label}&nbsp;
              <span style={{
                background: activeTab === t.id ? "rgba(255,255,255,0.25)" : C.line,
                color: activeTab === t.id ? C.onBrand : C.muted,
                borderRadius: R.md, padding: "1px 7px", fontSize: 11, fontWeight: 600,
              }}>{t.count}</span>
            </Button>
          ))}
        </div>

        <div style={{ position: "relative", minWidth: 260 }}>
          <Icon name="search" size={20} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: C.faint }} />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search catalog / product / style…"
 />
        </div>
      </div>

      {/* ── Table ── */}
      <Card pad={false}>
        {loading ? (
          <Loading />
        ) : (
          <>

              <Table>
                <thead>
                  <tr>
                    {["#", "Catalog", "Product / Style ID", "Variation", "Stock Type", "System Stock", "Your Stock Count"].map(h => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {pageItems.length === 0 ? (
                    <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>
                      {total === 0 ? (sync?.connected ? "Nothing synced yet — press Sync now" : "No inventory data — upload a Meesho inventory sheet to get started") : "No results matching your search"}
                    </Td></tr>
                  ) : pageItems.map((item, idx) => {
                    const globalIdx = (page - 1) * PAGE_SIZE + idx;
                    const sysStock  = item.system_stock_count ?? 0;
                    const editVal   = edits[item.id];
                    const isSaved   = savedIds.has(item.id);
                    const hasEdit   = editVal !== undefined;
                    const displaySeller = hasEdit ? editVal : (item.seller_stock_count ?? "");

                    return (
                      <tr key={item.id}>
                        <Td muted style={{ width: 40 }}>{item.serial_no}</Td>

                        {/* Catalog */}
                        <td style={{ maxWidth: 180 }}>
                          <div style={{ fontWeight: 500, color: C.ink2, fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 170 }}
                            title={item.catalog_name}>
                            {item.catalog_name}
                          </div>
                          <div style={{ fontSize: 11, color: C.faint, fontFamily: MONO }}>{item.catalog_id}</div>
                        </td>

                        {/* Product / Style */}
                        <td style={{ maxWidth: 260 }}>
                          <div style={{ fontSize: 12, color: C.ink2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 250 }}
                            title={item.product_name}>
                            {item.product_name}
                          </div>
                          <div style={{ fontSize: 11, fontFamily: MONO, color: C.brand, background: C.brandSoft, display: "inline-block", padding: "1px 5px", borderRadius: R.sm, marginTop: 2 }}>
                            {item.style_id}
                          </div>
                        </td>

                        {/* Variation */}
                        <td>
                          <Badge>{item.variation || "Free Size"}</Badge>
                        </td>

                        {/* Stock type */}
                        <td>
                          <Badge tone={item.stock_type === "IN_STOCK" ? "good" : item.stock_type === "OUT_OF_STOCK" ? "bad" : "neutral"}>
                            {item.stock_type}
                          </Badge>
                        </td>

                        {/* System stock */}
                        <td>
                          <span style={{
                            fontWeight: 600, fontSize: 14,
                            color: stockColor(sysStock),
                          }}>
                            {sysStock.toLocaleString()}
                          </span>
                          {sysStock < 100 && (
                            <Icon name="alert" size={14} style={{ color: C.warn, marginLeft: 4, verticalAlign: "middle" }} />
                          )}
                        </td>

                        {/* Editable seller stock */}
                        <td style={{ width: 160 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <Input
                              type="number"
                              min={0}
                              value={displaySeller}
                              placeholder="—"
                              onChange={e => {
                                setEdits(prev => ({ ...prev, [item.id]: e.target.value }));
                                setSavedIds(prev => { const s = new Set(prev); s.delete(item.id); return s; });
                              }}
 size="sm" mono style={{ width: 90 }}
 />
                            {isSaved && !hasEdit && (
                              <Tooltip title="Saved">
                                <Icon name="checkCircle" size={16} style={{ color: C.good }} />
                              </Tooltip>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>


            {/* Pagination */}
            {items.length > PAGE_SIZE && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 20px", borderTop: `1px solid ${C.sunken}` }}>
                <span style={{ fontSize: 12, color: C.faint }}>
                  {Math.min((page - 1) * PAGE_SIZE + 1, items.length)}–{Math.min(page * PAGE_SIZE, items.length)} of {items.length}
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  <Button icon="back" onClick={() => setPage(p => p - 1)} disabled={page === 1} size="sm">Prev</Button>
                  <span style={{ fontSize: 12, color: C.muted, padding: "0 6px", alignSelf: "center" }}>Page {page} / {totalPages}</span>
                  <Button iconRight="next" onClick={() => setPage(p => p + 1)} disabled={page >= totalPages} size="sm">Next</Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>

      {/* ── Sticky save bar ── */}
      {pendingCount > 0 && (
        <div style={{
          position: "fixed", bottom: 24, right: 32,
          background: C.brand, color: C.onBrand,
          borderRadius: R.lg, padding: "14px 24px",
          boxShadow: SHADOW.pop,
          display: "flex", alignItems: "center", gap: 14, zIndex: 999,
        }}>
          <span style={{ fontSize: 13, fontWeight: 500 }}>{pendingCount} unsaved change{pendingCount !== 1 ? "s" : ""}</span>
          <button onClick={handleSave} disabled={saving} style={{
            background: C.surface, color: C.brand, border: "none",
            borderRadius: R.md, padding: "7px 18px", fontWeight: 600,
            cursor: "pointer", fontSize: 13,
          }}>
            {saving ? "Saving…" : "Save All"}
          </button>
          <button onClick={() => setEdits({})} style={{
            background: "rgba(255,255,255,0.15)", color: C.onBrand, border: "none",
            borderRadius: R.md, padding: "7px 12px", cursor: "pointer",
            fontSize: 13,
          }}>Discard</button>
        </div>
      )}
    </div>
  );
}
