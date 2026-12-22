import React, { useCallback, useEffect, useState } from "react";
import { Badge, Card, Count, EmptyState, IconButton, List, ListRow, Loading, SearchInput } from "../../ui";
import { API } from "../../lib/apiBase";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");

/**
 * Every bulk listing sheet ever generated on this business: download the
 * exact same file again with no re-entry, or load it back into the form to
 * tweak and regenerate. Review status comes straight off the WorkerTask/
 * TaskListing rows the generation seeded, so it doubles as a quick read on
 * how much of a batch has cleared admin approval (and therefore been paid).
 *
 * Scoped to one platform via `platform`. It used to list every batch
 * regardless, so the Flipkart flow showed Meesho sheets alongside its own —
 * which is not just noise: a Meesho batch cannot be loaded back into the
 * Flipkart form at all, so every one of those rows was a dead end.
 */
export function BulkListingBatchesPanel({ refreshKey, onLoadToEdit, onDuplicate, platform }) {
  const [batches, setBatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState(null);
  const [search, setSearch] = useState("");

  // Searched server-side rather than filtering what's already here: the list
  // is capped at 500 rows, so the sheet being looked for may not be in the
  // page the client holds — and the match runs over every SKU in each sheet,
  // which the client payload doesn't carry in full either.
  const load = useCallback((term) => {
    setLoading(true);
    const params = new URLSearchParams();
    if (platform) params.set("platform", platform);
    const q = (term ?? "").trim();
    if (q) params.set("search", q);
    fetch(`${API}/bulk-listing/batches/?${params}`)
      .then((r) => r.json())
      .then((d) => setBatches(d.results || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [platform]);

  // Typing shouldn't fire a request per keystroke; an empty box reloads at
  // once so clearing it feels instant.
  useEffect(() => {
    const t = setTimeout(() => load(search), search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search, load, refreshKey]);

  const download = async (batch) => {
    setDownloadingId(batch.id);
    try {
      const res = await fetch(`${API}/bulk-listing/batches/${batch.id}/download/`);
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = batch.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setDownloadingId(null);
    }
  };

  const flipkart = platform === "flipkart";
  return (
    <Card pad={false} className="bl-side" title={<>{flipkart ? "Flipkart sheets" : "Meesho sheets"} <Count>{batches.length}</Count></>} desc="Every sheet made here. Download it again, or start from it.">
      <div className="ui-card__body"><SearchInput value={search} onChange={setSearch} placeholder="SKU id, file or category" /></div>
      {loading && !batches.length ? <Loading /> : batches.length === 0 ? (
        <EmptyState compact icon="doc" title={search.trim() ? "No sheet matches" : "None made yet"}>{search.trim() ? "The search covers the file name, the category and every SKU id in each sheet." : "Each sheet you generate is kept here."}</EmptyState>
      ) : (
        <List>
          {batches.map((b) => {
            const all = b.approved_count !== null && b.approved_count === b.total_count && b.total_count > 0;
            return (
              <ListRow key={b.id} title={<span style={{ wordBreak: "break-all" }}>{b.filename}</span>}
                sub={<>{b.first_sku_id}{b.row_count > 1 ? ` and ${b.row_count - 1} more` : ""}, {b.category_label || b.platform}<br />{day(b.created_at)}</>}>
                <div className="ui-actions ui-actions--between" style={{ marginTop: 6 }}>
                  {b.approved_count !== null ? <Badge tone={all ? "good" : "warn"}>{b.approved_count} of {b.total_count} approved</Badge> : <span />}
                  <span className="ui-inline" style={{ gap: 0 }}>
                    {/* A sheet's SKU ids are taken the moment it's made, so making it again under them is refused: copying is
                        usually what's wanted. With a sheet of your own loaded it brings only the details (see duplicateBatch). */}
                    {!flipkart && b.platform !== "flipkart" && <IconButton size="sm" icon="copy" label="Copy its details into the form" onClick={() => onDuplicate?.(b)} />}
                    {!flipkart && b.platform !== "flipkart" && <IconButton size="sm" icon="edit" label="Open it in the form" onClick={() => onLoadToEdit(b)} />}
                    <IconButton size="sm" icon="download" label="Download it again" onClick={() => download(b)} disabled={downloadingId === b.id} />
                  </span>
                </div>
              </ListRow>
            );
          })}
        </List>
      )}
    </Card>
  );
}
