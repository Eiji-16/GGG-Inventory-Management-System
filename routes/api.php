<?php

use App\Http\Controllers\DashboardSummaryController;
use App\Http\Controllers\DataVersionController;
use App\Http\Controllers\CurrencyPreferenceController;
use App\Http\Controllers\ForecastController;
use App\Http\Controllers\PastSalesController;
use App\Http\Controllers\ProductController;
use App\Http\Controllers\ReportController;
use App\Http\Controllers\RestockRequestController;
use App\Http\Controllers\RoleAccessController;
use App\Http\Controllers\SafetyStockController;
use App\Http\Controllers\SeasonalEventController;
use App\Http\Controllers\StockMovementController;
use App\Http\Controllers\SupplierController;
use App\Http\Controllers\SystemDataController;
use App\Http\Controllers\SystemPreferencesController;
use App\Http\Controllers\TrashBinController;
use Illuminate\Support\Facades\Route;

Route::middleware(['web', 'auth', 'active'])->group(function (): void {
    // Role Access (Settings): everyone reads their own; Super Admin saves.
    Route::get('/role-access', [RoleAccessController::class, 'show']);
    Route::put('/role-access', [RoleAccessController::class, 'update']);

    Route::put('/settings/currency', [CurrencyPreferenceController::class, 'update'])->middleware('feature:settings.currency');
    // System rules (2026-11-11): default lead time, required authenticator,
    // last backup time. Everyone reads; only the Super Admin saves.
    Route::get('/settings/system', [SystemPreferencesController::class, 'show']);
    Route::put('/settings/system', [SystemPreferencesController::class, 'update'])->middleware('role:super_admin');
    Route::get('/dashboard/summary', DashboardSummaryController::class);
    Route::get('/reports', [ReportController::class, 'index'])->middleware('feature:reports.view');
    // Tiny "has anything changed?" check used for automatic refresh.
    Route::get('/data-version', DataVersionController::class);
    // Product list is read by Stock Control, Reorder Alerts, the calculator
    // and Forecasting, so reading stays open to every signed-in user (cost
    // prices are left out for roles without Products access).
    Route::get('/products', [ProductController::class, 'index']);
    Route::get('/products/{product}', [ProductController::class, 'show']);
    // Stock records: Stock Control, and the Reorder List's Received and
    // Restock Report windows (2026-11-07: no longer open to every role).
    Route::get('/stock-movements', [StockMovementController::class, 'index'])->middleware('feature:stock.view|reorder.view');
    // One product's price batches today (Stock Control → Movement History, 2026-12-04).
    Route::get('/price-batches', [ReportController::class, 'priceBatches'])->middleware('feature:stock.view|reorder.view');
    Route::get('/stock-activities', [StockMovementController::class, 'activities'])->middleware('feature:stock.history');
    // "New" entries highlighted in Stock Control → History, per user (2026-12-05).
    Route::get('/stock-read', [\App\Http\Controllers\StockReadController::class, 'show'])->middleware('feature:stock.view');
    Route::put('/stock-read', [\App\Http\Controllers\StockReadController::class, 'update'])->middleware('feature:stock.view');
    Route::get('/safety-stock', [SafetyStockController::class, 'index']);
    // Per-variant reorder points (2026-12-08, IT experts): saved in app_settings, no migration.
    Route::get('/variant-policies', [\App\Http\Controllers\VariantPolicyController::class, 'index']);
    Route::put('/variant-policies/{code}', [\App\Http\Controllers\VariantPolicyController::class, 'update'])->middleware('role:super_admin');

    // Stock Control — each action has its own Role Access box.
    Route::post('/stock-movements', [StockMovementController::class, 'store'])->middleware('feature:stock.create');
    // Undo a sale saved by mistake today (2026-11-22).
    Route::post('/stock-movements/undo-sale', [StockMovementController::class, 'undoSale'])->middleware('feature:stock.edit');
    Route::match(['put', 'patch'], '/stock-movements/{stockMovement}', [StockMovementController::class, 'update'])->middleware('feature:stock.edit');
    Route::delete('/stock-movements/{stockMovement}', [StockMovementController::class, 'destroy'])->middleware('feature:stock.delete');
    // Clearing ALL of a product's stock records.
    Route::delete('/stock-movements/products/{productCode}', [StockMovementController::class, 'clearProduct'])->middleware('feature:stock.clear');

    // Products & Suppliers
    Route::post('/products', [ProductController::class, 'store'])->middleware('feature:products.create');
    // Overall product import from Excel (2026-12-05, Phase 13): Super Admin only; commit=false = preview.
    Route::post('/products/import', [\App\Http\Controllers\ProductImportController::class, 'import'])->middleware('role:super_admin');
    // Selling price for new sales from Stock Control's edit window (2026-12-05).
    Route::put('/products/{code}/selling-price', [ProductController::class, 'setSellingPrice'])->middleware('feature:stock.edit|products.edit');
    Route::match(['put', 'patch'], '/products/{product}', [ProductController::class, 'update'])->middleware('feature:products.edit');
    Route::delete('/products/{product}', [ProductController::class, 'destroy'])->middleware('feature:products.delete');
    // The supplier list is also needed by the Add/Edit Product form.
    // "View suppliers" is now checked here too (2026-11-07).
    Route::get('/suppliers', [SupplierController::class, 'index'])->middleware('feature:suppliers.view|products.create|products.edit');
    Route::get('/suppliers/{supplier}', [SupplierController::class, 'show'])->middleware('feature:suppliers.view|products.create|products.edit');
    Route::post('/suppliers', [SupplierController::class, 'store'])->middleware('feature:suppliers.manage');
    Route::match(['put', 'patch'], '/suppliers/{supplier}', [SupplierController::class, 'update'])->middleware('feature:suppliers.manage');
    Route::delete('/suppliers/{supplier}', [SupplierController::class, 'destroy'])->middleware('feature:suppliers.manage');

    // Order Quantity Calculator
    Route::put('/products/{code}/eoq-costs', [SafetyStockController::class, 'saveEoqCosts'])->middleware('feature:calculator.save_costs');

    // Forecasting. "Order Now" and the calculator buttons also ask for a
    // forecast, so the calculator box is enough for that one request.
    Route::post('/forecasts', [ForecastController::class, 'store'])->middleware('feature:forecast.view|calculator.use');
    Route::get('/forecasts/history', [ForecastController::class, 'history'])->middleware('feature:forecast.view');
    // Forecast methods (2026-12-04, Phase 9): compare for anyone with Forecasting; choose = Admin / Super Admin.
    Route::get('/forecasts/methods', [ForecastController::class, 'methods'])->middleware('feature:forecast.view');
    Route::put('/forecasts/methods/{code}', [ForecastController::class, 'saveMethod'])->middleware('role:super_admin,admin');
    Route::get('/seasonal-events', [SeasonalEventController::class, 'index'])->middleware('feature:forecast.view');
    Route::post('/seasonal-events/suggest', [SeasonalEventController::class, 'suggest'])->middleware('feature:forecast.events');
    Route::post('/seasonal-events', [SeasonalEventController::class, 'store'])->middleware('feature:forecast.events');
    Route::match(['put', 'patch'], '/seasonal-events/{seasonal_event}', [SeasonalEventController::class, 'update'])->middleware('feature:forecast.events');
    Route::delete('/seasonal-events/{seasonal_event}', [SeasonalEventController::class, 'destroy'])->middleware('feature:forecast.events');
    Route::get('/past-sales', [PastSalesController::class, 'index'])->middleware('feature:forecast.view');
    Route::put('/past-sales', [PastSalesController::class, 'save'])->middleware('feature:forecast.past_sales');
    Route::post('/past-sales/import', [PastSalesController::class, 'import'])->middleware('feature:forecast.past_sales');

    // Reorder List → Received (proof photo + Stock In) and saved Restock
    // Report quantities (2026-11-03).
    Route::post('/reorder/receive', [StockMovementController::class, 'receive'])->middleware('feature:reorder.receive');
    Route::get('/stock-movements/{stockMovement}/proof', [StockMovementController::class, 'proof'])->middleware('feature:stock.view|reorder.receive');
    Route::get('/restock-report', [StockMovementController::class, 'restockReport'])->middleware('feature:reorder.view');
    // Reorder List → Deliveries (2026-12-05): arrivals history + Undo.
    Route::get('/deliveries', [\App\Http\Controllers\DeliveryController::class, 'index'])->middleware('feature:reorder.view');
    Route::post('/deliveries/{stockMovement}/undo', [\App\Http\Controllers\DeliveryController::class, 'undo'])->middleware('feature:reorder.receive|stock.delete');
    Route::post('/restock-report', [StockMovementController::class, 'saveRestockReport'])->middleware('feature:calculator.use');
    // Cancel a product's incoming stock (2026-12-04, Phase 7): same roles that save the report.
    Route::delete('/restock-report/{code}', [StockMovementController::class, 'cancelIncoming'])->middleware('feature:calculator.use');

    // Restock requests (Staff "Notify" in Reorder Alerts).
    Route::get('/restock-requests', [RestockRequestController::class, 'index'])->middleware('feature:reorder.notify|reorder.requests');
    Route::post('/restock-requests', [RestockRequestController::class, 'store'])->middleware('feature:reorder.notify');
    Route::put('/restock-requests/{restockRequest}/done', [RestockRequestController::class, 'done'])->middleware('feature:reorder.requests');

    // Trash Bin: the Super Admin, or an Admin with Role Access "Open Trash Bin
    // and restore" (2026-11-11). Admins can only see and restore Trash Bin
    // items (no accounts, no Archive, no permanent delete) — the controller
    // checks that part.
    Route::get('/trash', [TrashBinController::class, 'index'])->middleware('feature:trash.restore');
    Route::post('/trash/bulk', [TrashBinController::class, 'bulk'])->middleware('feature:trash.restore');

    // Safety Stock Policy stays Super Admin only (not in Role Access).
    Route::put('/safety-stock', [SafetyStockController::class, 'update'])
        ->middleware('role:super_admin');
    // "Being replaced by <newer product>" (2026-12-04, panel revision 3.1): Super Admin only.
    Route::put('/products/{code}/replaced-by', [ProductController::class, 'setReplacedBy'])
        ->middleware('role:super_admin');
});

// Settings → Data & System: full backup, import and System Reset.
// Super Admin only, and each action also needs the password (and a typed
// confirm phrase for import / reset). Limited to 5 tries per 10 minutes.
Route::middleware(['web', 'auth', 'active', 'role:super_admin'])->prefix('system')->group(function (): void {
    Route::get('/overview', [SystemDataController::class, 'overview']);
    Route::middleware('throttle:5,10')->group(function (): void {
        Route::post('/export', [SystemDataController::class, 'export']);
        Route::post('/import', [SystemDataController::class, 'import']);
        Route::post('/reset', [SystemDataController::class, 'reset']);
    });
});
