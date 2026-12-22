import React from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { DateFilterProvider } from "./contexts/DateFilterContext";
import { useAuth } from "./contexts/AuthContext";
import { AppShell } from "./shell/AppShell";
import { ErrorBoundary } from "./shell/ErrorBoundary";
import LandingPage from "./Components/Landing/LandingPage";
import LoginPage from "./Components/Login/LoginPage";
import { ConfirmHost, Loading, ToastHost } from "./ui";

// Every page is its own download, fetched the first time it's opened — the app
// no longer downloads and parses all ~40 pages before showing the first one.
// A page whose file can't be fetched (a deploy replaced it while the tab was
// open) reloads the app once to pick up the new build instead of a blank screen.
function lazyPage(load, name) {
  return React.lazy(() => load()
    .then((m) => {
      try { sessionStorage.removeItem('page-reload'); } catch { /* storage blocked */ }
      return { default: name ? m[name] : m.default };
    })
    .catch((e) => {
      let tried = false;
      try { tried = sessionStorage.getItem('page-reload') === '1'; sessionStorage.setItem('page-reload', '1'); } catch { /* storage blocked */ }
      if (!tried) window.location.reload();
      throw e;
    }));
}

const OverviewTab = lazyPage(() => import("./Components/Tabs/OverviewTab"), "OverviewTab");
const OrdersTab = lazyPage(() => import("./Components/Tabs/OrdersTab"), "OrdersTab");
const PaymentsTab = lazyPage(() => import("./Components/Tabs/PaymentsTab"), "PaymentsTab");
const ExpensesTab = lazyPage(() => import("./Components/Tabs/ExpensesTab"), "ExpensesTab");
const EmployeesTab = lazyPage(() => import("./Components/Tabs/EmployeesTab"), "EmployeesTab");
const PricingTab = lazyPage(() => import("./Components/Tabs/PricingTab"), "PricingTab");
const ListingHubTab = lazyPage(() => import("./Components/Tabs/ListingHubTab"), "ListingHubTab");
const MasterPricingTab = lazyPage(() => import("./Components/Tabs/MasterPricingTab"), "MasterPricingTab");
const TaxCheckTab = lazyPage(() => import("./Components/Tabs/TaxCheckTab"), "TaxCheckTab");
const UploadTab = lazyPage(() => import("./Components/Tabs/UploadTab"), "UploadTab");
const SKUAnalysisTab = lazyPage(() => import("./Components/Tabs/SKUProfitTab"), "SKUAnalysisTab");
const DailyProfitTab = lazyPage(() => import("./Components/Tabs/DailyProfitTab"), "DailyProfitTab");
const ReturnAnalysisTab = lazyPage(() => import("./Components/Tabs/ReturnAnalysisTab"), "ReturnAnalysisTab");
const BulkLabelsTab = lazyPage(() => import("./Components/Tabs/BulkLabelsTab"), "BulkLabelsTab");
const InventoryLabelsTab = lazyPage(() => import("./Components/Tabs/InventoryLabelsTab"), "InventoryLabelsTab");
const FraudCustomersTab = lazyPage(() => import("./Components/Tabs/FraudCustomersTab"), "FraudCustomersTab");
const QuadrantCropperTab = lazyPage(() => import("./Components/Tabs/QuadrantCropperTab"), "QuadrantCropperTab");
const ReturnScanTab = lazyPage(() => import("./Components/Tabs/ReturnScanTab"), "ReturnScanTab");
const OrderScanTab = lazyPage(() => import("./Components/Tabs/OrderScanTab"), "OrderScanTab");
const ReturnDeskTab = lazyPage(() => import("./Components/Tabs/ReturnDeskTab"), "ReturnDeskTab");
const MeeshoHubTab = lazyPage(() => import("./Components/Tabs/MeeshoHubTab"), "MeeshoHubTab");
const MeeshoLegacyRedirect = lazyPage(() => import("./Components/Tabs/MeeshoHubTab"), "MeeshoLegacyRedirect");
const ReturnClaimTab = lazyPage(() => import("./Components/Tabs/ReturnClaimTab"), "ReturnClaimTab");
const LabelsDownloadedTab = lazyPage(() => import("./Components/Tabs/LabelsDownloadedTab"), "LabelsDownloadedTab");
const OrdersPanelTab = lazyPage(() => import("./Components/Tabs/OrdersPanelTab"), "OrdersPanelTab");
const FlipkartSellerTab = lazyPage(() => import("./Components/Tabs/FlipkartSellerTab"), "FlipkartSellerTab");
const ScanLookupTab = lazyPage(() => import("./Components/Tabs/ScanLookupTab"), "ScanLookupTab");
const ExtensionTab = lazyPage(() => import("./Components/Tabs/ExtensionTab"), "ExtensionTab");
const BulkListingTab = lazyPage(() => import("./Components/Tabs/BulkListingTab"), "BulkListingTab");
const GstTab = lazyPage(() => import("./Components/Tabs/GstTab"), "GstTab");
const MeeshoInventoryPage = lazyPage(() => import("./Components/Tabs/MergedPages"), "MeeshoInventoryPage");
const AdsPage = lazyPage(() => import("./Components/Tabs/MergedPages"), "AdsPage");
const BusinessSettingsPage = lazyPage(() => import("./Components/Tabs/MergedPages"), "BusinessSettingsPage");
const AdminPanel = lazyPage(() => import("./Components/Admin/AdminPanel"));

