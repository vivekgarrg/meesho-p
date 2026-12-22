import React, { useCallback, useEffect, useState } from "react";
import {
  Alert, Badge, Button, Card, Code, Columns, FileDrop, FilterChips, Icon, Input, Loading, Modal, Pagination, SearchInput, SelectionBar,
  Stack, Stat, StatGrid, Toolbar, num, toast,
} from "../../ui";
import { Link } from "react-router-dom";
import { API } from "../../lib/apiBase";
import { downloadFrom } from "../shared/MeeshoCatalog";

/*
 * Meesho inventory → Stock sheets: every product's stock on Meesho beside the
 * count you set yourself, kept up to date by the sync (or from an uploaded
 * sheet), and downloaded again as Meesho's own stock sheet.
 */

const PAGE_SIZE = 50;
const when = (iso) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const STOCK_TYPE = { IN_STOCK: ["good", "In stock"], OUT_OF_STOCK: ["bad", "Out of stock"] };

export function MeeshoInventoryTab() {
  const [items, setItems]           = useState([]);
  const [downloading, setDownloading] = useState(false);
  const [total, setTotal]           = useState(0);
  const [lowCount, setLowCount]     = useState(0);
  const [loading, setLoading]       = useState(false);
  const [uploading, setUploading]   = useState(false);
  const [saving, setSaving]         = useState(false);
  const [activeTab, setActiveTab]   = useState("low"); // "all" | "low"
  const [search, setSearch]         = useState("");
  const [page, setPage]             = useState(1);
  const [edits, setEdits]           = useState({});   // {id: value}
  const [savedIds, setSavedIds]     = useState(new Set());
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
    try {
      const res  = await fetch(`${API}/meesho-inventory/upload/`, { method: "POST", body: form });
      const data = await res.json();
      if (data.success) {
        toast(`Uploaded: ${data.created} new, ${data.updated} updated, ${data.skipped} skipped.`, "good");
        setShowUpload(false);
        setEdits({});
        setSavedIds(new Set());
        fetchData();
      } else {
        toast(data.error || "Upload failed.", "bad");
      }
    } catch {
      toast("Upload failed. Check your connection.", "bad");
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
      toast(`Stock saved for ${data.updated} ${data.updated === 1 ? "product" : "products"}.`, "good");
      fetchData();
    } catch {
      toast("Couldn't save the changes.", "bad");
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
    const res = await fetch(`${API}/meesho-live-inventory/refresh/`, { method: "POST" }).catch(() => null);
    if (!res || !res.ok) {
      const d = res ? await res.json().catch(() => ({})) : {};
      toast(d.error || "Couldn't start a sync.", "bad");
      return;
    }
    setSync((s) => ({ ...s, running: true }));
  };

  const handleDownload = () => {
    // Fetched, not opened as an address: the server only gives it to a signed-in request.
    setDownloading(true);
    downloadFrom("/meesho-inventory/download/", "meesho-stock.xlsx").catch((e) => toast(e.message, "bad")).finally(() => setDownloading(false));
  };

  // Pagination slice
  const pageItems = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const pendingCount = Object.keys(edits).length;
  const zero = items.filter((i) => i.system_stock_count === 0).length;
  const drop = <FileDrop onFiles={(f) => handleFile(f[0])} accept=".xlsx,.xls,.csv" busy={uploading} title="Drop Meesho's inventory sheet here, or choose it" hint="Excel or CSV, as downloaded from Meesho" />;

  return (
    <Stack>
      {sync?.connected && (
        <Alert tone={sync.last_status === "FAILED" ? "warn" : "info"} icon="refresh" title="Kept up to date from Meesho every half hour" actions={(
          <><Button size="sm" onClick={() => setShowUpload(true)}>Upload a sheet instead</Button><Button size="sm" icon="refresh" onClick={syncNow} loading={sync.running}>Sync now</Button></>
        )}>
          {sync.running ? "Syncing now." : sync.last_ok_at ? `Last synced ${when(sync.last_ok_at)}.` : "The first sync isn't done yet."}
          {sync.last_status === "FAILED" && <> The last try failed: {sync.last_message}</>}
        </Alert>
      )}
      {sync && !sync.connected && (
        <>
          <Alert tone="info"><Link to="/meesho/settings">Connect this business's Meesho account</Link> and this list keeps itself up to date, with no sheets to upload.</Alert>
          {drop}
        </>
      )}
      <Modal open={showUpload && !!sync?.connected} onClose={() => setShowUpload(false)} busy={uploading} title="Upload a stock sheet" desc="Adds new products and updates the ones already here.">{drop}</Modal>

      <StatGrid>
        <Stat label="Products" value={num(total)} />
        <Stat label="Low stock" sub="Fewer than 100" value={num(lowCount)} />
        <Stat label="Out of stock" value={num(zero)} tone={zero ? "bad" : undefined} />
      </StatGrid>

      <Card pad={false}>
        <Toolbar inCard right={<Button size="sm" icon="download" onClick={handleDownload} loading={downloading}>Download Excel</Button>}>
          <SearchInput value={search} onChange={setSearch} placeholder="Search catalog, product or style" />
          <FilterChips value={activeTab} onChange={setActiveTab} options={[{ value: "low", label: "Low stock", count: lowCount }, { value: "all", label: "All products", count: total }]} />
        </Toolbar>
        {loading && !items.length ? <Loading /> : (
          <Columns rows={pageItems} rowKey={(i) => i.id} minWidth={820}
            empty={total === 0 ? (sync?.connected ? "Nothing synced yet. Press Sync now." : "Nothing here yet. Upload a Meesho inventory sheet to start.") : search ? "No product matches." : "Nothing is low on stock."} cols={[
              { label: "Product", render: (i) => <><div className="ui-clip" style={{ maxWidth: 320 }} title={i.product_name}>{i.product_name}</div><Code muted>{i.style_id}</Code></> },
              { label: "Catalog", render: (i) => <><div className="ui-clip" style={{ maxWidth: 220 }} title={i.catalog_name}>{i.catalog_name}</div><Code muted>{i.catalog_id}</Code></> },
              { label: "Variation", nowrap: true, render: (i) => i.variation || "Free size" },
              { label: "On Meesho", nowrap: true, render: (i) => { const [tone, label] = STOCK_TYPE[i.stock_type] || ["neutral", i.stock_type]; return <Badge tone={tone}>{label}</Badge>; } },
              { label: "Meesho stock", num: true, strong: true, tone: (i) => ((i.system_stock_count ?? 0) === 0 ? "bad" : i.system_stock_count < 100 ? "warn" : undefined), render: (i) => num(i.system_stock_count ?? 0) },
              { label: "Your count", width: 150, render: (i) => (
                <span className="ui-inline">
                  <Input type="number" min={0} size="sm" aria-label={`Your count of ${i.style_id}`} value={edits[i.id] ?? i.seller_stock_count ?? ""} style={{ width: 96 }}
                    onChange={(e) => {
                      setEdits((prev) => ({ ...prev, [i.id]: e.target.value }));
                      setSavedIds((prev) => { const n = new Set(prev); n.delete(i.id); return n; });
                    }} />
                  {savedIds.has(i.id) && edits[i.id] === undefined && <span className="ui-good" title="Saved"><Icon name="check" size={16} /></span>}
                </span>
              ) },
            ]} />
        )}
        <Pagination page={page} pageSize={PAGE_SIZE} total={items.length} onChange={setPage} />
      </Card>

      <SelectionBar count={pendingCount} label={`${pendingCount} unsaved ${pendingCount === 1 ? "change" : "changes"}`} clearLabel="Discard" onClear={() => setEdits({})} disabled={saving}>
        <Button variant="primary" size="sm" icon="save" onClick={handleSave} loading={saving}>Save</Button>
      </SelectionBar>
    </Stack>
  );
}
