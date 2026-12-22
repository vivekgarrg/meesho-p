/**
 * The sidebar / route catalog.
 *
 * Lives in its own module (rather than in App.jsx) so contexts and the admin
 * screen can read it without importing App — App imports the contexts, so the
 * other direction would be a cycle.
 *
 * `path` values must match accounts/nav.py on the server, which is the source of
 * truth for access control and rejects paths it doesn't recognise — except
 * where an item names its permission in `access`: then that path decides who
 * sees it (the Meesho pages all go by "/meesho-orders", one permission for the
 * whole Meesho group), and `path` is only the page's address. `alsoBy` names a
 * second permission that shows the item too (Order Linking has its own, and
 * comes with the whole-Meesho one).
 */
const MEESHO = '/meesho-orders';
export const NAV_GROUPS = [
  {
    label: 'Analytics',
    items: [
      // Meesho tab: profit & sales, and the live Meesho panel (it was Meesho Overview).
      { path: '/', label: 'Overview', icon: 'dashboard', end: true, alsoBy: MEESHO },
      { path: '/sku-analysis', label: 'SKU Analysis', icon: 'trendUp' },
      { path: '/daily-profit', label: 'Daily Profit', icon: 'calendar' },
      // Meesho (its returns, Act now, Losses, reasons & trends) and Flipkart — it was Meesho Returns,
      // Return Analysis and Return Analysis (Meesho).
      { path: '/return-analysis', label: 'Returns', icon: 'returns', alsoBy: [MEESHO, '/flipkart-seller'] },
    ],
  },
  {
    label: 'Operations',
    items: [
      // Meesho tab: live on the panel (it was Meesho Orders) and every order uploaded.
      { path: '/orders', label: 'Orders', icon: 'receipt', alsoBy: MEESHO },
      // Every order and its state by dispatch day, Meesho and Flipkart as tabs — its own permission too.
      { path: '/orders-panel', label: 'Orders Panel', icon: 'kanban', alsoBy: MEESHO },
      // Meesho scan (linking on Meesho, by default) and Flipkart scan. Order Linking was its own page:
      // whoever could open it, or the whole Meesho group, sees this.
      { path: '/order-scan', label: 'Order Scan', icon: 'scan', alsoBy: ['/meesho-linking', MEESHO] },
      // Order Scan for Meesho linking only — not in the sidebar, but it can still be granted.
      { path: '/meesho-linking', label: 'Order Scan (Meesho linking)', icon: 'link', hidden: true },
      { path: '/scan-lookup', label: 'Listing Lookup', icon: 'lookup' },
      { path: '/payments', label: 'Payments', icon: 'payments' },
      // '/labels' (single-file Labels) is intentionally not listed here — the
      // route still works if linked to directly, but Bulk Labels (now just
      // "Labels" below) covers the same job and is the one the sidebar shows.
      { path: '/bulk-labels', label: 'Labels', icon: 'printer' },
      { path: '/returns', label: 'Returns & Claims', icon: 'fileCheck' },
      { path: '/return-scan', label: 'Return Scan', icon: 'inbox' },
      { path: '/return-claim', label: 'Raise Return Claim', icon: 'mail' },
      // What's on each labels PDF (automatic or generated) — also for anyone with Order Scan.
      { path: '/label-items', label: 'Labels Downloaded', icon: 'doc', alsoBy: '/order-scan' },
      { path: '/employees', label: 'Employees', icon: 'group' },
    ],
  },
  {
    // Every section of the Meesho panel sync, each its own page (MeeshoHubTab).
    label: 'Meesho',
    items: [
      { path: '/meesho/otps', label: 'Delivery OTPs', icon: 'key', access: MEESHO, accessLabel: 'Meesho (every page in this group)' },
      // Live stock on Meesho and the stock sheets (it was Meesho Stock too).
      { path: '/meesho/inventory', label: 'Meesho Inventory', icon: 'inventory', access: MEESHO, alsoBy: '/meesho-inventory' },
      // Campaigns, true ROI and auto-pause, and the SKU ads analysis.
      { path: '/meesho/ads', label: 'Ads & Analysis', icon: 'campaign', access: MEESHO, alsoBy: '/' },
    ],
  },
  {
    // Flipkart Seller Hub, connected (password + OTP) — orders and accepting follow as they're added.
    label: 'Flipkart',
    items: [
      { path: '/flipkart-seller', label: 'Flipkart Seller Hub', icon: 'cart' },
    ],
  },
  {
    label: 'Catalog',
    items: [
      { path: '/listing-hub', label: 'Listing Hub', icon: 'business' },
      { path: '/pricing', label: 'SKU Pricing', icon: 'tag' },
      { path: '/master-pricing', label: 'Master Pricing', icon: 'layers' },
      // Hidden: not in the sidebar, but its address still works and it can still be granted.
      { path: '/tax-check', label: 'Tax Check', icon: 'percent', hidden: true },
      { path: '/gst', label: 'GST', icon: 'bank' },
      { path: '/inventory-labels', label: 'Labels & Barcodes', icon: 'barcode' },
      // Meesho Stock is a tab of Meesho Inventory now; kept here so it can still be granted on its own.
      { path: '/meesho-inventory', label: 'Meesho Stock', icon: 'inventory', hidden: true },
      { path: '/expenses', label: 'Expenses', icon: 'wallet' },
    ],
  },
  {
    label: 'Tools',
    items: [
      { path: '/upload', label: 'Upload Data', icon: 'upload' },
      { path: '/quadrant-cropper', label: 'Quadrant Cropper', icon: 'crop' },
      { path: '/extension', label: 'Browser Extension', icon: 'extension' },
      { path: '/bulk-listing', label: 'Bulk Listing', icon: 'list' },
      { path: '/fraud', label: 'Fraud Watch', icon: 'shield' },
      // The profile, Meesho setup (it was Meesho Settings) and Flipkart setup — the marketplace logins.
      { path: '/business-profile', label: 'Business Settings', icon: 'settings', alsoBy: [MEESHO, '/flipkart-seller'] },
    ],
  },
  {
    label: 'Administration',
    adminOnly: true,
    items: [{ path: '/admin', label: 'Admin Panel', icon: 'admin', adminOnly: true }],
  },
];

export const ALL_NAV = NAV_GROUPS.flatMap((g) => g.items);

/** The entry a page belongs to: its own address, or one under it — "/orders-panel" is not "/orders". */
export const navItemFor = (pathname) =>
  ALL_NAV.find((i) => (i.end ? pathname === i.path : pathname === i.path || pathname.startsWith(`${i.path}/`)));

/** The permission that decides whether an item shows (see `access` above). */
export const accessOf = (item) => item.access || item.path;

/** Whether an item shows, given isPathVisible(permission). */
export const itemVisible = (item, isPathVisible) =>
  isPathVisible(accessOf(item)) || [].concat(item.alsoBy || []).some((p) => isPathVisible(p));

/** The distinct permissions, in sidebar order — what an access rule can grant. */
export const ALL_PERMISSIONS = [...new Set(ALL_NAV.map(accessOf))];

/**
 * Paths an access rule can never hide from a super admin, so an over-restrictive
 * rule can always be undone from the Admin Panel.
 */
export const ALWAYS_VISIBLE_PATHS = ['/admin'];

export const NAV_LABEL_BY_PATH = Object.fromEntries([
  ...ALL_NAV.map((i) => [i.path, i.label]),
  ...ALL_NAV.filter((i) => i.accessLabel).map((i) => [i.access, i.accessLabel]),
]);
