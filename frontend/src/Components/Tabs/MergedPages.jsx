import React from "react";
import { TabbedPage } from "../shared/TabbedPage";
import { useAccess } from "../../contexts/AccessContext";

/*
 * Pages made of what used to be separate pages, each tab loaded only when it opens
 * and shown only to whoever may use it:
 *   Meesho Inventory   live stock on Meesho (pause, stock to 0 and back) + Meesho Stock (stock sheets)
 *   Ads & analysis     campaigns, spend, true ROI, auto-pause + which SKUs the ads pay for
 *   Business Settings  the business profile, Meesho setup (accounts, automation, schedule), Flipkart setup
 */

const MEESHO = "/meesho-orders";
const lazy = (load, name) => React.lazy(() => load().then((m) => ({ default: name ? m[name] : m.default })));

const MeeshoHubTab = lazy(() => import("./MeeshoHubTab"), "MeeshoHubTab");
const MeeshoInventoryTab = lazy(() => import("./MeeshoInventoryTab"), "MeeshoInventoryTab");
const MeeshoLeaveTab = lazy(() => import("./MeeshoLeaveTab"), "MeeshoLeaveTab");
const StockLimitsTab = lazy(() => import("./StockLimitsTab"), "StockLimitsTab");
const MeeshoAdsTab = lazy(() => import("./MeeshoAdsTab"), "MeeshoAdsTab");
const AdsAnalysisTab = lazy(() => import("./AdsAnalysisTab"), "AdsAnalysisTab");
const BusinessProfilePage = lazy(() => import("../BusinessProfile/BusinessProfilePage"));
const FlipkartAccounts = lazy(() => import("./FlipkartSellerTab"), "FlipkartAccounts");
const FlipkartAutomationPage = lazy(() => import("./FlipkartSellerTab"), "FlipkartAutomationPage");

// Flipkart setup, as Meesho's: the logins, and the automation — when orders are accepted, when labels are
// printed and sent to Telegram, and RTD (?part=automation).
const FlipkartSetup = () => (
  <TabbedPage param="part" tabs={[
    { key: "accounts", label: "Seller Hub accounts", icon: "key", Component: FlipkartAccounts },
    { key: "automation", label: "Automation & Telegram", icon: "clock", Component: FlipkartAutomationPage },
  ]} />
);

const LiveInventory = () => <MeeshoHubTab forceSection="inventory" />;
const MeeshoSetup = () => <MeeshoHubTab forceSection="settings" />;

export function MeeshoInventoryPage() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage
      title="Meesho inventory"
      desc="What's live on Meesho and how much stock it has."
      tabs={[
        { key: "live", label: "Live stock", icon: "inventory", Component: LiveInventory, hidden: !isPathVisible(MEESHO) },
        { key: "stock", label: "Stock sheets", icon: "grid", Component: MeeshoInventoryTab, hidden: !isPathVisible("/meesho-inventory") },
        // A product's pieces counted down by its orders; none left: its listings paused on Meesho.
        { key: "limits", label: "Stock limits", icon: "block", Component: StockLimitsTab,
          hidden: !isPathVisible(MEESHO) && !isPathVisible("/meesho-inventory") },
        // Every live catalog paused for a while, kept paused, and brought back at the end.
        { key: "leave", label: "Leave", icon: "leave", Component: MeeshoLeaveTab,
          hidden: !isPathVisible(MEESHO) && !isPathVisible("/meesho-inventory") },
      ]}
 />
  );
}

export function AdsPage() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage
      title="Ads & analysis"
      desc="What each campaign, catalog and SKU earns after its ads."
      tabs={[
        { key: "campaigns", label: "Campaigns & ROI", icon: "campaign", Component: MeeshoAdsTab, hidden: !isPathVisible(MEESHO) },
        { key: "skus", label: "SKU ads analysis", icon: "chart", Component: AdsAnalysisTab, hidden: !isPathVisible("/") && !isPathVisible(MEESHO) },
      ]}
 />
  );
}

export function BusinessSettingsPage() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage
      title="Business settings"
      desc="This business's details, and its Meesho and Flipkart accounts."
      tabs={[
        { key: "profile", label: "Business profile", icon: "business", Component: BusinessProfilePage, hidden: !isPathVisible("/business-profile") },
        { key: "meesho", label: "Meesho setup", icon: "refresh", Component: MeeshoSetup, hidden: !isPathVisible(MEESHO) },
        { key: "flipkart", label: "Flipkart setup", icon: "cart", Component: FlipkartSetup, hidden: !isPathVisible("/flipkart-seller") },
      ]}
 />
  );
}
