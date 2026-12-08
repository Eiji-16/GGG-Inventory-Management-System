/* ==========================================================================
   PAGE TOUR STEPS (2026-12-05) — one list per page (the view names used in
   landingPage.jsx). Each step: title, body (plain words) and target() that
   returns the part(s) of the page to light up. Targets are looked up only
   inside the page on screen (other tabs stay open but hidden), so a step
   whose part is not visible right now is skipped by PageTour.
   To add a step: add an object to the page's list. Keep it short.
   ========================================================================== */

export const isVisible = (el) => Boolean(el) && el.getClientRects().length > 0;

const panel = () => document.querySelector('.app-view-panel:not([hidden])') || document.body;
const firstVisible = (list) => [...list].find(isVisible) || null;

/** First visible match inside the page on screen. */
const q = (selector) => () => firstVisible(panel().querySelectorAll(selector));
/** First visible match anywhere (top bar, pop-ups). */
const anywhere = (selector) => () => firstVisible(document.querySelectorAll(selector));
/** The card whose title is exactly this text. */
const card = (title, cardSelector = '.card, .rr-card, .s-card, .pf-card, section') => () => {
  const label = [...panel().querySelectorAll('h1, h2, h3, h4, span, p, strong')]
    .find((el) => isVisible(el) && el.children.length === 0 && el.textContent.trim() === title);
  return label ? label.closest(cardSelector) || label : null;
};
/** A table column: its heading plus the first row's cell. */
const column = (headSelector, cellSelector) => () => [
  q(headSelector)(),
  firstVisible(panel().querySelectorAll(cellSelector)),
];
/** The closest ancestor of a match (e.g. the table cell around a button). */
const around = (selector, up) => () => q(selector)()?.closest(up) || null;

const TOP_BAR = [
  {
    title: 'Back and Forward',
    body: '‹ goes back to the tab you came from (or the Dashboard); › goes forward again after going back.',
    target: anywhere('.nav-buttons'),
  },
];

