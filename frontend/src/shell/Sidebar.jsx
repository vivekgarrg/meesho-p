import React, { useEffect, useState } from "react";
import { Icon, IconButton, SearchInput } from "../ui";
import { NavLink, useLocation } from "react-router-dom";
import { NAV_GROUPS, itemVisible, navItemFor } from "../navConfig";
import { useAccess } from "../contexts/AccessContext";
import { useAuth } from "../contexts/AuthContext";
import { Logo } from "./Logo";

// Groups someone has folded away stay folded across reloads. Absent means open,
// so a new group in navConfig needs no entry here.
const GROUP_STATE_KEY = "sidebar_group_state";
const readGroupState = () => {
  try { return JSON.parse(localStorage.getItem(GROUP_STATE_KEY) || "{}"); } catch { return {}; }
};

/** The part of `text` that matches the search, marked — so a result shows why it's there. */
function Match({ text, query }) {
  const i = query ? text.toLowerCase().indexOf(query) : -1;
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + query.length)}</mark>{text.slice(i + query.length)}</>;
}

/**
 * Every page the signed-in person may open. On a laptop it is a column that can
 * shrink to icons; below that it is a drawer (`drawer`), fully open or fully shut.
 */
export function Sidebar({ collapsed, onToggle, drawer, open, onClose }) {
  const { isSuperAdmin } = useAuth();
  const { isPathVisible } = useAccess();
  const { pathname } = useLocation();
  const [search, setSearch] = useState("");
  const [folded, setFolded] = useState(readGroupState);
  useEffect(() => {
    try { localStorage.setItem(GROUP_STATE_KEY, JSON.stringify(folded)); } catch { /* storage blocked */ }
  }, [folded]);

  const rail = !drawer && collapsed;
  const query = rail ? "" : search.trim().toLowerCase();
  const here = navItemFor(pathname);

  const groups = NAV_GROUPS
    .filter((g) => !g.adminOnly || isSuperAdmin)
    .map((g) => ({ ...g, items: g.items.filter((i) => !i.hidden && itemVisible(i, isPathVisible)) }))
    // A search for a group's name shows everything in it; a page's name, just that page.
    .map((g) => (query && !g.label.toLowerCase().includes(query) ? { ...g, items: g.items.filter((i) => i.label.toLowerCase().includes(query)) } : g))
    .filter((g) => g.items.length > 0);

  return (
    <aside className={`sh-side${rail ? " sh-side--rail" : ""}${drawer ? " sh-side--drawer" : ""}${drawer && open ? " is-open" : ""}`} inert={drawer && !open ? "" : undefined}>
      <div className="sh-side__brand">
        <Logo />
        {!rail && <div className="sh-side__name">Rudam<span>Commerce OS</span></div>}
        {drawer && <IconButton icon="close" label="Close menu" onClick={onClose} />}
      </div>

      {!rail && <SearchInput className="sh-side__search" size="sm" value={search} onChange={setSearch} placeholder="Find a page…" />}

      <nav className="sh-side__nav" aria-label="Pages">
        {query && groups.length === 0 && <p className="sh-side__none">No page matches “{search.trim()}”.</p>}
        {groups.map((g) => {
          const isOpen = rail || !!query || g.items.some((i) => i === here) || folded[g.label] !== false;
          return (
            <div key={g.label} className="sh-group">
              {!rail && (
                <button type="button" className="sh-group__head" aria-expanded={isOpen} disabled={!!query}
                  onClick={() => setFolded((s) => ({ ...s, [g.label]: s[g.label] === false }))}>
                  <Match text={g.label} query={query} /><Icon name={isOpen ? "down" : "right"} size={16} />
                </button>
              )}
              {isOpen && g.items.map((i) => (
                <NavLink key={i.path} to={i.path} end={i.end} title={rail ? i.label : undefined}
                  className={() => `sh-link${i === here ? " is-on" : ""}`} aria-current={i === here ? "page" : undefined}
                  onClick={() => { setSearch(""); if (drawer) onClose(); }}>
                  <Icon name={i.icon} size={19} />
                  {!rail && <span><Match text={i.label} query={query} /></span>}
                </NavLink>
              ))}
            </div>
          );
        })}
      </nav>

      {!drawer && (
        <button type="button" className="sh-side__fold" onClick={onToggle} title={rail ? "Show the menu" : undefined}>
          <Icon name={rail ? "right" : "left"} size={18} />{!rail && "Collapse menu"}
        </button>
      )}
    </aside>
  );
}
