import React, { useState } from "react";
import { Alert, PageHeader, Segmented, Stack } from "../../ui";
import { useSearchParams } from "react-router-dom";

/*
 * Meesho | Flipkart — the one switch between the two marketplaces, at the top
 * right of every page that has both.
 *   PlatformToggle      the switch itself
 *   usePlatformParam    kept in the URL (?platform=flipkart), so a link lands on it
 *   useLabelPlatform    remembered on this device (labels and lookup)
 *   withPlatformSplit   a page with one title and a view per marketplace
 */

export const PLATFORMS = { meesho: { label: "Meesho" }, flipkart: { label: "Flipkart" } };

/** Each marketplace is sorted, cropped and saved on its own — trays are never mixed. */
export function PlatformToggle({ platform, onChange, disabled }) {
  return (
    <Segmented label="Marketplace" value={platform} onChange={onChange} disabled={disabled}
      options={Object.entries(PLATFORMS).map(([value, p]) => ({ value, label: p.label, tone: value }))} />
  );
}

export function usePlatformParam() {
  const [params, setParams] = useSearchParams();
  const platform = params.get("platform") === "flipkart" ? "flipkart" : "meesho";
  const setPlatform = (next) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === "flipkart") out.set("platform", "flipkart");
        else out.delete("platform");
        // Status / view vocabularies differ per marketplace; a stale one would
        // filter the other platform's list to nothing.
        out.delete("status");
        out.delete("view");
        return out;
      },
      { replace: true },
    );
  return [platform, setPlatform];
}

const KEY = "label_platform";

/** Which marketplace's labels the page is working on. Remembered across visits. */
export function useLabelPlatform() {
  const [platform, setPlatformState] = useState(() => {
    try {
      return localStorage.getItem(KEY) === "flipkart" ? "flipkart" : "meesho";
    } catch {
      return "meesho";
    }
  });
  const setPlatform = (p) => {
    setPlatformState(p);
    try { localStorage.setItem(KEY, p); } catch { /* preference just won't persist */ }
  };
  return [platform, setPlatform];
}

/** One page, a view per marketplace: Meesho by default, Flipkart under ?platform=flipkart. */
export function withPlatformSplit(MeeshoView, FlipkartView, { title, desc, Intro }) {
  return function PlatformSplit() {
    const [platform, setPlatform] = usePlatformParam();
    const View = platform === "flipkart" ? FlipkartView : MeeshoView;
    return (
      <Stack>
        <PageHeader title={title} desc={desc} actions={<PlatformToggle platform={platform} onChange={setPlatform} />} />
        {Intro && <Intro />}
        <View />
      </Stack>
    );
  };
}

/** Pages left out of a labels batch because they belong to the other marketplace. */
export function SkippedPagesNote({ skipped }) {
  const entries = Object.entries(skipped || {}).filter(([, n]) => n > 0);
  if (!entries.length) return null;
  return (
    <Alert tone="warn">
      Left out of this batch:{" "}
      {entries.map(([k, n]) => `${n} ${PLATFORMS[k]?.label || k} label${n === 1 ? "" : "s"}`).join(", ")}
      {" "}— upload {entries.length === 1 ? "that file" : "those"} in the {entries.map(([k]) => PLATFORMS[k]?.label || k).join(" / ")} tab.
    </Alert>
  );
}