export const TOUR_STEPS = {
  Dashboard: [
    { title: 'Summary numbers', body: 'Products, stock on hand, stock health and units sold this month. Click a tile to open its page.', target: q('.db-kpi-row') },
    { title: 'Sales Trend Overview', body: 'Units sold over time. Switch Weekly / Monthly / Yearly and Line / Bar. ↻ reloads, ⤓ downloads the chart.', target: card('Sales Trend Overview') },
    { title: 'Reorder List', body: 'Products at or below their Low level (Critical included). The arrow opens the full Reorder List.', target: card('Reorder List') },
    { title: 'Supplier Coverage', body: 'How many products have a supplier linked. Products without one can’t get a supplier lead time.', target: card('Supplier Coverage') },
    { title: 'Inventory by Category', body: 'Stock grouped by category. Click a category to see its products.', target: card('Inventory by Category') },
    { title: 'Stock Movements', body: 'Stock In and Stock Out of the last 7 days. The arrow opens the Stock Control history.', target: card('Stock Movements') },
    { title: 'Recent Activity', body: 'What people did lately: sign-ins, edits, deliveries, settings.', target: card('Recent Activity') },
    { title: 'Top Products Sold', body: 'Best sellers by units. The arrow opens the Top Moving report.', target: card('Top Products Sold') },
    { title: 'Notifications', body: 'Low stock, restock requests and deliveries. The red number = unread.', target: anywhere('.navbar-bell-icon') },
    ...TOP_BAR,
  ],

  'Product-Supplier': [
    { title: 'Products | Suppliers', body: 'Switch between the product list and the supplier list.', target: q('.ps-section-tabs') },
    { title: 'Search', body: 'Click the search icon and type. Suggestions show the categories you already use.', target: q('.ps-search-box') },
    { title: 'Sort', body: 'Sort the list by name, category, newest and more.', target: q('[aria-label="Sort products"]') },
    { title: 'Import from Excel', body: 'Super Admin: add many products at once. Download the template, fill it in, check the preview, then import.', target: q('[aria-label="Import products"]') },
    { title: 'Export', body: 'Download the list on screen as an Excel or PDF file.', target: q('[title^="Export the current list"]') },
    { title: 'Add product', body: 'Name, category, brand, supplier, unit cost, selling price, pack size, supplier minimum and variants (sizes, colours).', target: q('.ps-add-btn-primary') },
    { title: 'Product list', body: 'Click a row for its details. Use the pencil to edit, the boxes to select several, and the trash button to delete (goes to the Trash Bin).', target: q('.ps-table-scroll') },
    ...TOP_BAR,
  ],

  Stock: [
    { title: 'Stock | History', body: 'Stock = what is on hand per product. History = every Stock In, Stock Out and correction, newest first.', target: q('.sc-view-tabs') },
    { title: 'Search', body: 'Click the search icon and type a product, brand or category.', target: q('.sc-search-box') },
    { title: 'Sort and filter', body: 'Stock tab: sort the list. History tab: show only one person’s entries.', target: q('.sc-sort-wrap, .sc-user-filter') },
    { title: 'Mark all as read', body: 'New entries stay highlighted until you read them. Click a row to read one, or this button to read all.', target: q('.sc-mark-read-btn') },
    { title: 'Update Stock', body: 'Record a delivery (Stock In, with the buying price), a sale (Stock Out) or a count correction.', target: q('[aria-label="Update Stock"]') },
    { title: 'Download', body: 'Excel or PDF file of the list, for a time period you choose.', target: q('[title^="Export as"]') },
    { title: 'Activity history', body: 'Every change made in Stock Control: adds, edits and deletions, with who and when.', target: q('[title^="View transaction"]') },
    { title: 'Quick quantity', body: 'Use − or +, then ✓ to record a quick sale or delivery. ↺ cancels.', target: around('.sc-qty-minus', 'td') },
    { title: 'Selling price', body: 'The price the next sales use. Type a new one and press ✓. Past sales keep their own price.', target: around('.sc-price-field', 'td') },
    { title: 'Stock list', body: 'Status colours: green Healthy, yellow Low, red Critical / Out, blue Overstock. Click a product to see its Movement History with change marks.', target: q('.sc-table-scroll') },
    ...TOP_BAR,
  ],

  'Reorder-Alerts': [
    { title: 'Reorder List | Arrivals', body: 'Reorder List = products that reached their reorder point. Arrivals = every delivery received, with date and time, and Undo for a mis-click.', target: q('.ra-view-tabs') },
    { title: 'Search and filter', body: 'Find a product or show only Low, Critical or Out of stock.', target: () => [q('[aria-label="Search the reorder list"], [aria-label="Search arrivals"]')(), q('[aria-label="Filter by status"], [aria-label^="Filter arrivals"]')()] },
    { title: 'Restock Report', body: 'Tick products, then open the Restock Report: suggested quantities, costs, packs and supplier minimums. Save Report keeps the quantities for Received; Export downloads Excel / PDF.', target: () => [q('[aria-label="Select all products for the restock report"]')(), q('.ra-bulk-label')()?.closest('button')] },
    { title: 'Calculate Now', body: 'Opens the Economic Order Quantity calculator for this product, with its forecast already filled in.', target: q('[title="Calculate Now"]') },
    { title: 'Received', body: 'The delivery arrived: record the quantity, price and an optional photo. The date and time are saved.', target: q('[title^="Received"]') },
    { title: 'Request restock', body: 'Staff: ask the Admins to restock this product (email + notification).', target: q('[title^="Ask the Admins"]') },
    { title: 'Products to restock', body: 'Stock, reorder point and status for each product. Hover a status for details (e.g. sales trending down).', target: q('.ra-table-scroll') },
    ...TOP_BAR,
  ],

  Forecasting: [
    { title: 'Forecasting sections', body: 'Sales Forecasting (the forecast), Past Sales (sales from before the system) and Seasonal Adjustments (sales events like Christmas).', target: q('.f-view-tabs') },
    { title: 'Choose a product', body: 'Search and pick the product to forecast.', target: () => q('.fx-toolbar .f-field')() },
    { title: 'Formula', body: 'Automatic: the product’s sales pattern picks the formula (steady → average of all months, trending → trend line, seasonal → seasonality index, new → similar product). An Admin can pick one by hand; a hand choice always wins.', target: q('.fm-field') },
    { title: 'Forecast by', body: 'Forecast the next week, month or year.', target: q('.fx-segmented') },
    { title: 'Recompute', body: 'Work the forecast out again after new sales or changes.', target: () => firstVisible([...panel().querySelectorAll('button')].filter((b) => b.textContent.trim().startsWith('Recompute') || b.textContent.trim().startsWith('Computing'))) },
    { title: 'Sales chart', body: 'Bars = units sold per period; the striped bar = the forecast; the dashed line = the average. Dimmed bars are not used by this formula. Hover a bar for details.', target: q('.fx-bars') },
    { title: 'Compare formulas', body: 'Pick 2 to 4 formulas and see their next-month forecast side by side, with the system’s suggestion from the product’s sales pattern.', target: () => firstVisible([...panel().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Compare formulas')) },
    { title: 'How it was worked out', body: 'The formula with the real numbers, the seasonal events added on top, and why this formula was chosen.', target: () => q('.fx-how')() },
    { title: 'Forecast', body: 'The forecast with seasonal events (big number), the base forecast, each event, and the yearly estimate used by the Economic Order Quantity.', target: q('.fx-hero-card') },
    { title: 'Stock vs forecast', body: 'Stock on hand against what the forecast needs: green = covered, red = short. Also the average sales and the usual swing.', target: q('.fx-stock-card') },
    { title: 'Next steps', body: 'Compute Order Quantity opens the calculator with this forecast. Excel / PDF download the forecast.', target: q('.fx-actions') },
    ...TOP_BAR,
  ],

  /* The "?" in the Formula dropdown (2026-12-08): walks through the open menu. */
  'Forecast-Formula': [
    { title: 'Sales pattern', body: 'How this product sells. Steady / Jumpy = how much the months jump around the average · Trending up / down = the last 3 months keep rising / dropping · Seasonal = a calendar month sells 25% above or below the average month · New = under 3 months of sales. Checked in this order: New → Seasonal → Trending → Steady / Jumpy.', target: q('[data-fm="profile"]') },
    { title: 'Automatic', body: 'The sales pattern picks the formula, as in the client’s PDF: Steady or Jumpy → Average of all past months · Trending → Trend · Seasonal → Seasonality Index · New → Similar product.', target: q('[data-fm="auto"]') },
    { title: 'Average of all past months', body: 'Total sales ÷ number of months, using every month on record. Best for steady or jumpy products (as much data as possible).', target: q('[data-fm="average"]') },
    { title: 'Weighted Moving Average', body: 'The last 3 months, the newest counts most: (oldest × 1 + middle × 2 + newest × 3) ÷ 6.', target: q('[data-fm="wma"]') },
    { title: 'Trend (Linear Regression)', body: 'A straight line through the last 6 months, continued one more month. For products that keep rising or dropping.', target: q('[data-fm="regression"]') },
    { title: 'Seasonality Index', body: 'Average of the last 12 months × this month’s season factor (how this calendar month sold compared with the average month). Needs 12 or more months.', target: q('[data-fm="seasonal"]') },
    { title: 'Similar product × %', body: 'For new products: another product’s forecast × the % you type (for example 12th gen = 11th gen × 120%).', target: q('[data-fm="similar"]') },
    { title: 'No sales lately', body: 'When the last 3 months sold nothing, Weighted Moving Average and Trend use: 1) the average of the last 6 months, 2) else the same months last year, 3) else start over at 0 until it sells again. The small tag shows which one was used.', target: () => [q('[data-fm="wma"]')(), q('[data-fm="regression"]')()] },
    { title: 'Pick one', body: 'Each formula shows its own forecast for next month. An Admin can pick one by hand — it always wins and is used everywhere (Calculate Now, annual demand, Dashboard, Reports). Seasonal events are added on top.', target: q('.fm-menu') },
  ],

  'Stock-Policy': [
    { title: 'Find a product', body: 'Click the search icon and type a product name, brand, model, category or supplier.', target: q('[data-tour="search"]') },
    { title: 'Filter and sort', body: 'Show only some products (edited, manual levels, no lead time, no sales…) and sort by name or reorder point. The number beside each choice = how many match.', target: q('[data-tour="filter"]') },
    { title: 'Product cards', body: 'One card per product: the reorder point (big), the colour bar (red Critical, yellow Low, green Healthy) and Safety · Lead · Max. A gold tag = set by hand (Manual, Days, Auto) or Edited. Click a card to edit it.', target: q('[data-tour="cards"]') },
    { title: 'Reorder point', body: 'Reorder point = safety stock + daily sales × lead time. At or below it the product is Low and joins the Reorder List.', target: q('[data-tour="col-point"]') },
    { title: 'Safety stock', body: 'Extra units kept for late deliveries or a busy week. Typed = your own number · Auto = worked out from past sales and the service level · Days = that many days of sales.', target: q('[data-tour="col-safety"]') },
    { title: 'Service level', body: 'Only for safety stock set to Auto: how sure the system should be that stock lasts until the delivery arrives. 95% = runs out in about 1 of 20 waits.', target: q('[data-tour="service"]') },
    { title: 'Lead time', body: 'Days from ordering to arrival. Blank (grey number) = the supplier’s or the default lead time.', target: q('[data-tour="col-lead"]') },
    { title: 'Status levels', body: 'The colour ranges. Auto: Low at the reorder point, Critical at the safety stock. Manual: type your own Low (yellow) and Critical (red).', target: q('[data-tour="col-status"]') },
    { title: 'Maximum', body: 'Auto = safety stock + daily sales × (lead time + days between purchases); "every" = days between purchases. Manual = a number you type. Above it the product shows as Overstock.', target: q('[data-tour="col-max"]') },
    { title: 'Variants', body: 'Products with colours / sizes: each variant has its own stock, Safety, Low and Critical. Grey numbers follow the product (split by each variant\u2019s share of sales); type a number to set it for that variant. Stock Control and the Reorder List use these.', target: q('[data-tour="variants"]') },
    { title: 'Reset a product', body: 'Puts this product back to the default safety stock and status levels.', target: q('[data-tour="reset"]') },
    { title: 'Apply your changes', body: 'Changed cards are marked "Edited". Nothing is saved until Apply Policy; then every page uses the new numbers. Discard undoes the changes.', target: q('[data-tour="apply"]') },
    ...TOP_BAR,
  ],

  Reports: [
    { title: 'Export report', body: 'Choose the reports and the time period, then download one Excel or PDF file.', target: anywhere('.rr-export-btn') },
    { title: 'Inventory Value', body: 'What the stock on hand is worth, each price batch at its own price, with the change over the last 8 weeks.', target: q('.rr-hero') },
    { title: 'Stock Health', body: 'Share of products in stock. Hover the colours for each status; click for the full report.', target: q('.rr-health-kpi') },
    { title: 'Stock In vs Stock Out', body: 'Units received and sold per week. Switch Area / Bar; hover for the numbers.', target: card('Stock In vs Stock Out') },
    { title: 'Stock Changes', body: 'Every stock entry of the last 8 weeks with its marks (price changed, edited, correction). "View" opens the full list.', target: card('Stock Changes') },
    { title: 'Report tables', body: 'Switch tables with the tabs. "Open the full report" shows everything; Export downloads it for any period.', target: q('.rr-table-card') },
    { title: 'Fast & Slow Moving', body: 'Best and worst sellers of the last 8 weeks. Switch Fast / Slow.', target: card('Fast & Slow Moving') },
    ...TOP_BAR,
  ],

  'Trash-Archive': [
    { title: 'Trash Bin | Archive', body: 'Super Admin: Trash Bin holds deleted records; Archive holds records moved out of the Trash Bin.', target: q('.tb-space-tabs') },
    { title: 'What to show', body: 'All, or only products, accounts, stock entries, suppliers or seasonal events. The number = how many.', target: q('.tb-kind-tabs') },
    { title: 'Search', body: 'Click the search icon and type a name.', target: q('.tb-search') },
    { title: 'Deleted by', body: 'Show only what one person deleted.', target: q('.tb-filter') },
    { title: 'Restore or remove', body: 'Each row can be restored. The Super Admin can also move it to the Archive or delete it for good.', target: () => q('.tb-unified-table')()?.closest('.sc-table-scroll') || q('.tb-unified-table')() },
    ...TOP_BAR,
  ],

  Staffs: [
    { title: 'Account summary', body: 'How many accounts there are, how many are active, and requests waiting.', target: q('.st-kpi-row') },
    { title: 'Accounts | Account requests', body: 'Accounts = everyone who can sign in. Account requests = people asking for an account (approve or decline).', target: q('.st-view-tabs') },
    { title: 'Search and role', body: 'Find a person or show only one role.', target: () => [q('.st-search-box')(), q('.st-role-filter')()] },
    { title: 'Account list', body: 'Role, status and two-step sign-in for each person. Use the row menu to change a role, deactivate or reset.', target: q('.st-table-scroll') },
    ...TOP_BAR,
  ],

  Setting: [
    { title: 'Preferences', body: 'Theme, and "Show field descriptions": turn it off to hide the helper texts across the system.', target: q('.s-prefs') },
    { title: 'Role Access', body: 'Super Admin: choose what Admins and Staff can see and do on each page.', target: q('.s-roles') },
    { title: 'Security and defaults', body: 'Rules for every account and product, like requiring two-step sign-in and the default lead time.', target: q('.s-rules:not(.s-maint)') },
    { title: 'Data & System', body: 'Export a backup file, import a backup, or reset the system.', target: q('.s-sys') },
    { title: 'Maintenance mode', body: 'Super Admin: lock everyone else out while uploading changes. They see "Under maintenance" until you turn it off.', target: q('.s-maint') },
    ...TOP_BAR,
  ],

  Profile: [
    { title: 'Your account', body: 'Your photo, name and role.', target: q('.pf-area-identity') },
    { title: 'Details', body: 'Your contact information.', target: q('.pf-area-details') },
    { title: 'What you can do', body: 'The pages and actions your role allows (set by the Super Admin in Role Access).', target: q('.pf-area-permissions') },
    { title: 'Security', body: 'Change your password and two-step sign-in.', target: q('.pf-area-security') },
    { title: 'Your activity', body: 'Your recent actions in the system.', target: q('.pf-area-activity') },
    ...TOP_BAR,
  ],
};
