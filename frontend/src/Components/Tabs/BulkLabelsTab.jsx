import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Badge, Button, C, Card, Chip, Icon, IconButton, Input, MONO, Spinner, StatGrid, Table, Td, Th, Tooltip, confirm, num, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Tabs, Tab } from '@mui/material';
import { ParentSkuCell } from './ParentLinkInline';
import { PlatformToggle, SkippedPagesNote, PLATFORMS, useLabelPlatform } from '../shared/Platform';

/*
 * BULK LABELS (shown to the user simply as "Labels")
 *
 * A separate tab from the single-file Labels view, for the case that one
 * doesn't cover: several exported label PDFs (e.g. one per Meesho supplier
 * account) that need to become one merged, business-sorted batch instead of
 * several separate uploads. Calls its own endpoint (bulk-labels/parse/) —
 * the existing Labels tab and its endpoint are untouched by this file; that
 * route just isn't linked from the sidebar any more (see navConfig.js).
 *
 * The response shape here is almost identical to the single-file endpoint's
 * (same per_business / ambiguous_skus / sku_table fields), since the backend
 * merges every uploaded file into one PDF before doing anything else — the
 * one difference is `sorted_pdf_b64` in place of `cropped_pdf_b64`: pages are
 * still reordered most-dispatched-first, but never cropped, since this batch
 * is meant to go straight to print exactly as Meesho generated each page.
 */

function pad2(n) {
  return String(n).padStart(2, '0');
}
function toLocalISO(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// A "processing day" runs 1 pm to 1 pm, not midnight-to-midnight: labels
// downloaded late at night and the rest packed the next morning before 1 pm
// are one night's work, so both should default to the same batch date. Only
// once it's past 1 pm does the default roll over to the new calendar day.
function businessDateISO() {
  const now = new Date();
  if (now.getHours() < 13) now.setDate(now.getDate() - 1);
  return toLocalISO(now);
}

function downloadSortedPDF(b64, label) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `labels_sorted_${label || 'bulk'}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Extract just `pages` (0-based positions within sorted_pdf_b64) from the
 * batch's PDF and download the result — shared by the per-parent-group and
 * per-AWB download buttons below. */
async function extractAndDownload(pdfB64, pages, filename) {
  const res = await fetch(`${API}/bulk-labels/extract/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pdf_b64: pdfB64, pages }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.pdf_b64) throw new Error(data.error || 'Could not extract those pages.');
  downloadSortedPDF(data.pdf_b64, filename);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Draws today's KPI summary as a 4×6in dispatch label (300dpi -> 1200x1800px,
 * the same physical size as the shipping labels this tab already prints) so
 * it can be stuck on the outgoing bag or shared as a quick end-of-day count.
 * Pure canvas — no PDF/image library needed for something this simple, and
 * a PNG prints true-to-size at "actual size" / 100% scale on any printer.
 */