export default function App() {
  return (
    <>
      <Pages />
      <ConfirmHost />
      <ToastHost />
    </>
  );
}

function Pages() {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();

  if (loading) return <div className="sh-screen"><Loading /></div>;
  if (pathname === "/login") return user ? <Navigate to="/" replace /> : <LoginPage />;

  // Signed out: the marketing site, not a login wall. A prospect arriving at
  // rudam.in should see what the product does before being asked for
  // credentials they don't have yet.
  if (!user) return <LandingPage />;

  return (
    <ErrorBoundary label="app-shell">
      <DateFilterProvider>
        <AppShell>
          <Routes>
            <Route path="/" element={<OverviewTab />} />
            <Route path="/orders" element={<OrdersTab />} />
            <Route path="/order-scan" element={<OrderScanTab />} />
            <Route path="/return-scan" element={<ReturnDeskTab />} />
            <Route path="/return-claim" element={<ReturnClaimTab />} />
            <Route path="/label-items" element={<LabelsDownloadedTab />} />
            <Route path="/orders-panel" element={<OrdersPanelTab />} />
            <Route path="/flipkart-seller" element={<FlipkartSellerTab />} />
            {/* Sync and Inventory are tabs of Meesho Orders now; old links land on the right tab. */}
            {/* Meesho: one page per section, each in the sidebar's Meesho group. */}
            <Route path="/meesho-linking" element={<Navigate to="/order-scan" replace />} />
            <Route path="/meesho/linking" element={<Navigate to="/order-scan" replace />} />
            <Route path="/meesho" element={<MeeshoHubTab />} />
            <Route path="/meesho/inventory" element={<MeeshoInventoryPage />} />
            <Route path="/meesho/ads" element={<AdsPage />} />
            <Route path="/meesho/payments" element={<Navigate to="/payments?section=panel" replace />} />
            <Route path="/meesho/settings" element={<Navigate to="/business-profile?section=meesho" replace />} />
            <Route path="/ads-analysis" element={<Navigate to="/meesho/ads?section=skus" replace />} />
            <Route path="/meesho/:section" element={<MeeshoHubTab />} />
            <Route path="/meesho/:section/:status" element={<MeeshoHubTab />} />
            <Route path="/meesho-orders" element={<MeeshoLegacyRedirect />} />
            <Route path="/meesho-sync" element={<Navigate to="/meesho/settings" replace />} />
            <Route path="/meesho-live-inventory" element={<Navigate to="/meesho/inventory" replace />} />
            <Route path="/scan-lookup" element={<ScanLookupTab />} />
            <Route path="/unsettled" element={<Navigate to="/payments?section=unsettled" replace />} />
            <Route path="/payments" element={<PaymentsTab />} />
            <Route path="/unscheduled" element={<Navigate to="/payments?section=unscheduled" replace />} />
            <Route path="/mismatch" element={<Navigate to="/payments?section=mismatch" replace />} />
            <Route path="/sku-analysis" element={<SKUAnalysisTab />} />
            <Route path="/daily-profit" element={<DailyProfitTab />} />
            <Route path="/return-analysis" element={<ReturnAnalysisTab />} />
            <Route path="/listing-hub" element={<ListingHubTab />} />
            <Route path="/pricing" element={<PricingTab />} />
            <Route path="/master-pricing" element={<MasterPricingTab />} />
            <Route path="/tax-check" element={<TaxCheckTab />} />
            <Route path="/gst" element={<GstTab />} />
            <Route path="/upload" element={<UploadTab />} />
            <Route path="/bulk-labels" element={<BulkLabelsTab />} />
            <Route path="/returns" element={<ReturnScanTab />} />
            <Route path="/claims" element={<Navigate to="/upload?section=claims" replace />} />
            <Route path="/employees" element={<EmployeesTab />} />
            <Route path="/expenses" element={<ExpensesTab />} />
            <Route path="/inventory-labels" element={<InventoryLabelsTab />} />
            <Route path="/meesho-inventory" element={<Navigate to="/meesho/inventory?section=stock" replace />} />
            <Route path="/fraud" element={<FraudCustomersTab />} />
            <Route path="/quadrant-cropper" element={<QuadrantCropperTab />} />
            <Route path="/extension" element={<ExtensionTab />} />
            <Route path="/bulk-listing" element={<BulkListingTab />} />
            <Route path="/business-profile" element={<BusinessSettingsPage />} />
            <Route path="/admin" element={<AdminPanel />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AppShell>
      </DateFilterProvider>
    </ErrorBoundary>
  );
}
