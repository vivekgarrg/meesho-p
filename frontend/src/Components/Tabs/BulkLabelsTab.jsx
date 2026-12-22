import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Badge, BarList, Button, Card, Chip, Code, Columns, EmptyState, Field, FileDrop, IconButton, Input, Loading, PageHeader, Row,
  SearchInput, Stack, Stat, StatGrid, Tabs, Toolbar, confirm, dayLabel, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Courier } from '../shared/ScanDesk';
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

  const orange = '#6D28D9';
  const gray800 = '#1E293B';
  const gray500 = '#64748B';
  const gray300 = '#CBD5E1';
  const orangeLight = '#F5F3FF';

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
  ctx.fillText(String((todaySummary?.total ?? 0).toLocaleString('en-IN')), W / 2, y);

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

export function BulkLabelsTab() {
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
      setError("Couldn't reach the server. Try again.");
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

  const name = PLATFORMS[platform].label;
  const today = todaySummary?.couriers || [];
  const businesses = Object.entries(result?.per_business || {});
  const ambiguous = result?.ambiguous_skus || [];
  const askReset = async () => {
    if (await confirm({ title: 'Reset today’s label count to 0?', body: 'Labels already processed stay saved. Only this counter starts again.', action: 'Reset count' })) resetTodayCount();
  };
  const DownloadPart = ({ id, what, onClick }) => (
    <IconButton icon="download" size="sm" label={canDownloadSubsets ? `Download ${what}` : 'Not available for this batch'} onClick={onClick} disabled={!canDownloadSubsets || extracting === id} />
  );
  const noBatch = (what) => <EmptyState compact icon="printer" title="No batch yet">Upload a batch to see {what} here.</EmptyState>;

  return (
    <Stack>
      <PageHeader title="Labels" desc={`Add one or more ${name} labels PDFs. They're merged into one batch, sorted by product, and each label is filed under its business.`}
        actions={<PlatformToggle platform={platform} onChange={setPlatform} disabled={loading} />} />

      {/* The current business day only (from 1 pm), not the lifetime total: how many the courier collects today. */}
      <Card title="Processed today" desc={[todaySummary?.business_date && dayLabel(todaySummary.business_date), todaySummary?.reset_at && `counting since ${new Date(todaySummary.reset_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`].filter(Boolean).join(', ') || undefined}
        actions={(
          <>
            <Button size="sm" icon="chat" onClick={shareOnWhatsApp} disabled={labelBusy || todayLoading} title="Share today's count on WhatsApp, with the label image where your device can attach it">Share</Button>
            <Button size="sm" icon="printer" onClick={downloadDispatchLabel} loading={labelBusy} disabled={todayLoading} title="Today's count as a 4×6 inch label, for the same printer as your shipping labels">4×6 label</Button>
            <Button size="sm" variant="quiet" icon="undo" onClick={askReset} loading={resetting} title="Everything so far is handed to the courier: count from 0 for the rest of today">Reset count</Button>
          </>
        )}>
        <StatGrid className="ui-stats--in" min={130}>
          <Stat label="Labels" value={num(todaySummary?.total ?? 0)} loading={todayLoading && !todaySummary} />
          {today.map((c) => <Stat key={c.courier_name} label={<Courier name={c.courier_name} />} value={num(c.count)} />)}
        </StatGrid>
      </Card>

      <Card title="New batch" desc="Nothing is uploaded until you press Merge and upload.">
        <Stack gap={14}>
          <FileDrop accept="application/pdf" multiple icon="printer" onFiles={addFiles} busy={loading} busyText="Merging and reading your files. A large batch takes a few seconds." compact={!!result || pending.length > 0}
            title={`Drop ${name} labels PDFs here, or choose them`} hint={pending.length || result ? undefined : 'Several at once, for example one export per account.'} />
          {pending.length > 0 && <div className="ui-chips">{pending.map((f, i) => <Chip key={i} onRemove={() => removePending(i)} title={`Remove ${f.name}`}>{f.name}</Chip>)}</div>}
          <Row gap={10} align="flex-end">
            <Field label="Batch date"><Input type="date" value={batchDate} onChange={(e) => setBatchDate(e.target.value)} style={{ width: 170 }} /></Field>
            <Button variant="primary" icon="upload" onClick={upload} disabled={!pending.length} loading={loading}>Merge and upload{pending.length ? ` (${pending.length})` : ''}</Button>
            {result?.sorted_pdf_b64 && (
              <Button icon="download" onClick={() => downloadSortedPDF(result.sorted_pdf_b64, batchDate)}
                title={platform === 'flipkart' ? 'Flipkart labels only (tax invoice cropped off), merged and sorted most-dispatched-first' : 'Full pages, merged and sorted most-dispatched-first'}>Sorted PDF</Button>
            )}
          </Row>
        </Stack>
      </Card>

      {error && <Alert tone="bad" onClose={() => setError('')}>{error}</Alert>}
      {extractError && <Alert tone="bad" onClose={() => setExtractError('')}>{extractError}</Alert>}
      {result && <SkippedPagesNote skipped={result.skipped_pages} />}

      <Tabs value={activeTab} onChange={setActiveTab} label="This batch" tabs={[
        { key: 'overview', label: 'This batch', icon: 'dashboard' },
        { key: 'sku', label: 'By SKU', icon: 'tag', count: skuGroups.length || null },
        { key: 'courier', label: 'By courier', icon: 'truck', count: courierGroups.length || null },
        { key: 'all', label: 'All labels', icon: 'list', count: pageDetails.length || null },
        { key: 'history', label: 'History', icon: 'history' },
      ]} />

      {activeTab === 'overview' && (!result ? <Card>{noBatch('its numbers')}</Card> : (
        <>
          <StatGrid min={130}>
            <Stat label="Files merged" value={result.files_merged ?? '—'} />
            <Stat label="Pages" value={num(result.total_pages ?? 0)} />
            <Stat label="Labels" value={num(labels)} />
            <Stat label="Products" value={num(result.total_unique_skus ?? skuTable.length)} />
            <Stat label="Pieces" value={num(units)} />
            {multiQty > 0 && <Stat label="Orders with 2 or more" value={num(multiQty)} tone="warn" sub="check before packing" />}
            <Stat label="New labels" value={num(result.db_saved ?? 0)} sub={`${num(result.db_updated ?? 0)} updated`} />
          </StatGrid>
          {businesses.length > 1 && (
            <Card title={`This batch covers ${businesses.length} businesses`} desc="Each label is filed under the business whose catalog prices its SKU.">
              <BarList rows={businesses.map(([label, value]) => ({ key: label, label, value }))} format={(v) => `${num(v)} ${v === 1 ? 'label' : 'labels'}`} />
            </Card>
          )}
          {ambiguous.length > 0 && (
            <Alert tone="warn" title={`${ambiguous.length} SKU${ambiguous.length > 1 ? 's are' : ' is'} priced by more than one business`}>
              There's no way to tell which business these belong to, so they're filed under the one you have selected.
              <ul className="ui-notes">{ambiguous.map((a) => <li key={a.sku}><Code wrap>{a.sku}</Code> {a.businesses.join(', ')}</li>)}</ul>
            </Alert>
          )}
        </>
      ))}

      {activeTab === 'sku' && (
        <Card pad={false}>
          {!skuGroups.length ? noBatch('its products') : (
            <Columns rows={skuGroups} rowKey={(g) => g.parent || g.children[0]?.sku} minWidth={560} cols={[
              { label: 'Parent and SKUs', render: (g) => (g.parent
                ? <span className="ui-twoline"><strong>{g.parent}</strong><span className="ui-tags">{g.children.map((ch) => <span key={ch.sku}><Code wrap muted>{ch.sku}</Code> ×{ch.count}</span>)}</span></span>
                : <ParentSkuCell sku={g.children[0]?.sku} parentSku={null} onParentAdded={onParentAdded} />) },
              { label: 'Labels', num: true, strong: true, render: (g) => num(g.count) },
              { label: 'Pieces', num: true, render: (g) => num(g.children.reduce((s, r) => s + (r.total_qty || 0), 0)) },
              { label: 'Most in one order', num: true, render: (g) => { const most = g.children.reduce((s, r) => Math.max(s, r.max_qty || 0), 0); return most > 1 ? <Badge tone="warn">{most}</Badge> : most; } },
              { label: '', num: true, render: (g) => <DownloadPart id={g.parent || g.children[0]?.sku} what="this group's labels, sorted" onClick={() => downloadGroup(g)} /> },
            ]} />
          )}
        </Card>
      )}

      {activeTab === 'courier' && (
        <Card pad={false}>
          {!courierGroups.length ? noBatch('its couriers') : (
            <Columns rows={courierGroups} rowKey={(c) => c.courier} cols={[
              { label: 'Courier', render: (c) => <Courier name={c.courier} /> },
              { label: 'Labels', num: true, strong: true, render: (c) => num(c.count) },
              { label: 'Pieces', num: true, render: (c) => num(c.units) },
              { label: 'Share', num: true, muted: true, render: (c) => `${pageDetails.length ? ((c.count / pageDetails.length) * 100).toFixed(0) : 0}%` },
              { label: '', num: true, render: (c) => <DownloadPart id={`courier-${c.courier}`} what="this courier's labels, sorted" onClick={() => downloadCourier(c.courier)} /> },
            ]} />
          )}
        </Card>
      )}

      {activeTab === 'all' && (
        <Card pad={false}>
          {!pageDetails.length ? noBatch('every label') : (
            <>
              <Toolbar inCard right={<span className="ui-small ui-muted">{num(filteredDetails.length)}{filteredDetails.length !== pageDetails.length ? ` of ${num(pageDetails.length)}` : ''} labels</span>}>
                <SearchInput value={awbSearch} onChange={setAwbSearch} placeholder="Search AWB or order id" />
              </Toolbar>
              <Columns rows={filteredDetails} rowKey={(pd) => `${pd.page}-${pd.sortedIndex}`} empty="No labels match." maxHeight={520} minWidth={860} cols={[
                { label: 'Page', render: (pd) => pd.page },
                { label: 'SKU', render: (pd) => (pd.sku ? <Code>{pd.sku}</Code> : '—') },
                { label: 'Pieces', num: true, render: (pd) => ((pd.qty || 1) > 1 ? <Badge tone="warn">{pd.qty}</Badge> : 1) },
                { label: 'Order', render: (pd) => (pd.order_id ? <Code muted>{pd.order_id}</Code> : '—') },
                { label: 'AWB', render: (pd) => (pd.awb ? <Code>{pd.awb}</Code> : '—') },
                { label: 'Courier', nowrap: true, render: (pd) => (pd.courier ? <Courier name={pd.courier} /> : '—') },
                { label: 'Business', nowrap: true, render: (pd) => pd.business_name || '' },
                { label: '', num: true, render: (pd) => <DownloadPart id={`awb-${pd.sortedIndex}`} what="only this label" onClick={() => downloadSingle(pd)} /> },
              ]} />
            </>
          )}
        </Card>
      )}

      {activeTab === 'history' && (
        <Card pad={false} title="Labels processed" desc={history?.days?.length ? `${num(history.total_labels)} so far, by day and courier` : undefined}>
          {historyLoading && !history ? <Loading /> : !history?.days?.length ? <EmptyState compact icon="history" title="No labels processed yet" /> : (
            <>
              <StatGrid className="ui-stats--in" min={130}>
                {history.courier_totals.map((c) => <Stat key={c.courier_name} label={<Courier name={c.courier_name} />} value={num(c.count)} />)}
              </StatGrid>
              <Columns rows={history.days} rowKey={(d) => d.date} maxHeight={480} cols={[
                { label: 'Day', nowrap: true, render: (d) => dayLabel(d.date) },
                { label: 'Labels', num: true, strong: true, render: (d) => num(d.total) },
                { label: 'By courier', render: (d) => <span className="ui-chips">{d.couriers.map((c) => <span key={c.courier_name} className="ui-small"><Courier name={c.courier_name} /> {num(c.count)}</span>)}</span> },
              ]} />
            </>
          )}
        </Card>
      )}
    </Stack>
  );
}
