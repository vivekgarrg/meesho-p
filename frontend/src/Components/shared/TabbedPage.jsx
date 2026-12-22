import React from "react";
import { Loading, PageHeader, Stack, Tabs } from "../../ui";
import { useSearchParams } from "react-router-dom";

/*
 * A page made of tabs. The open tab is kept in the URL (?<param>=<key>) so it can
 * be linked, bookmarked and survives a reload; the first tab is the default and
 * leaves the URL clean. Only the open tab is rendered, so only its data is fetched.
 */

export function useTabParam(param, keys) {
  const [params, setParams] = useSearchParams();
  const asked = params.get(param);
  const value = keys.includes(asked) ? asked : keys[0];
  const setValue = (next) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === keys[0]) out.delete(param);
        else out.set(param, next);
        return out;
      },
      { replace: true },
    );
  return [value, setValue];
}

/**
 * tabs: [{ key, label, icon?, count?, hidden?, Component }]. A hidden tab isn't shown
 * (e.g. the user has no access to it) and can't be chosen.
 * title / desc / actions: the page's header — leave them out when the tabs sit inside
 * a page that already has one. `intro` goes between the header and the tabs.
 */
export function TabbedPage({ param = "section", tabs, title, desc, actions, intro, label }) {
  const visible = tabs.filter((t) => !t.hidden);
  const [value, setValue] = useTabParam(param, visible.map((t) => t.key));
  const current = visible.find((t) => t.key === value);
  return (
    <Stack>
      {title && <PageHeader title={title} desc={desc} actions={actions} />}
      {intro}
      {visible.length > 1 && <Tabs tabs={visible} value={value} onChange={setValue} label={label} />}
      <React.Suspense fallback={<Loading />}>
        {/* A block box of its own: a page that centres itself with auto margins
            would otherwise shrink to its widest child, wider than a phone. */}
        <div style={{ minWidth: 0, width: "100%" }}>
          {current && <current.Component key={current.key} />}
        </div>
      </React.Suspense>
    </Stack>
  );
}
