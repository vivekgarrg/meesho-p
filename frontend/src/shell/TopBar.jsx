import React, { useState } from "react";
import { Checkbox, Icon, IconButton, Switch } from "../ui";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { useBusiness } from "../contexts/BusinessContext";
import { useCombinedView } from "../contexts/CombinedViewContext";
import { useSettlementMode } from "../contexts/SettlementModeContext";
import { ChangePasswordModal } from "./ChangePasswordModal";
import { PeriodPicker } from "./PeriodPicker";
import { Popover } from "./Popover";

/** Which business the app is showing. With only one, just its name. */
function BusinessSwitcher() {
  const { businesses, activeBusinessId, setActiveBusinessId, activeBusiness } = useBusiness();
  if (businesses.length === 0) return <span />;
  const name = activeBusiness?.name ?? "—";
  const mark = <span className="sh-biz__mark" aria-hidden>{name.charAt(0).toUpperCase()}</span>;
  if (businesses.length === 1) return <div className="sh-biz">{mark}<b>{name}</b></div>;
  return (
    <Popover align="left" className="ui-menu" trigger={({ open, toggle }) => (
      <button type="button" className="sh-biz sh-biz--menu" onClick={toggle} aria-expanded={open} aria-label={`Business: ${name}. Change`}>
        {mark}<b>{name}</b><Icon name="down" size={18} />
      </button>
    )}>
      {({ close }) => businesses.map((b) => (
        <button key={b.id} type="button" className="ui-menu__item" aria-current={b.id === activeBusinessId || undefined}
          onClick={() => { setActiveBusinessId(Number(b.id)); close(); }}>
          <span className="sh-biz__mark" aria-hidden>{b.name.charAt(0).toUpperCase()}</span>
          <span style={{ flex: 1 }}>{b.name}</span>
          {b.id === activeBusinessId && <Icon name="check" size={17} />}
        </button>
      ))}
    </Popover>
  );
}

/**
 * Off (default): every payment counts, paid or still outstanding. On: only what
 * the marketplace has paid. Every API call carries it (X-Settlement-Mode), so no
 * page reads this directly — see SettlementModeContext.
 */
function SettledOnly() {
  const { isSettled, toggle } = useSettlementMode();
  return (
    <div className="sh-ctl sh-ctl--switch">
      <Switch checked={isSettled} onChange={toggle} label="Settled only" tone="good"
        title="On: settled profit — only payments Meesho has paid (with a bank transfer). Off (default): overall profit — paid payments plus outstanding ones (Meesho's outstanding file, not paid yet)." />
    </div>
  );
}

/** Two or more businesses added together, on the pages that can do it. */
function Combined() {
  const { businesses } = useBusiness();
  const { enabled, setEnabled, selected, toggleBusiness, setSelected, active } = useCombinedView();
  if (businesses.length < 2) return null;
  return (
    <Popover width={300} trigger={({ open, toggle }) => (
      <button type="button" className={`sh-ctl${active ? " is-on" : ""}${open ? " is-open" : ""}`} onClick={toggle} aria-expanded={open}
        title="Overview, SKU Analysis, Daily Profit and Orders Panel for 2 or more businesses together">
        <Icon name="layers" size={17} /><span>Combined{active ? ` (${selected.size})` : ""}</span>
      </button>
    )}>
      {() => (
        <div className="sh-combined">
          <div className="ui-row" style={{ justifyContent: "space-between" }}>
            <b>Combined view</b>
            <Switch checked={enabled} onChange={() => setEnabled(!enabled)} label={enabled ? "On" : "Off"} />
          </div>
          <p>Tick 2 or more businesses and turn it on: Overview, SKU Analysis, Daily Profit and Orders Panel then show them together.</p>
          <div className="sh-combined__list">
            {businesses.map((b) => <Checkbox key={b.id} checked={selected.has(b.id)} onChange={() => toggleBusiness(b.id)} label={b.name} />)}
          </div>
          <div className="ui-row">
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => setSelected(new Set(businesses.map((b) => b.id)))}>Select all</button>
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        </div>
      )}
    </Popover>
  );
}

function UserMenu({ onChangePassword }) {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return (
    <Popover className="ui-menu" trigger={({ open, toggle }) => (
      <button type="button" className="sh-user" onClick={toggle} aria-expanded={open} aria-label={`Account: ${user?.username}`}>
        {(user?.username || "?").charAt(0).toUpperCase()}
      </button>
    )}>
      {({ close }) => (
        <>
          <div className="sh-user__who">
            <b>{user?.username}</b>
            <span>{user?.role === "super_admin" ? "Super Admin" : "Business User"}</span>
            <span>{today}</span>
          </div>
          <button type="button" className="ui-menu__item" onClick={() => { close(); onChangePassword(); }}><Icon name="key" />Change password</button>
          <button type="button" className="ui-menu__item ui-menu__item--bad" onClick={() => { logout(); navigate("/login", { replace: true }); }}><Icon name="logout" />Log out</button>
        </>
      )}
    </Popover>
  );
}

// Live desks and settings: pages that show things as they are now, where a period means nothing.
const NO_PERIOD = ["/admin", "/bulk-listing", "/employees", "/extension", "/fraud", "/gst", "/inventory-labels", "/listing-hub", "/master-pricing", "/pricing", "/quadrant-cropper", "/tax-check",
  "/order-scan", "/return-scan", "/scan-lookup", "/meesho-sync", "/meesho-orders", "/meesho-live-inventory", "/meesho",
  "/meesho-linking", "/return-claim", "/orders-panel", "/business-profile"];
function usePeriodApplies() {
  const { pathname, search } = useLocation();
  const sp = new URLSearchParams(search);
  const fk = sp.get("platform") === "flipkart";
  const section = sp.get("section"); // a page's first tab is its default and leaves the address clean
  const live = (pathname === "/" && (section === "panel" || (fk && section === "labels")))
    || (pathname === "/orders" && (section || "live") === "live")
    || (pathname === "/payments" && section === "panel")
    || (!fk && pathname === "/return-analysis" && ["returns", "act", null].includes(section));
  if (pathname === "/meesho/ads") return section === "skus";   // its figures follow the period; the campaigns have their own
  return !NO_PERIOD.includes(pathname) && !pathname.startsWith("/meesho/") && !live;
}

/** Which business, which period, which money — what every number on the page below is for. */
export function TopBar({ onOpenMenu, showMenu }) {
  const [changing, setChanging] = useState(false);
  const period = usePeriodApplies();
  return (
    <div className="sh-top">
      {showMenu && <IconButton icon="menu" label="Open menu" variant="secondary" onClick={onOpenMenu} />}
      <BusinessSwitcher />
      <div className="sh-top__scope">
        {period && <PeriodPicker />}
        <SettledOnly />
        <Combined />
      </div>
      <UserMenu onChangePassword={() => setChanging(true)} />
      {changing && <ChangePasswordModal onClose={() => setChanging(false)} />}
    </div>
  );
}