function drawDispatchLabelCanvas(todaySummary) {
  const DPI = 300;
  const W = 4 * DPI;
  const H = 6 * DPI;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const orange = C.brand;
  const gray800 = C.ink;
  const gray500 = C.muted;
  const gray300 = C.lineStrong;
  const orangeLight = C.brandSoft;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  const M = 60; // print margin

  // Cut-line border, like a real shipping label
  ctx.strokeStyle = gray300;
  ctx.setLineDash([10, 8]);
  ctx.lineWidth = 3;
  ctx.strokeRect(M / 2, M / 2, W - M, H - M);
  ctx.setLineDash([]);

  let y = M + 60;

  ctx.fillStyle = orange;
  ctx.font = '900 64px system-ui, Helvetica, Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('RUDAM', M, y);

  ctx.fillStyle = gray500;
  ctx.font = '700 26px system-ui, Helvetica, Arial, sans-serif';
  ctx.fillText('DISPATCH SUMMARY', M, y + 42);

  y += 90;
  ctx.strokeStyle = orange;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(M, y);
  ctx.lineTo(W - M, y);
  ctx.stroke();

  y += 60;
  const dateLabel = todaySummary?.business_date
    ? new Date(todaySummary.business_date).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  ctx.fillStyle = gray800;
  ctx.font = '600 32px system-ui, Helvetica, Arial, sans-serif';
  ctx.fillText(dateLabel, M, y);

  // Big total, centered
  y += 130;
  ctx.fillStyle = gray500;
  ctx.font = '700 24px system-ui, Helvetica, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('LABELS PROCESSED TODAY', W / 2, y);

  y += 150;
  ctx.fillStyle = orange;
  ctx.font = '900 220px monospace';
  ctx.fillText(String(num(todaySummary?.total ?? 0)), W / 2, y);

  if (todaySummary?.reset_at) {
    y += 44;
    ctx.fillStyle = gray500;
    ctx.font = '500 22px system-ui, Helvetica, Arial, sans-serif';
    const resetTime = new Date(todaySummary.reset_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    ctx.fillText(`counting fresh since ${resetTime}`, W / 2, y);
  }

  // Per-courier breakdown
  const couriers = todaySummary?.couriers || [];
  if (couriers.length) {
    y += 70;
    ctx.strokeStyle = gray300;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(M, y);
    ctx.lineTo(W - M, y);
    ctx.stroke();

    y += 56;
    ctx.textAlign = 'left';
    ctx.fillStyle = gray500;
    ctx.font = '700 22px system-ui, Helvetica, Arial, sans-serif';
    ctx.fillText('BY DELIVERY PARTNER', M, y);
    y += 20;

    const rowH = 64;
    couriers.forEach((c, i) => {
      const rowY = y + 30 + i * rowH;
      if (rowY > H - M - 120) return; // stop before running into the footer
      if (i % 2 === 0) {
        ctx.fillStyle = orangeLight;
        ctx.fillRect(M, rowY - 34, W - 2 * M, rowH - 10);
      }
      ctx.fillStyle = gray800;
      ctx.font = '700 30px system-ui, Helvetica, Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(c.courier_name, M + 24, rowY);
      ctx.font = '900 30px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(c.count.toLocaleString('en-IN'), W - M - 24, rowY);
    });
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = gray500;
  ctx.font = '500 20px system-ui, Helvetica, Arial, sans-serif';
  ctx.fillText(`Generated ${new Date().toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })} · via Rudam`, W / 2, H - M - 20);

  return canvas;
}

function labelCanvasToBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png', 0.98));
}

function whatsappSummaryText(todaySummary) {
  const total = num(todaySummary?.total ?? 0);
  const dateLabel = todaySummary?.business_date || new Date().toLocaleDateString('en-IN');
  const lines = [`📦 Labels processed today (${dateLabel}): *${total}*`];
  (todaySummary?.couriers || []).forEach((c) => lines.push(`• ${c.courier_name}: ${c.count.toLocaleString('en-IN')}`));
  lines.push('— via Rudam');
  return lines.join('\n');
}

function Stat({ label, value, tone = C.ink }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: C.faint }}>
        {label}
      </div>
      <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 20, color: tone, lineHeight: 1.15 }}>
        {value}
      </div>
    </div>
  );
}

