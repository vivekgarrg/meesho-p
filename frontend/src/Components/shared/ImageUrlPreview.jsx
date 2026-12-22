import React, { useEffect, useState } from "react";
import { C, Icon, R } from "../../ui";

/**
 * A live thumbnail preview for a pasted image URL — used anywhere a
 * catalog/product image is set by pasting a link rather than uploading
 * (ParentItemPrice.image_url, MasterItem.image_url). Nothing is fetched or
 * stored beyond the link; a broken URL falls back to a plain placeholder
 * instead of a broken-image icon.
 */
export function ImageUrlPreview({ url, size = 52 }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const trimmed = (url || "").trim();

  return (
    <div style={{
      width: size, height: size, borderRadius: R.md, flexShrink: 0, overflow: "hidden",
      border: `1px solid ${C.line}`, background: C.surface,
      display: "flex", alignItems: "center", justifyContent: "center",
    }}>
      {trimmed && !broken ? (
        <img src={trimmed} alt="Preview" onError={() => setBroken(true)}
          style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      ) : (
        <Icon name="camera" size={18} style={{ color: C.lineStrong }} />
      )}
    </div>
  );
}

/** Small round thumbnail for a table/list row — a badge when there's no URL
 * or it failed to load, instead of taking up a full preview box. */
export function ImageUrlThumb({ url, size = 28 }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const trimmed = (url || "").trim();

  if (trimmed && !broken) {
    return (
      <img src={trimmed} alt="" onError={() => setBroken(true)}
        style={{ width: size, height: size, borderRadius: size * 0.22, objectFit: "cover", border: `1px solid ${C.line}`, flexShrink: 0 }} />
    );
  }
  return (
    <Icon name="camera" size={18} style={{ color: C.faint }} />
  );
}
