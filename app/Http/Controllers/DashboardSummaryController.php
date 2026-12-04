<?php

namespace App\Http\Controllers;

use App\Models\Product;
use App\Models\StockMovement;
use App\Models\Supplier;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use App\Services\DemandReorderService;
use App\Services\ReorderPointService;

class DashboardSummaryController extends Controller
{
    public function __invoke(ReorderPointService $reorderPoints, \App\Services\SalesForecastService $forecasts): JsonResponse
    {
        $productRecords = Product::with(['safetyStock', 'supplier'])->withoutPhoto()->orderBy('name')->get();
        // Speed: read every product's sales once instead of once per product.
        // The same two services are used for every number on this page.
        $reorderPoints->preload($productRecords);
        // Products in the Trash Bin are left out of every number here.
        // Only the columns used here (not the product photos).
        $productsById = Product::query()->get(['id', 'code', 'name', 'deleted_at'])->keyBy('id');
        $forecasts->preload($productsById);
        $demandReorder = new DemandReorderService($forecasts, $reorderPoints);

        // Product ids that have at least one stock movement — only these are
        // "live" in Stock Control and eligible for stock alerts.
        $movedProductIds = StockMovement::query()->distinct()->pluck('product_id')->filter()->all();
        $movedSet = array_flip($movedProductIds);

        // Short photo links (not the photos themselves) for the Top Products Sold list.
        $photos = app(\App\Services\ProductPhotoService::class);

        $products = $productRecords
            ->map(fn (Product $product) => [
                'id' => $product->code,
                'name' => $product->name,
                'category' => $product->category,
                'image' => $photos->url($product),
                'stock' => $product->stock_on_hand,
                // Typed, Calculated or Days (Phase 8): the safety stock the formulas use.
                'safetyStock' => $product->safetyStock ? $reorderPoints->safetyStock($product) : null,
                'annualDemand' => $reorderPoints->annualDemand($product),
                // Policy lead time, else the supplier's — the same rule the
                // server uses for statuses, so the Dashboard matches Stock Control.
                'leadTimeDays' => $reorderPoints->leadTimeDays($product),
                'supplierId' => $product->supplier_id,
                // True once the product has any movement; used to keep brand-new
                // products out of the Stock Alerts list until they're tracked.
                'inStockControl' => isset($movedSet[$product->id]),
                // Above its maximum level (2026-12-04, panel revision 3.1).
                'overstock' => isset($movedSet[$product->id]) && $reorderPoints->isOverstock($product),
            ]);

        $kpis = [
            'totalProducts' => $productRecords->count(),
            'totalStockUnits' => (int) $productRecords->sum('stock_on_hand'),
            'lowStockItems' => $productRecords->filter(function (Product $product) use ($movedSet, $reorderPoints): bool {
                return isset($movedSet[$product->id])
                    && $reorderPoints->statusFor($product) !== 'healthy';
            })->count(),
            // Tracked products above their maximum level (2026-12-04).
            'overstockItems' => $products->where('overstock', true)->count(),
            'stockMovementsToday' => StockMovement::query()
                // The shop's today (Philippines), not the server's UTC date.
                ->whereDate('movement_date', today(config('app.business_timezone', 'Asia/Manila'))->toDateString())
                ->count(),
        ];

        // Monthly sales for the Sales History / Products with Sales cards:
        // real Stock Out entries (not corrections) plus Past Sales for months
        // before Stock Control began — the same sources the forecast uses.
        // (Read directly instead of the saved sales_history rows, which could
        // keep old numbers after a product's stock was cleared.)
        $monthly = [];
        $addSale = function (Product $product, string $month, int|float $units) use (&$monthly): void {
            $key = $product->id.'|'.$month;
            $monthly[$key] ??= [
                'productId' => $product->code,
                'productName' => $product->name,
                'periodDate' => $month,
                'unitsSold' => 0,
            ];
            $monthly[$key]['unitsSold'] += $units;
        };
        StockMovement::query()
            ->whereIn('product_id', $productsById->keys())
            ->where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->get(['product_id', 'qty', 'movement_date'])
            ->each(fn (StockMovement $m) => $addSale(
                $productsById[$m->product_id],
                $m->movement_date->copy()->startOfMonth()->toDateString(),
                (int) $m->qty
            ));
        // Past sales per month — monthly entries, or complete months worked out
        // from weekly entries — exactly as the monthly forecast uses them.
        \App\Models\PastSale::query()
            ->whereIn('product_id', $productsById->keys())
            ->get(['product_id', 'period_type', 'period_date', 'units_sold'])
            ->groupBy('product_id')
            ->each(function ($pastRows, $productId) use ($productsById, $forecasts, $addSale): void {
                $product = $productsById[$productId];
                $rows = $pastRows->map(fn ($past) => [
                    \Illuminate\Support\Carbon::parse($past->period_date)->toDateString(),
                    (float) $past->units_sold,
                    $past->period_type ?: 'month',
                ])->all();
                foreach ($forecasts->pastMonthlyTotals($product, $rows) as $month => $row) {
                    $addSale($product, $month, $row['unitsSold']);
                }
            });
        // 2026-11-08: send only what the Dashboard cards show, not the whole
        // history. Sales: from January of last year (the yearly chart compares
        // with last year). Stock entries: the last 12 months (Top Products
        // Sold, the charts, this month's numbers) plus the 12 newest entries
        // (Recent Activity), even if those are older.
        $shopNow = \App\Services\SalesForecastService::shopNow();
        $salesFrom = $shopNow->copy()->subYear()->startOfYear()->toDateString();
        $movementsFrom = $shopNow->copy()->startOfMonth()->subMonthsNoOverflow(12)->toDateString();
        $newestMovementIds = StockMovement::query()
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->limit(12)
            ->pluck('id');

        $salesHistory = collect(array_values($monthly))
            ->filter(fn (array $row) => $row['periodDate'] >= $salesFrom)
            ->sortBy('periodDate')
            ->values()
            ->map(fn (array $row, int $i) => ['id' => $i + 1] + $row);

        $stockMovements = StockMovement::with('product:id,code')
            ->where(fn ($query) => $query
                ->where('movement_date', '>=', $movementsFrom)
                ->orWhereIn('id', $newestMovementIds))
            ->orderBy('movement_date')
            ->orderBy('id')
            ->get(['id', 'product_id', 'product_name', 'variant_name', 'movement_date', 'movement_type', 'is_adjustment', 'qty', 'recorded_by', 'created_at'])
            ->map(fn (StockMovement $movement) => [
                'id' => $movement->id,
                'productId' => $movement->product?->code,
                'productName' => $movement->product_name,
                'date' => $movement->movement_date?->toDateString(),
                'type' => $movement->movement_type,
                'isAdjustment' => (bool) $movement->is_adjustment,
                'qty' => $movement->qty,
                // For the Recent Activity card: who saved it and which variant.
                'variant' => $movement->variant_name,
                'recordedBy' => $movement->recorded_by,
                'createdAt' => $movement->created_at?->toIso8601String(),
            ]);

        return response()->json([
            'kpis' => $kpis,
            'products' => $products,
            'salesHistory' => $salesHistory,
            'stockMovements' => $stockMovements,
            // Same products as the Reorder List page (at or below the Low
            // level); the forecast only adds "about N days left".
            'reorderSuggestions' => $demandReorder->reorderList(
                $productRecords->filter(fn (Product $product) => isset($movedSet[$product->id]))
            ),
            'supplierCount' => Supplier::whereHas('products')->count(),
            'userCount' => User::count(),
            'generatedAt' => now()->toIso8601String(),
        ]);
    }
}