export function BulkLabelsTab() {
  const isMobile = useIsMobile();
  const fileRef = useRef(null);

  const [pending, setPending] = useState([]); // File[] picked, not yet uploaded
  const [batchDate, setBatchDate] = useState(businessDateISO());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Meesho and Flipkart are sorted apart, each with its own result on screen, so
  // switching never mixes the two stacks or loses the other's batch.
  const [platform, setPlatform] = useLabelPlatform();
  const [results, setResults] = useState({ meesho: null, flipkart: null });
  const result = results[platform];
  const setResult = useCallback((v) => setResults((r) => ({ ...r, [platform]: v })), [platform]);
  const [extracting, setExtracting] = useState(null); // key of the group/row currently downloading
  const [extractError, setExtractError] = useState('');
  const [awbSearch, setAwbSearch] = useState('');
  // Which section of the results is showing — replaces the old stacked-panel
  // layout so a large batch's SKU table, courier table and full label list
  // don't all have to render (and scroll) at once.
  const [activeTab, setActiveTab] = useState('overview');
  // Persisted "how many orders on which date, via which courier" record —
  // computed live from every LabelOrder saved so far (see label_batch_history),
  // not just the batch currently on screen, so it survives across sessions.
  const [history, setHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  // The highlighted KPI banner is the CURRENT business day only (noon
  // cutoff, falls back to the last non-empty day) — not the lifetime total
  // `history` holds. That's what answers "how many will the courier collect
  // today", which is what the banner is for; the lifetime figures live in
  // the Processing History tab instead.
  const [todaySummary, setTodaySummary] = useState(null);
  const [todayLoading, setTodayLoading] = useState(true);
  // Parents linked from inside this view, same pattern as LabelsTab — keyed
  // by sku so a just-linked SKU regroups immediately without a re-upload.
  const [parentOverride, setParentOverride] = useState({});
  const onParentAdded = useCallback((sku, parentId) => setParentOverride((o) => ({ ...o, [sku]: parentId })), []);

  const addFiles = (fileList) => {
    const picked = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (picked.length) setPending((prev) => [...prev, ...picked]);
  };
  const removePending = (i) => setPending((prev) => prev.filter((_, j) => j !== i));

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await fetch(`${API}/bulk-labels/history/?platform=${platform}`);
      if (res.ok) setHistory(await res.json());
    } catch {
      // silent — the current-batch view still works without history
    }
    setHistoryLoading(false);
  }, [platform]);

  const loadTodaySummary = useCallback(async () => {
    setTodayLoading(true);
    try {
      const res = await fetch(`${API}/bulk-labels/today/?platform=${platform}`);
      if (res.ok) setTodaySummary(await res.json());
    } catch {
      // silent — banner just stays blank
    }
    setTodayLoading(false);
  }, [platform]);

  useEffect(() => {
    // Drop the other marketplace's numbers straight away rather than showing
    // them until the new ones arrive.
    setHistory(null);
    setTodaySummary(null);
    loadHistory();
    loadTodaySummary();
  }, [loadHistory, loadTodaySummary]);

  const [resetting, setResetting] = useState(false);
  const resetTodayCount = async () => {
    setResetting(true);
    try {
      const res = await fetch(`${API}/bulk-labels/today/reset/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform }),
      });
      if (res.ok) setTodaySummary(await res.json());
    } catch {
      // silent — banner keeps its last known value
    }
    setResetting(false);
  };

  // ── Dispatch label: today's KPI count as a 4×6in printable, or a WhatsApp share ──
  const [labelBusy, setLabelBusy] = useState(false);
  const downloadDispatchLabel = async () => {
    setLabelBusy(true);
    try {
      const canvas = drawDispatchLabelCanvas(todaySummary);
      const blob = await labelCanvasToBlob(canvas);
      const dateTag = (todaySummary?.business_date || businessDateISO()).replace(/[^0-9-]/g, '');
      downloadBlob(blob, `dispatch_summary_${dateTag}.png`);
    } finally {
      setLabelBusy(false);
    }
  };

  const shareOnWhatsApp = async () => {
    const text = whatsappSummaryText(todaySummary);
    // Native share sheet (mobile) can attach the actual label image and still
    // let the user pick WhatsApp from it; wa.me only ever supports prefilled
    // text, so that's the fallback everywhere the file share isn't available.
    try {
      const canvas = drawDispatchLabelCanvas(todaySummary);
      const blob = await labelCanvasToBlob(canvas);
      const file = new File([blob], 'dispatch_summary.png', { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text, title: 'Dispatch summary' });
        return;
      }
    } catch (e) {
      if (e?.name === 'AbortError') return; // user cancelled the share sheet
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  };

  const upload = async () => {
    if (!pending.length) return;
    setLoading(true);
    setError('');
    setResult(null);
    const form = new FormData();
    pending.forEach((f) => form.append('files', f));
    form.append('upload_date', batchDate);
    form.append('platform', platform);
    try {
      const res = await fetch(`${API}/bulk-labels/parse/`, { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok || data.error) {
        setError(data.error || 'Could not parse those PDFs.');
      } else {
        setResult(data);
        setPending([]);
        loadHistory(); // this batch just added to the persisted record
        loadTodaySummary();
      }
    } catch {
      setError('Could not reach the server — is the backend running?');
    }
    setLoading(false);
  };

  const rawSkuTable = result?.sku_table || [];
  const pageDetails = result?.page_details || [];
  const labels = result?.total_labels ?? 0;

  // A SKU linked from inside this view (see onParentAdded) overrides what the
  // upload itself found, the same way LabelsTab applies parentOverride.
  const skuTable = useMemo(
    () => rawSkuTable.map((r) => (parentOverride[r.sku] ? { ...r, parent_sku: parentOverride[r.sku] } : r)),
    [rawSkuTable, parentOverride],
  );

  const units = useMemo(() => skuTable.reduce((s, r) => s + (r.total_qty || 0), 0), [skuTable]);
  // How many SKUs had at least one order asking for more than one unit — the
  // same "check before packing" signal LabelsTab already surfaces.
  const multiQty = useMemo(() => skuTable.reduce((s, r) => s + (r.high_qty_orders || 0), 0), [skuTable]);

  // page_details is in original upload order; page_order (see backend) is the
  // print order sorted_pdf_b64 actually uses. "sortedIndex" here is a page's
  // 0-based position within sorted_pdf_b64 — what the extract endpoint's
  // `pages` list needs, since it addresses positions in THAT pdf, not the
  // original one.
  const orderedDetails = useMemo(() => {
    const order = result?.page_order;
    if (!Array.isArray(order)) return [];
    return order.map((origIdx, sortedIndex) => ({ ...(pageDetails[origIdx] || {}), sortedIndex }));
  }, [result, pageDetails]);

  const canDownloadSubsets = !!(result?.sorted_pdf_b64 && orderedDetails.length);

  // Same grouping shape as the existing Labels tab's "Products in this
  // batch" panel (parent SKU → its child SKUs) — full rows are kept per
  // child (not just the sku string) so units/max-qty can be rolled up per
  // group, the same numbers LabelsTab already shows.
  const skuGroups = useMemo(() => {
    const m = {};
    skuTable.forEach((r) => {
      const linked = r.parent_sku && r.parent_sku !== r.sku;
      const key = linked ? r.parent_sku : `__${r.sku}`;
      m[key] = m[key] || { parent: linked ? r.parent_sku : null, children: [], count: 0 };
      m[key].children.push(r);
      m[key].count += r.count || 0;
    });
    return Object.values(m).sort((a, b) => b.count - a.count);
  }, [skuTable]);

  const downloadGroup = async (group) => {
    const firstSku = group.children[0]?.sku;
    const key = group.parent || firstSku;
    setExtractError('');
    setExtracting(key);
    try {
      const skuSet = new Set(group.children.map((c) => c.sku));
      const pages = orderedDetails.filter((pd) => skuSet.has(pd.sku)).map((pd) => pd.sortedIndex);
      if (!pages.length) throw new Error('No pages found for this group.');
      await extractAndDownload(result.sorted_pdf_b64, pages, `${group.parent || firstSku}_${batchDate}`);
    } catch (e) {
      setExtractError(e.message || 'Could not download that group.');
    } finally {
      setExtracting(null);
    }
  };

  const downloadSingle = async (pd) => {
    const key = `awb-${pd.sortedIndex}`;
    setExtractError('');
    setExtracting(key);
    try {
      await extractAndDownload(
        result.sorted_pdf_b64,
        [pd.sortedIndex],
        `${pd.awb || pd.order_id || 'label'}_${batchDate}`,
      );
    } catch (e) {
      setExtractError(e.message || 'Could not download that label.');
    } finally {
      setExtracting(null);
    }
  };

  // Same idea as skuGroups, grouped by delivery partner instead of product —
  // backs both the "By Delivery Partner" tab and its per-courier download.
  const courierGroups = useMemo(() => {
    const m = {};
    (orderedDetails.length ? orderedDetails : pageDetails).forEach((pd) => {
      const courier = pd.courier || 'Unknown';
      m[courier] = m[courier] || { courier, count: 0, units: 0 };
      m[courier].count += 1;
      m[courier].units += pd.qty || 1;
    });
    return Object.values(m).sort((a, b) => b.count - a.count);
  }, [orderedDetails, pageDetails]);

  const downloadCourier = async (courierName) => {
    const key = `courier-${courierName}`;
    setExtractError('');
    setExtracting(key);
    try {
      const pages = orderedDetails
        .filter((pd) => (pd.courier || 'Unknown') === courierName)
        .map((pd) => pd.sortedIndex);
      if (!pages.length) throw new Error('No pages found for this delivery partner.');
      await extractAndDownload(result.sorted_pdf_b64, pages, `${courierName}_${batchDate}`);
    } catch (e) {
      setExtractError(e.message || "Could not download that delivery partner's labels.");
    } finally {
      setExtracting(null);
    }
  };

  const filteredDetails = useMemo(() => {
    const q = awbSearch.trim().toLowerCase();
    const rows = orderedDetails.length ? orderedDetails : pageDetails.map((pd, i) => ({ ...pd, sortedIndex: i }));
    if (!q) return rows;
    return rows.filter(
      (pd) => (pd.awb || '').toLowerCase().includes(q) || (pd.order_id || '').toLowerCase().includes(q),
    );
  }, [orderedDetails, pageDetails, awbSearch]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
          <Icon name="upload" size={20} style={{ color: C.brand }} />
          <div style={{ fontSize: 20, fontWeight: 600, color: C.ink }}>Labels</div>
          <PlatformToggle platform={platform} onChange={setPlatform} disabled={loading} />
        </div>
        <div style={{ fontSize: 12, color: C.faint, marginTop: '3px' }}>
          Upload several {PLATFORMS[platform].label} labels PDFs at once (e.g. one export per account) — they're merged
          into one batch and sorted by business the same way a single upload already is. {PLATFORMS[platform].label}{' '}
          labels are kept apart from {platform === 'meesho' ? 'Flipkart' : 'Meesho'} ones.
        </div>
      </div>

      {/* Always-visible KPI — the CURRENT business day only (noon cutoff,
          falls back to the last non-empty day), not the lifetime total —
          "how many will the courier collect today". Lifetime figures live
          in the Processing History tab instead. */}
      <Card tone="brand" style={{ display: 'flex', alignItems: 'center', gap: '24px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: C.brand }}>
            Labels processed today{todaySummary?.business_date ? ` (${todaySummary.business_date})` : ''}
          </div>
          <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: 32, color: C.brand, lineHeight: 1.1 }}>
            {todayLoading && !todaySummary ? '…' : num(todaySummary?.total ?? 0)}
          </div>
          {todaySummary?.reset_at && (
            <div style={{ fontSize: 11, color: C.muted, marginTop: '2px' }}>
              Counting fresh since {new Date(todaySummary.reset_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </div>
          )}
        </div>
        {!!todaySummary?.couriers?.length && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {todaySummary.couriers.map((c) => (
              <Badge key={c.courier_name}>{`${c.courier_name}: ${c.count.toLocaleString()}`}</Badge>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginLeft: 'auto' }}>
          <Tooltip title="Share today's count as a WhatsApp message — with the label image attached where your device supports it">
            <span>
              <Button variant="quiet" icon="chat" onClick={shareOnWhatsApp} disabled={labelBusy || todayLoading}>
                Share
              </Button>
            </span>
          </Tooltip>
          <Tooltip title="Download today's count as a 4×6in label, sized to print on the same media as your shipping labels">
            <span>
              <Button variant="quiet" icon="printer" onClick={downloadDispatchLabel} disabled={labelBusy || todayLoading}>
                {labelBusy ? 'Preparing…' : '4×6 label'}
              </Button>
            </span>
          </Tooltip>
          <Tooltip title="Mark everything processed so far as handed to the courier — the count above starts fresh from 0 for the rest of today">
            <span>
              <Button variant="quiet" onClick={async () => {
                  if (await confirm('Reset today\u2019s label count to 0? Already-processed labels stay saved — this only resets the counter.')) resetTodayCount();
                }} disabled={resetting}>
                {resetting ? 'Resetting…' : 'Reset count'}
              </Button>
            </span>
          </Tooltip>
        </div>
      </Card>

      <input
        ref={fileRef}
        type="file"
        accept="application/pdf"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          addFiles(e.target.files);
          e.target.value = '';
        }}
 />

      <Card>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <Button variant="quiet" onClick={() => fileRef.current?.click()} disabled={loading}>
            <Icon name="upload" size={20} style={{ mr: '6px' }} />
            Add PDFs
          </Button>
          <Input
            type="date"
            value={batchDate}
            onChange={(e) => setBatchDate(e.target.value)}
 />
          <Button variant="quiet" onClick={upload} disabled={loading || !pending.length}>
            {loading ? 'Merging & parsing…' : `Merge & upload ${pending.length ? `(${pending.length})` : ''}`}
          </Button>
          {result?.sorted_pdf_b64 && (
            <Tooltip title={platform === 'flipkart' ? 'Flipkart labels only (tax invoice cropped off), merged and sorted most-dispatched-first' : 'Full pages, merged and sorted most-dispatched-first — ready to print as-is'}>
              <Button variant="quiet" onClick={() => downloadSortedPDF(result.sorted_pdf_b64, batchDate)}>
                <Icon name="download" size={16} style={{ mr: '5px' }} />
                Sorted PDF
              </Button>
            </Tooltip>
          )}
        </div>

        {pending.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '12px' }}>
            {pending.map((f, i) => (
              <Chip key={i} onRemove={() => removePending(i)}>{f.name}</Chip>
            ))}
          </div>
        )}
      </Card>

      {error && (
        <Alert tone="bad">
          {error}
        </Alert>
      )}
      {result && <SkippedPagesNote skipped={result.skipped_pages} />}

      {loading && (
        <Card style={{ textAlign: 'center' }}>
          <Spinner />
          <div style={{ fontSize: 14, fontWeight: 600, color: C.ink2 }}>
            Merging and reading your files
          </div>
          <div style={{ fontSize: 12, color: C.faint, marginTop: '3px' }}>
            A large combined batch takes a few seconds
          </div>
        </Card>
      )}

      {!result && !loading && !pending.length && (
        <Card onClick={() => fileRef.current?.click()} style={{ textAlign: 'center', cursor: 'pointer' }}>
          <Icon name="upload" size={40} style={{ color: C.lineStrong }} />
          <div style={{ fontSize: 16, fontWeight: 600, color: C.ink2, marginTop: '8px' }}>
            Add two or more labels PDFs
          </div>
          <div style={{ fontSize: 12, color: C.faint, marginTop: '4px' }}>
            They'll be merged into one sorted batch — nothing uploaded yet
          </div>
        </Card>
      )}

      {!loading && (
        <Card pad={false}>
          <Tabs
            value={activeTab}
            onChange={(_, v) => setActiveTab(v)}
            variant="scrollable"
            scrollButtons="auto"
            sx={{
              borderBottom: `1px solid ${C.sunken}`,
              minHeight: 42,
              '& .MuiTab-root': { textTransform: 'none', fontWeight: 600, fontSize: 13, minHeight: 42, py: '8px' },
            }}
 >
            <Tab value="overview" label="Overview" />
            <Tab value="sku" label={`By SKU${skuGroups.length ? ` (${skuGroups.length})` : ''}`} />
            <Tab
              value="courier"
              label={`By Delivery Partner${courierGroups.length ? ` (${courierGroups.length})` : ''}`}
 />
            <Tab value="all" label={`All Labels${pageDetails.length ? ` (${pageDetails.length})` : ''}`} />
            <Tab value="history" label="Processing History" />
          </Tabs>

          {/* ── Overview ─────────────────────────────────────────────────── */}
          {activeTab === 'overview' && (
            <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {!result ? (
                <div style={{ fontSize: 12, color: C.faint }}>Upload a batch to see its stats here.</div>
              ) : (
                <>
                  {Object.keys(result.per_business || {}).length > 1 && (
                    <Alert tone="info">
                      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: '4px' }}>
                        This batch covers {Object.keys(result.per_business).length} businesses
                      </div>
                      {Object.entries(result.per_business).map(([name, n]) => (
                        <div key={name} style={{ fontSize: 13 }}>
                          <strong>{name}</strong> — {n} label{n === 1 ? '' : 's'}
                        </div>
                      ))}
                      <div style={{ fontSize: 12, marginTop: '5px', opacity: 0.85 }}>
                        Each label was filed against the business whose catalogue prices its SKU.
                      </div>
                    </Alert>
                  )}

                  {(result.ambiguous_skus || []).length > 0 && (
                    <Alert tone="warn">
                      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: '4px' }}>
                        {result.ambiguous_skus.length} SKU{result.ambiguous_skus.length > 1 ? 's are' : ' is'} priced by
                        more than one business
                      </div>
                      {result.ambiguous_skus.map((a) => (
                        <div key={a.sku} style={{ fontSize: 13, fontFamily: MONO }}>
                          {a.sku} — {a.businesses.join(' · ')}
                        </div>
                      ))}
                      <div style={{ fontSize: 12, marginTop: '5px', opacity: 0.85 }}>
                        There's no way to tell which one these belong to, so they were filed under the business you have
                        selected.
                      </div>
                    </Alert>
                  )}

                  <StatGrid>
                    <Stat label="Files merged" value={result.files_merged ?? '—'} />
                    <Stat label="Pages" value={result.total_pages ?? 0} />
                    <Stat label="Labels" value={labels} />
                    <Stat label="Products" value={result.total_unique_skus ?? skuTable.length} />
                    <Stat label="Units" value={units} />
                    {multiQty > 0 && <Stat label="Multi-qty" value={multiQty} tone="warn" />}
                    <Stat label="Saved / Updated" value={`${result.db_saved ?? 0} / ${result.db_updated ?? 0}`} />
                  </StatGrid>

                  {extractError && (
                    <Alert tone="bad" onClose={() => setExtractError('')}>
                      {extractError}
                    </Alert>
                  )}
                </>
              )}
            </div>
          )}

          {/* ── By SKU ───────────────────────────────────────────────────── */}
          {activeTab === 'sku' && (
            <div style={{ overflowX: 'auto' }}>
              <Table dense>
                <thead>
                  <tr>
                    <Th>Parent / SKU</Th>
                    <Th num>Labels</Th>
                    <Th num>Units</Th>
                    <Th num>Max qty</Th>
                    <Th num>Download</Th>
                  </tr>
                </thead>
                <tbody>
                  {skuGroups.length === 0 ? (
                    <tr>
                      <Td colSpan={5} muted style={{ textAlign: "center" }}>
                        Upload a batch to see products here.
                      </Td>
                    </tr>
                  ) : (
                    skuGroups.map((g) => {
                      const firstSku = g.children[0]?.sku;
                      const key = g.parent || firstSku;
                      const nUnits = g.children.reduce((s, r) => s + (r.total_qty || 0), 0);
                      const maxQ = g.children.reduce((s, r) => Math.max(s, r.max_qty || 0), 0);
                      return (
                        <tr key={key}>
                          <Td>
                            {g.parent ? (
                              <>
                                <div style={{ fontSize: 16, fontWeight: 600, color: C.brand, wordBreak: 'break-all', lineHeight: 1.3 }}>
                                  {g.parent}
                                </div>
                                <div style={{ paddingLeft: '11px', marginLeft: '1px', marginTop: '3px', borderLeft: `2px solid ${C.brandLine}` }}>
                                  {g.children.map((ch) => (
                                    <div key={ch.sku} style={{ fontSize: 13, color: C.ink2, fontFamily: MONO, wordBreak: 'break-all', lineHeight: 1.5 }}>
                                      {ch.sku} <span style={{ color: C.faint, fontWeight: 600 }}>×{ch.count}</span>
                                    </div>
                                  ))}
                                </div>
                              </>
                            ) : (
                              <ParentSkuCell sku={firstSku} parentSku={null} onParentAdded={onParentAdded} />
                            )}
                          </Td>
                          <Td num>{g.count}</Td>
                          <Td num style={{ fontFamily: MONO }}>
                            {nUnits}
                          </Td>
                          <Td num tone={maxQ > 1 ? "warn" : "neutral"} style={{ fontFamily: MONO }}>
                            {maxQ}
                          </Td>
                          <Td num>
                            <Tooltip title={
                                canDownloadSubsets
                                  ? "Download just this group's labels, sorted"
                                  : 'Not available for this batch'
                              }>
                              <span>
                                <IconButton icon="download" label="Open" size="sm" onClick={() => downloadGroup(g)} disabled={!canDownloadSubsets || extracting === key} />
                              </span>
                            </Tooltip>
                          </Td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </Table>
            </div>
          )}

          {/* ── By Delivery Partner ──────────────────────────────────────── */}
          {activeTab === 'courier' && (
            <div style={{ overflowX: 'auto' }}>
              <Table dense>
                <thead>
                  <tr>
                    <Th>Delivery partner</Th>
                    <Th num>Labels</Th>
                    <Th num>Units</Th>
                    <Th num>% of batch</Th>
                    <Th num>Download</Th>
                  </tr>
                </thead>
                <tbody>
                  {courierGroups.length === 0 ? (
                    <tr>
                      <Td colSpan={5} muted style={{ textAlign: "center" }}>
                        Upload a batch to see delivery partners here.
                      </Td>
                    </tr>
                  ) : (
                    courierGroups.map((c) => {
                      const key = `courier-${c.courier}`;
                      return (
                        <tr key={c.courier}>
                          <Td strong>{c.courier}</Td>
                          <Td num strong style={{ fontFamily: MONO }}>
                            {c.count}
                          </Td>
                          <Td num style={{ fontFamily: MONO }}>
                            {c.units}
                          </Td>
                          <Td num muted style={{ fontFamily: MONO }}>
                            {pageDetails.length ? ((c.count / pageDetails.length) * 100).toFixed(0) : 0}%
                          </Td>
                          <Td num>
                            <Tooltip title={
                                canDownloadSubsets
                                  ? "Download just this delivery partner's labels, sorted"
                                  : 'Not available for this batch'
                              }>
                              <span>
                                <IconButton icon="download" label="Open" size="sm" onClick={() => downloadCourier(c.courier)} disabled={!canDownloadSubsets || extracting === key} />
                              </span>
                            </Tooltip>
                          </Td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </Table>
            </div>
          )}

          {/* ── All Labels ───────────────────────────────────────────────── */}
          {activeTab === 'all' && (
            <div>
              <div style={{ padding: '12px 16px', borderBottom: `1px solid ${C.sunken}`, display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <div style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>
                  {filteredDetails.length}
                  {filteredDetails.length !== pageDetails.length ? ` of ${pageDetails.length}` : ''} label
                  {filteredDetails.length === 1 ? '' : 's'}
                </div>
                <Input value={awbSearch} placeholder="Search AWB or order ID" onChange={(e) => setAwbSearch(e.target.value)} style={{ marginLeft: 'auto', minWidth: 220 }} />
              </div>
              <div style={{ overflowX: 'auto', maxHeight: 480 }}>
                <Table dense>
                  <thead>
                    <tr>
                      <Th>Page</Th>
                      <Th>SKU</Th>
                      <Th num>Qty</Th>
                      <Th>Order ID</Th>
                      <Th>AWB</Th>
                      <Th>Courier</Th>
                      <Th>Business</Th>
                      <Th num>Download</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDetails.length === 0 ? (
                      <tr>
                        <Td colSpan={8} muted style={{ textAlign: "center" }}>
                          No labels found.
                        </Td>
                      </tr>
                    ) : (
                      filteredDetails.map((pd) => {
                        const rowKey = `awb-${pd.sortedIndex}`;
                        return (
                          <tr key={`${pd.page}-${pd.sortedIndex}`}>
                            <Td>{pd.page}</Td>
                            <Td style={{ fontFamily: MONO }}>{pd.sku || '—'}</Td>
                            <Td num tone={(pd.qty || 1) > 1 ? "warn" : "neutral"} style={{ fontFamily: MONO }}>
                              {pd.qty || 1}
                            </Td>
                            <Td>{pd.order_id || '—'}</Td>
                            <Td style={{ fontFamily: MONO }}>{pd.awb || '—'}</Td>
                            <Td>{pd.courier || '—'}</Td>
                            <Td>{pd.business_name || ''}</Td>
                            <Td num>
                              <Tooltip title={
                                  canDownloadSubsets ? 'Download just this one label' : 'Not available for this batch'
                                }>
                                <span>
                                  <IconButton icon="download" label="Open" size="sm" onClick={() => downloadSingle(pd)} disabled={!canDownloadSubsets || extracting === rowKey} />
                                </span>
                              </Tooltip>
                            </Td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </Table>
              </div>
            </div>
          )}

          {/* ── Processing History ───────────────────────────────────────── */}
          {activeTab === 'history' && (
            <div style={{ padding: '12px 16px' }}>
              {historyLoading && !history ? (
                <div style={{ fontSize: 12, color: C.faint }}>Loading…</div>
              ) : !history?.days?.length ? (
                <div style={{ fontSize: 12, color: C.faint }}>No labels processed yet.</div>
              ) : (
                <>
                  <div style={{ fontSize: 11, color: C.faint, marginBottom: '10px' }}>
                    Every order processed so far, by date and delivery partner — {history.total_labels} labels total.
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}>
                    {history.courier_totals.map((c) => (
                      <Badge key={c.courier_name}>{`${c.courier_name}: ${c.count}`}</Badge>
                    ))}
                  </div>
                  <div style={{ overflowX: 'auto', maxHeight: 420 }}>
                    <Table dense>
                      <thead>
                        <tr>
                          <Th>Date</Th>
                          <Th num>Orders processed</Th>
                          <Th>By delivery partner</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.days.map((d) => (
                          <tr key={d.date}>
                            <Td nowrap style={{ fontFamily: MONO }}>{d.date}</Td>
                            <Td num strong style={{ fontFamily: MONO }}>
                              {d.total}
                            </Td>
                            <Td>
                              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                {d.couriers.map((c) => (
                                  <Badge key={c.courier_name} tone="brand">{`${c.courier_name} · ${c.count}`}</Badge>
                                ))}
                              </div>
                            </Td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
