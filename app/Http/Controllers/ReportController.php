<?php

namespace App\Http\Controllers;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\StockMovement;
use App\Services\ReorderPointService;
use App\Services\RoleAccessService;
use App\Services\SalesForecastService;
use App\Models\PastSale;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Validation\ValidationException;

/**
 * ReportController — /api/reports
 *
 * Computes every Reports & Analytics tab from real data in one call:
 * stock summary, movement trend, top movers (last 12 months), demand forecast, AutoCalculator
 * log, inventory aging, and reorder-point. Read-only / derived — no new tables.
 *
 * Time period for exports (2026-12-03, panel revision 1.3/1.4):
 * /api/reports?from=YYYY-MM-DD&to=YYYY-MM-DD[&sections=a,b] builds the
 * reports for that period only (no from = all records up to "to"):
 *   - reports made of dated records keep only the records inside the period
 *     (Stock Movement, Top Moving, Fast & Slow, Calculator history);
 *   - Stock Summary shows stock at the start, Stock In, Stock Out,
 *     corrections and stock at the end of the period, for each product;
 *   - Reorder Point and Inventory Aging use the stock on the last day;
 *   - Demand Forecast stays this month's forecast and adds the units sold
 *     in the period.
 * Without from/to the screen's normal reports are returned, unchanged.
 */
class ReportController extends Controller
{
    public function __construct(
        private readonly ReorderPointService $reorderPoints,
        private readonly SalesForecastService $forecasts,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $products = Product::query()
            ->whereNull('products.deleted_at')
            ->with(['safetyStock', 'supplier'])
            ->withoutPhoto()
            ->orderBy('name')
            ->get();
        // Speed: read every product's sales once instead of once per product.
        $this->reorderPoints->preload($products);
        $this->forecasts->preload($products);

        // Role Access: only build the tabs this user is allowed to see.
        $allowed = RoleAccessService::effectiveFor($request->user());
        $can = fn (string $section): bool => $allowed[RoleAccessService::REPORT_SECTIONS[$section]] ?? false;

        // Products with at least one stock entry ("tracked"). The Reorder List
        // and the Dashboard's Low Stock count only use these (2026-11-08), so
        // a brand-new product with no entries is not listed as needing a restock.
        $tracked = array_flip(StockMovement::query()->distinct()->pluck('product_id')->filter()->all());

        $period = $this->periodFrom($request);
        if ($period !== null) {
            ['from' => $from, 'to' => $to] = $period;
            // Stock of every product on each side of the period, read once and
            // only when a report needs it.
            $ledger = null;
            $stockLedger = function () use (&$ledger, $products, $from, $to) {
                return $ledger ??= $this->stockLedger($products, $from, $to);
            };
            $builders = [
                'stockSummary'   => fn () => $this->stockSummaryForPeriod($products, $stockLedger(), $from, $to),
                'stockMovement'  => fn () => $this->stockMovementForPeriod($from, $to),
                'topMoving'      => fn () => $this->topMoving($products, $from, $to),
                'fastSlowMoving' => fn () => $this->fastSlowMoving($products, $from, $to, $stockLedger()),
                'demandForecast' => fn () => $this->demandForecast($products, $from, $to),
                'autoCalculator' => fn () => $this->autoCalculatorLog($from, $to),
                'inventoryAging' => fn () => $this->inventoryAgingAsOf($products, $stockLedger(), $to),
                'reorderPoint'   => fn () => $this->reorderPointAsOf($products, $stockLedger()),
                // Phase 12 (2026-12-05): KPIs from the professor's PDF.
                'inventoryKpis'  => fn () => $this->inventoryKpis($products, $stockLedger(), $from, $to),
            ];
        } else {
            $builders = [
                'stockSummary'   => fn () => $this->stockSummary($products, $tracked),
                'stockMovement'  => fn () => $this->stockMovement(),
                'topMoving'      => fn () => $this->topMoving($products),
                'fastSlowMoving' => fn () => $this->fastSlowMoving($products),
                'demandForecast' => fn () => $this->demandForecast($products),
                'autoCalculator' => fn () => $this->autoCalculatorLog(),
                'inventoryAging' => fn () => $this->inventoryAging($products),
                'reorderPoint'   => fn () => $this->reorderPoint($products, $tracked),
            ];
        }

        // ?sections=a,b — an export of one report builds only what it needs.
        $wanted = $request->filled('sections')
            ? array_flip(array_map('trim', explode(',', (string) $request->query('sections'))))
            : null;

        $payload = ['generatedAt' => now()->toIso8601String()];
        if ($period !== null) {
            $payload['period'] = [
                'from' => $period['from']->toDateString(),
                'to'   => $period['to']->toDateString(),
                'allRecords' => $period['allRecords'],
            ];
        }
        foreach ($builders as $section => $build) {
            if ($can($section) && ($wanted === null || isset($wanted[$section]))) {
                $payload[$section] = $build();
            }
        }

        return response()->json($payload);
    }

    /**
     * The export's time period from ?from=&to= (shop dates), or null for the
     * normal on-screen reports. No "from" = all records up to "to".
     *
     * @return array{from: Carbon, to: Carbon, allRecords: bool}|null
     */
    private function periodFrom(Request $request): ?array
    {
        if (! $request->filled('from') && ! $request->filled('to')) {
            return null;
        }
        $data = $request->validate([
            'from' => ['nullable', 'date_format:Y-m-d'],
            'to'   => ['required', 'date_format:Y-m-d'],
        ], [
            'to.required' => 'Choose the last day of the period.',
            'from.date_format' => 'The first day is not a valid date.',
            'to.date_format' => 'The last day is not a valid date.',
        ]);
        $to = Carbon::parse($data['to'])->startOfDay();
        if ($to->gt($this->shopToday())) {
            throw ValidationException::withMessages(['to' => 'The period cannot end after today.']);
        }
        $allRecords = empty($data['from']);
        $from = $allRecords ? ($this->earliestRecordDate() ?? $to->copy()) : Carbon::parse($data['from'])->startOfDay();
        if ($from->gt($to)) {
            if (! $allRecords) {
                throw ValidationException::withMessages(['from' => 'The first day must be on or before the last day.']);
            }
            $from = $to->copy();
        }

        return ['from' => $from, 'to' => $to, 'allRecords' => $allRecords];
    }

    /** The oldest date of any stock entry, past sale or calculation ("All records"). */
    private function earliestRecordDate(): ?Carbon
    {
        $dates = array_filter([
            StockMovement::query()->min('movement_date'),
            PastSale::query()->min('period_date'),
            ActivityLog::where('action', 'formula.compute')->min('created_at'),
        ]);
        if (! $dates) {
            return null;
        }

        return Carbon::parse(substr((string) min(array_map(fn ($d) => substr((string) $d, 0, 10), $dates)), 0, 10))->startOfDay();
    }

    /**
     * Stock of each product around the period, from the stock entries
     * (2026-12-03). Stock at the end = stock now − every entry dated after
     * the period. Stock at the start = stock at the end − Stock In + Stock
     * Out − corrections inside the period, so start + in − out ± corrections
     * always equals the end.
     *
     * @return array<int, array{start: int, in: int, out: int, corrections: int, end: int, tracked: bool}>
     */
    private function stockLedger($products, Carbon $from, Carbon $to): array
    {
        $dayAfterTo = $to->copy()->addDay()->toDateString();
        $moves = StockMovement::query()
            ->where('movement_date', '>=', $from->toDateString())
            ->toBase()
            ->get(['product_id', 'movement_type', 'is_adjustment', 'qty', 'movement_date']);

        $after = [];
        $in = [];
        $out = [];
        $corrections = [];
        foreach ($moves as $m) {
            $id = (int) $m->product_id;
            $qty = (int) $m->qty;
            $signed = $m->movement_type === 'in' ? $qty : -$qty;
            if (substr((string) $m->movement_date, 0, 10) >= $dayAfterTo) {
                $after[$id] = ($after[$id] ?? 0) + $signed;
            } elseif ((bool) $m->is_adjustment) {
                $corrections[$id] = ($corrections[$id] ?? 0) + $signed;
            } elseif ($m->movement_type === 'in') {
                $in[$id] = ($in[$id] ?? 0) + $qty;
            } else {
                $out[$id] = ($out[$id] ?? 0) + $qty;
            }
        }

        // A product counts as "tracked" once it has an entry on or before the last day.
        $firstEntry = StockMovement::query()
            ->selectRaw('product_id, MIN(movement_date) as first_date')
            ->groupBy('product_id')
            ->pluck('first_date', 'product_id');

        $ledger = [];
        foreach ($products as $p) {
            $id = $p->id;
            $end = (int) $p->stock_on_hand - ($after[$id] ?? 0);
            $periodIn = $in[$id] ?? 0;
            $periodOut = $out[$id] ?? 0;
            $fix = $corrections[$id] ?? 0;
            $first = isset($firstEntry[$id]) ? substr((string) $firstEntry[$id], 0, 10) : null;
            $ledger[$id] = [
                'start' => $end - $periodIn + $periodOut - $fix,
                'in' => $periodIn,
                'out' => $periodOut,
                'corrections' => $fix,
                'end' => $end,
                'tracked' => $first !== null && $first < $dayAfterTo,
            ];
        }

        return $ledger;
    }

    /**
     * Today on the shop's clock (Philippines) as a plain date at midnight
     * (2026-11-08). The server clock is UTC, so before 8 AM it was still
     * "yesterday" there: on a Monday morning the weekly charts showed last week.
     */
    private function shopToday(): \Illuminate\Support\Carbon
    {
        return \Illuminate\Support\Carbon::parse(SalesForecastService::shopNow()->toDateString());
    }

    /**
     * Same four statuses as Stock Control, the Dashboard and Reorder Alerts,
     * plus "Overstock" (2026-12-04, panel revision 3.1) in place of "In Stock"
     * when the stock is above the product's maximum level.
     */
    private function statusFor(Product $p, ?int $stock = null): string
    {
        return match ($this->reorderPoints->statusFor($p, $stock)) {
            'out' => 'Out of Stock',
            'critical' => 'Critical',
            'low' => 'Low Stock',
            default => $this->reorderPoints->isOverstock($p, $stock) ? 'Overstock' : 'In Stock',
        };
    }

    /**
     * Overstock details for a Stock Summary row (2026-12-04): maximum level,
     * days of stock, how many units over, and the notes the Overstock tab
     * shows (sales trending down, being replaced by a newer product).
     *
     * @param  array<int, string>  $names  product id => name
     */
    private function overstockColumns(Product $p, int $stock, array $names): array
    {
        $levels = $this->reorderPoints->stockLevels($p, $stock);
        $replacedBy = $p->replaced_by_product_id !== null ? ($names[$p->replaced_by_product_id] ?? null) : null;

        return [
            'maximum'      => $levels['maximumLevel'],
            'maximumMode'  => $levels['maximumMode'],
            'daysOfStock'  => $levels['daysOfStock'],
            'forecastMonthly' => $levels['forecastMonthly'],
            'overBy'       => $levels['overBy'],
            'trendingDown' => $this->reorderPoints->trendingDown($p) !== null,
            'replacedBy'   => $replacedBy,
        ];
    }

    /**
     * Cost per unit for inventory value: the product's unit cost if one is
     * set, otherwise the unit price on its latest Stock In that has a price.
     * (The screens record prices on each stock transaction, so products.unit_cost
     * is usually empty — using it alone made Inventory Value always 0.)
     *
     * @return array<int, float>  product id => cost
     */
    private function unitCosts($products, ?Carbon $asOf = null): array
    {
        $onlyIds = count($products) <= 50 ? collect($products)->pluck('id')->all() : null;
        $latestInPrice = StockMovement::query()
            ->when($onlyIds !== null, fn ($query) => $query->whereIn('product_id', $onlyIds))
            ->where('movement_type', 'in')
            ->where('is_adjustment', false)
            ->where('unit_price', '>', 0)   // a price of 0 is "no price" (2026-11-17)
            // Export period (2026-12-03): the latest price up to the period's last day.
            ->when($asOf, fn ($query) => $query->where('movement_date', '<', $asOf->copy()->addDay()->toDateString()))
            ->orderBy('movement_date')
            ->orderBy('id')
            ->get(['product_id', 'unit_price'])
            ->keyBy('product_id')        // last one wins = latest
            ->map(fn ($row) => (float) $row->unit_price);

        $costs = [];
        foreach ($products as $p) {
            $cost = $p->unit_cost !== null && (float) $p->unit_cost > 0 ? (float) $p->unit_cost : ($latestInPrice[$p->id] ?? null);
            if ($cost !== null) {
                $costs[$p->id] = $cost;
            }
        }

        return $costs;
    }

    /* ===== PRICE BATCHES (2026-12-04, team) =====
       "If it was recorded at ₱12, keep that; when it changes to ₱15, record
       it separately, even for the same product." Each Stock In price is its
       own batch; a Stock Out (or a correction down) takes from the OLDEST
       batch first (First In, First Out). Inventory value = each batch's
       units × its own price, never all units at the latest price.
       - A correction up adds units at the product's latest price.
       - A price of 0 / no price = an unpriced batch (left out of the value).
       - Stock not covered by any entry (older opening stock) is valued at
         the latest price, like before; a product's own unit cost (if set)
         still wins for the whole stock.
       Worked out from the stock entries, so no new table is needed.
       @return array<int, array{lots: array, value: float, priced: int, unpriced: int, hasPrice: bool}> */
    /** Speed (2026-12-05): the same batches asked twice in one request are worked out once. */
    private array $priceLotsCache = [];

    private function priceLots($products, array $stockByProduct, ?Carbon $asOf = null): array
    {
        $cacheKey = ($asOf?->toDateString() ?? 'now').'|'.md5(json_encode($stockByProduct)).'|'.md5(implode(',', collect($products)->pluck('id')->all()));
        return $this->priceLotsCache[$cacheKey] ??= $this->computePriceLots($products, $stockByProduct, $asOf);
    }

    private function computePriceLots($products, array $stockByProduct, ?Carbon $asOf = null): array
    {
        $fallback = $this->unitCosts($products, $asOf);   // product cost, else latest Stock In price
        // One product (Stock Control's Movement History): read only its entries.
        $onlyIds = count($products) <= 50 ? collect($products)->pluck('id')->all() : null;
        $rows = StockMovement::query()
            ->when($onlyIds !== null, fn ($query) => $query->whereIn('product_id', $onlyIds))
            ->when($asOf, fn ($query) => $query->where('movement_date', '<', $asOf->copy()->addDay()->toDateString()))
            ->orderBy('movement_date')
            ->orderBy('id')
            ->toBase()
            ->get(['product_id', 'movement_type', 'is_adjustment', 'qty', 'unit_price', 'movement_date'])
            ->groupBy('product_id');

        $take = function (array &$lots, int $qty): void {
            while ($qty > 0 && $lots) {
                $used = min($qty, $lots[0]['qty']);
                $lots[0]['qty'] -= $used;
                $qty -= $used;
                if ($lots[0]['qty'] <= 0) {
                    array_shift($lots);
                }
            }
        };

        $result = [];
        foreach ($products as $p) {
            $stock = max(0, (int) ($stockByProduct[$p->id] ?? 0));
            $ownCost = $p->unit_cost !== null && (float) $p->unit_cost > 0 ? (float) $p->unit_cost : null;
            $lots = [];
            if ($ownCost !== null) {
                $lots = $stock > 0 ? [['price' => round($ownCost, 2), 'qty' => $stock, 'since' => null]] : [];
            } else {
                $lastPrice = null;
                foreach ($rows->get($p->id, []) as $m) {
                    $qty = (int) $m->qty;
                    $price = $m->unit_price !== null && (float) $m->unit_price > 0 ? round((float) $m->unit_price, 2) : null;
                    if ($m->movement_type === 'in') {
                        if ((bool) $m->is_adjustment) {
                            $price = $lastPrice;
                        } elseif ($price !== null) {
                            $lastPrice = $price;
                        }
                        $date = substr((string) $m->movement_date, 0, 10);
                        $last = count($lots) - 1;
                        if ($last >= 0 && $lots[$last]['price'] === $price) {
                            $lots[$last]['qty'] += $qty;   // same price again = same batch
                        } else {
                            $lots[] = ['price' => $price, 'qty' => $qty, 'since' => $date];
                        }
                    } else {
                        $take($lots, $qty);
                    }
                }
                $inLots = array_sum(array_column($lots, 'qty'));
                if ($inLots > $stock) {
                    $take($lots, $inLots - $stock);
                } elseif ($inLots < $stock) {
                    $older = $fallback[$p->id] ?? null;
                    array_unshift($lots, ['price' => $older !== null ? round((float) $older, 2) : null, 'qty' => $stock - $inLots, 'since' => null]);
                }
            }
            $value = 0.0;
            $priced = 0;
            $unpriced = 0;
            foreach ($lots as $lot) {
                if ($lot['price'] === null) {
                    $unpriced += $lot['qty'];
                } else {
                    $value += $lot['qty'] * $lot['price'];
                    $priced += $lot['qty'];
                }
            }
            $result[$p->id] = [
                'lots' => array_values($lots),
                'value' => round($value, 2),
                'priced' => $priced,
                'unpriced' => $unpriced,
                'hasPrice' => $priced > 0 || ($stock === 0 && isset($fallback[$p->id])),
            ];
        }

        return $result;
    }

    private function stockSummary($products, array $tracked = []): array
    {
        $totalStock = 0;
        $low = 0;
        $critical = 0;
        $out = 0;
        $value = 0.0;
        $unpricedInStock = 0;
        $overstock = 0;
        $rows = [];
        $lots = $this->priceLots($products, $products->mapWithKeys(fn ($p) => [$p->id => (int) $p->stock_on_hand])->all());
        $names = $products->pluck('name', 'id')->all();

        foreach ($products as $p) {
            $stock = (int) $p->stock_on_hand;
            // No Stock Control entries yet: "No Stock Records" instead of
            // Low/Critical/Out (2026-11-10). The cards already skip these
            // products, like the Dashboard and the Reorder List, so the table
            // now agrees with them.
            $status = isset($tracked[$p->id]) ? $this->statusFor($p) : 'No Stock Records';
            $totalStock += $stock;
            // Low / Critical / Out counts: tracked products only, the same
            // as the Dashboard's Low Stock Items and the Reorder List.
            if (isset($tracked[$p->id])) {
                if ($status === 'Low Stock') $low++;
                if ($status === 'Critical') $critical++;
                if ($status === 'Out of Stock') $out++;
                if ($status === 'Overstock') $overstock++;
            }
            $batch = $lots[$p->id];
            $value += $batch['value'];
            if ($stock > 0 && $batch['unpriced'] > 0) {
                $unpricedInStock++;
            }

            $rows[] = [
                'productId' => $p->code,
                'product'   => $p->name,
                'category'  => $p->category ?? '—',
                'stock'     => $stock,
                // Average cost of the units left (each batch at its own price).
                'unitCost'  => $batch['priced'] > 0 ? round($batch['value'] / $batch['priced'], 2) : null,
                'value'     => $batch['hasPrice'] ? $batch['value'] : null,
                'lots'      => $batch['lots'],
                'status'    => $status,
            ] + $this->overstockColumns($p, $stock, $names);
        }

        return [
            'kpis' => [
                'totalStock'     => $totalStock,
                'productCount'   => $products->count(),
                // Low Stock Items = Low + Critical (both need reordering).
                'lowStock'       => $low + $critical,
                'criticalStock'  => $critical,
                'outOfStock'     => $out,
                'inventoryValue' => round($value, 2),
                // In-stock products with no cost yet (left out of the value).
                'unpricedProducts' => $unpricedInStock,
                // Above their maximum level (2026-12-04).
                'overstock'      => $overstock,
            ],
            'rows' => $rows,
        ];
    }

    /**
     * Stock Summary for an export period (2026-12-03): for each product the
     * stock at the start, Stock In, Stock Out, corrections and the stock at
     * the end of the period. Value, status and the cards use the stock at the
     * end (statuses use today's safety stock settings).
     */
    private function stockSummaryForPeriod($products, array $ledger, Carbon $from, Carbon $to): array
    {
        $lots = $this->priceLots($products, array_map(fn ($l) => $l['end'], $ledger), $to);
        $kpis = ['totalStock' => 0, 'productCount' => $products->count(), 'lowStock' => 0, 'criticalStock' => 0, 'outOfStock' => 0, 'inventoryValue' => 0.0, 'unpricedProducts' => 0, 'overstock' => 0];
        $rows = [];
        $names = $products->pluck('name', 'id')->all();
        foreach ($products as $p) {
            $l = $ledger[$p->id];
            $stock = $l['end'];
            $status = $l['tracked'] ? $this->statusFor($p, $stock) : 'No Stock Records';
            $kpis['totalStock'] += $stock;
            if ($l['tracked']) {
                if ($status === 'Low Stock' || $status === 'Critical') $kpis['lowStock']++;
                if ($status === 'Critical') $kpis['criticalStock']++;
                if ($status === 'Out of Stock') $kpis['outOfStock']++;
                if ($status === 'Overstock') $kpis['overstock']++;
            }
            $batch = $lots[$p->id];
            $kpis['inventoryValue'] += $batch['value'];
            if ($stock > 0 && $batch['unpriced'] > 0) {
                $kpis['unpricedProducts']++;
            }
            $rows[] = [
                'productId'    => $p->code,
                'product'      => $p->name,
                'category'     => $p->category ?? '—',
                'openingStock' => $l['start'],
                'stockIn'      => $l['in'],
                'stockOut'     => $l['out'],
                'corrections'  => $l['corrections'],
                'stock'        => $stock,   // stock at the end of the period
                'unitCost'     => $batch['priced'] > 0 ? round($batch['value'] / $batch['priced'], 2) : null,
                'value'        => $batch['hasPrice'] ? $batch['value'] : null,
                'lots'         => $batch['lots'],
                'status'       => $status,
            ] + $this->overstockColumns($p, $stock, $names);
        }
        $kpis['inventoryValue'] = round($kpis['inventoryValue'], 2);

        return [
            'kpis' => $kpis,
            'rows' => $rows,
            'entries' => $this->stockEntriesForPeriod($products, $ledger, $from, $to),
            'edits' => $this->stockEditsForPeriod($from, $to),
            // 2026-12-04 (polish): each product's last Stock In / Stock Out
            // price before the period, so the first entry of the period can
            // also show "Price ↑/↓ old → new" (Stock Changes, Price Changes).
            'lastPrices' => $this->lastPricesBefore($from, $to),
        ];
    }

    /**
     * The last saved price of each product before $from, per type:
     * ['PRD-1' => ['in' => 12.0, 'out' => 18.5]]. Corrections and price 0
     * ("no price") are skipped, like the price marks.
     */
    private function lastPricesBefore(Carbon $from, Carbon $to): array
    {
        $latest = [];
        StockMovement::query()
            ->join('products', 'products.id', '=', 'stock_movements.product_id')
            // Only products that moved inside the period (the ones the marks need).
            ->whereIn('stock_movements.product_id', fn ($query) => $query->select('product_id')
                ->from('stock_movements')
                ->whereNull('deleted_at')
                ->where('movement_date', '>=', $from->toDateString())
                ->where('movement_date', '<', $to->copy()->addDay()->toDateString()))
            ->where('stock_movements.is_adjustment', false)
            ->where('stock_movements.unit_price', '>', 0)
            ->where('stock_movements.movement_date', '<', $from->toDateString())
            ->orderBy('stock_movements.movement_date')
            ->orderBy('stock_movements.id')
            ->toBase()
            ->get(['products.code', 'stock_movements.movement_type', 'stock_movements.unit_price'])
            ->each(function ($row) use (&$latest): void {
                // Oldest first, so the last one written is the latest.
                $latest[$row->code][$row->movement_type === 'in' ? 'in' : 'out'] = round((float) $row->unit_price, 2);
            });

        return $latest;
    }

    /**
     * GET /api/price-batches?product={code} (2026-12-04, polish): the price
     * batches of one product's stock today — "5 left at ₱12 · 8 at ₱15" in
     * Stock Control's Movement History. Same rule as the Reports value
     * (each Stock In price is its own batch, oldest sold first).
     */
    public function priceBatches(Request $request): JsonResponse
    {
        $data = $request->validate(['product' => ['required', 'string', 'max:100']]);
        $product = Product::query()->withoutPhoto()->where('code', $data['product'])->firstOrFail();
        $batch = $this->priceLots(collect([$product]), [$product->id => (int) $product->stock_on_hand])[$product->id];

        return response()->json([
            'productId' => $product->code,
            'stock'     => (int) $product->stock_on_hand,
            'lots'      => array_values(array_filter($batch['lots'], fn ($lot) => (int) $lot['qty'] > 0)),
            'value'     => $batch['hasPrice'] ? $batch['value'] : null,
            'unitCost'  => $batch['priced'] > 0 ? round($batch['value'] / $batch['priced'], 2) : null,
            'unpriced'  => $batch['unpriced'],
            // A product's own unit cost is used for the whole stock.
            'ownCost'   => $product->unit_cost !== null && (float) $product->unit_cost > 0,
        ]);
    }

    /**
     * Every stock entry inside the export period, one row per entry, so a
     * product shows once for each date it moved (2026-12-03, team request):
     * products A–Z, then date. "Stock after" starts from the product's stock
     * at the start of the period, so it matches the totals table.
     */
    private function stockEntriesForPeriod($products, array $ledger, Carbon $from, Carbon $to): array
    {
        $byProduct = StockMovement::query()
            ->where('movement_date', '>=', $from->toDateString())
            ->where('movement_date', '<', $to->copy()->addDay()->toDateString())
            ->orderBy('movement_date')
            ->orderBy('id')
            ->toBase()
            ->get(['id', 'product_id', 'movement_type', 'is_adjustment', 'qty', 'movement_date', 'unit_price', 'recorded_by'])
            ->groupBy('product_id');

        $entries = [];
        foreach ($products as $p) {
            $balance = (int) ($ledger[$p->id]['start'] ?? 0);
            foreach ($byProduct->get($p->id, []) as $m) {
                $change = $m->movement_type === 'in' ? (int) $m->qty : -(int) $m->qty;
                $balance += $change;
                $entries[] = [
                    'productId'  => $p->code,
                    'product'    => $p->name,
                    'date'       => substr((string) $m->movement_date, 0, 10),
                    'type'       => (bool) $m->is_adjustment ? 'Correction' : ($m->movement_type === 'in' ? 'Stock In' : 'Stock Out'),
                    'change'     => $change,
                    'stockAfter' => $balance,
                    // 2026-12-04 (Stock Changes card): each entry's own price and who recorded it.
                    'id'         => (int) $m->id,
                    'unitPrice'  => $m->unit_price !== null ? round((float) $m->unit_price, 2) : null,
                    'recordedBy' => $m->recorded_by,
                ];
            }
        }

        return $entries;
    }



    /**
     * Stock entries edited inside the period (2026-12-04, Stock Changes card):
     * the "stock.edit" activity log with its old → new values (meta.changes).
     */
    private function stockEditsForPeriod(Carbon $from, Carbon $to): array
    {
        return ActivityLog::query()
            ->with('user:id,name')
            ->where('action', 'stock.edit')
            ->where('created_at', '>=', $from->copy()->startOfDay()->subHours(8))   // shop days (UTC+8)
            ->where('created_at', '<', $to->copy()->addDay()->startOfDay()->subHours(8))
            ->orderBy('id')
            ->get()
            ->map(fn (ActivityLog $log) => [
                'movementId' => (int) ($log->meta['movementId'] ?? 0),
                'productId'  => $log->meta['productId'] ?? null,
                'product'    => $log->meta['product'] ?? null,
                'changes'    => is_array($log->meta['changes'] ?? null) ? $log->meta['changes'] : [],
                'by'         => $log->user?->name,
                'at'         => $log->created_at?->toIso8601String(),
            ])
            ->all();
    }

    /**
     * Stock in / out / net inside an export period (2026-12-03): one row per
     * week (Monday start) for periods up to 92 days, otherwise one per month.
     * The first and last rows only count the days inside the period.
     * Corrections are left out, like the on-screen report.
     */
    private function stockMovementForPeriod(Carbon $from, Carbon $to): array
    {
        $grouping = $from->diffInDays($to, true) + 1 <= 92 ? 'week' : 'month';
        $bucketStart = fn (Carbon $date) => $grouping === 'week'
            ? $date->copy()->startOfWeek(Carbon::MONDAY)
            : $date->copy()->startOfMonth();

        $buckets = [];
        for ($start = $bucketStart($from); $start->lte($to); $start = $grouping === 'week' ? $start->copy()->addWeek() : $start->copy()->addMonthNoOverflow()) {
            $shown = $start->lt($from) ? $from : $start;
            $buckets[$start->toDateString()] = [
                'period'    => $grouping === 'week' ? $shown->format('M j, Y') : $start->format('M Y'),
                'weekStart' => $start->toDateString(),
                'in'        => 0,
                'out'       => 0,
            ];
        }

        $movements = StockMovement::where('is_adjustment', false)
            ->where('movement_date', '>=', $from->toDateString())
            ->where('movement_date', '<', $to->copy()->addDay()->toDateString())
            ->toBase()
            ->get(['movement_type', 'qty', 'movement_date']);
        foreach ($movements as $m) {
            $key = $bucketStart(Carbon::parse(substr((string) $m->movement_date, 0, 10)))->toDateString();
            if (isset($buckets[$key])) {
                $buckets[$key][$m->movement_type === 'in' ? 'in' : 'out'] += (int) $m->qty;
            }
        }

        $rows = array_values(array_map(function ($b) {
            $b['net'] = $b['in'] - $b['out'];
            return $b;
        }, $buckets));

        return ['grouping' => $grouping, 'rows' => $rows];
    }

    /**
     * Stock in / out / net for each of the last 8 weeks (Monday start),
     * including weeks with no movement, labelled by the week's Monday.
     * Corrections (counted-stock adjustments) are not purchases or sales, so
     * they are left out.
     */
    private function stockMovement(): array
    {
        $weeks = 8;
        $firstWeek = $this->shopToday()->startOfWeek(\Illuminate\Support\Carbon::MONDAY)->subWeeks($weeks - 1);
        $byWeek = [];
        for ($w = 0; $w < $weeks; $w++) {
            $start = $firstWeek->copy()->addWeeks($w);
            $byWeek[$start->toDateString()] = [
                'period'    => $start->format('M j'),
                'weekStart' => $start->toDateString(),
                'in'        => 0,
                'out'       => 0,
            ];
        }

        $movements = StockMovement::where('is_adjustment', false)
            ->where('movement_date', '>=', $firstWeek->toDateString())
            ->get(['movement_type', 'qty', 'movement_date']);

        foreach ($movements as $m) {
            $key = $m->movement_date->copy()->startOfWeek(\Illuminate\Support\Carbon::MONDAY)->toDateString();
            if (! isset($byWeek[$key])) {
                continue;   // a future-dated entry
            }
            $byWeek[$key][$m->movement_type === 'in' ? 'in' : 'out'] += (int) $m->qty;
        }

        $rows = array_values(array_map(function ($w) {
            $w['net'] = $w['in'] - $w['out'];
            return $w;
        }, $byWeek));

        return ['rows' => $rows];
    }

    /**
     * Past Sales units of one product from $start (a plain date) up to today.
     * Months fully inside count fully; the month $start falls in counts only
     * for its days from $start (same rule as the annual demand). Only months
     * before the product's Stock Control records begin are given, so a sale
     * is never counted twice with Stock Out (2026-11-17).
     */
    private function pastUnitsSince(Product $p, \Illuminate\Support\Carbon $start, ?Carbon $end = null): float
    {
        $units = 0.0;
        foreach ($this->forecasts->pastMonthlyTotals($p) as $month => $row) {
            $monthStart = \Illuminate\Support\Carbon::parse($month)->startOfMonth();
            $monthEnd = $monthStart->copy()->endOfMonth()->startOfDay();
            if ($monthEnd->lt($start) || ($end !== null && $monthStart->gt($end))) {
                continue;
            }
            // Export period (2026-12-03): a month cut by the period's last day
            // also counts only its days inside the period.
            $first = $monthStart->lt($start) ? $start : $monthStart;
            $last = ($end !== null && $monthEnd->gt($end)) ? $end : $monthEnd;
            $share = 1.0;
            if ($first->gt($monthStart) || $last->lt($monthEnd)) {
                $daysInside = (int) round($first->diffInDays($last, true)) + 1;
                $share = $daysInside / $monthStart->daysInMonth;
            }
            $units += (float) $row['unitsSold'] * $share;
        }

        return $units;
    }

    /**
     * Rank products by units sold in the last 12 months (this month and the
     * 11 before it — the same months as the Dashboard's Top Products Sold):
     * Stock Out (not corrections) plus Past Sales (2026-11-17; it used to
     * count Stock Out only, so imported sales history was missing).
     *
     * Sales Value = units × the selling price saved on each sale. Sales
     * without a price (and Past Sales, which have no price) use the product's
     * latest selling price, or its latest Stock In price if it was never sold
     * with a price — the row says which, so $0 is never shown for a product
     * that has a price.
     */
    private function topMoving($products, ?Carbon $periodFrom = null, ?Carbon $periodTo = null): array
    {
        // Export period (2026-12-03): units sold from $periodFrom to $periodTo.
        $today = $periodTo ? $periodTo->copy() : $this->shopToday();
        $since = $periodFrom ? $periodFrom->copy() : $today->copy()->startOfMonth()->subMonthsNoOverflow(11);

        $out = StockMovement::where('movement_type', 'out')
            ->where('is_adjustment', false)
            // "Before tomorrow" instead of "up to today": some databases save the
            // date with a time (2026-11-17 00:00:00), which is after "2026-11-17".
            ->where('movement_date', '>=', $since->toDateString())
            ->where('movement_date', '<', $today->copy()->addDay()->toDateString())
            ->selectRaw('product_id, SUM(qty) as units,
                SUM(CASE WHEN unit_price > 0 THEN qty ELSE 0 END) as priced_units,
                SUM(CASE WHEN unit_price > 0 THEN qty * unit_price ELSE 0 END) as priced_value')
            ->groupBy('product_id')
            ->get()
            ->keyBy('product_id');

        // Latest selling price of each product (any date).
        $lastSellingPrice = StockMovement::query()
            ->where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->where('unit_price', '>', 0)
            ->orderBy('movement_date')
            ->orderBy('id')
            ->get(['product_id', 'unit_price'])
            ->keyBy('product_id')        // last one wins = latest
            ->map(fn ($row) => (float) $row->unit_price);
        $costs = $this->unitCosts($products);
        // Units sold at each selling price (2026-12-04, team): "10 at ₱12 · 4 at ₱15".
        $atPrice = StockMovement::where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->where('movement_date', '>=', $since->toDateString())
            ->where('movement_date', '<', $today->copy()->addDay()->toDateString())
            ->selectRaw('product_id, unit_price, SUM(qty) as units')
            ->groupBy('product_id', 'unit_price')
            ->orderBy('unit_price')
            ->get()
            ->groupBy('product_id');

        $rows = [];
        foreach ($products as $p) {
            $o = $out[$p->id] ?? null;
            $pastUnits = (int) round($this->pastUnitsSince($p, $since, $periodTo));
            $units = (int) ($o->units ?? 0) + $pastUnits;
            if ($units <= 0) {
                continue;
            }
            $pricedUnits = (int) ($o->priced_units ?? 0);
            $recordedValue = round((float) ($o->priced_value ?? 0), 2);
            $missingUnits = $units - $pricedUnits;

            $fallback = $lastSellingPrice[$p->id] ?? null;
            $estimateFrom = $fallback !== null ? 'selling' : null;
            if ($fallback === null && isset($costs[$p->id])) {
                $fallback = $costs[$p->id];
                $estimateFrom = 'stockIn';
            }

            if ($missingUnits <= 0) {
                $value = $recordedValue;
                $estimateFrom = null;
            } elseif ($fallback !== null) {
                $value = round($recordedValue + $missingUnits * $fallback, 2);
            } else {
                // No price anywhere for this product: no value instead of $0.
                $value = $pricedUnits > 0 ? $recordedValue : null;
                $estimateFrom = null;
            }

            $rows[] = [
                'productId'     => $p->code,
                'product'       => $p->name,
                'deleted'       => false,
                'unitsSold'     => $units,
                'pastUnits'     => $pastUnits,
                'value'         => $value,
                // Part of the value saved on the sales themselves.
                'recordedValue' => $recordedValue,
                // Units valued at the latest price ('selling' | 'stockIn'), or
                // units with no price at all (estimateFrom null).
                'estimatedUnits' => $missingUnits > 0 ? $missingUnits : 0,
                'estimateFrom'  => $estimateFrom,
                'estimatePrice' => $estimateFrom ? $fallback : null,
                'soldAtPrices'  => collect($atPrice->get($p->id, []))
                    ->map(fn ($r) => ['price' => $r->unit_price !== null && (float) $r->unit_price > 0 ? round((float) $r->unit_price, 2) : null, 'units' => (int) $r->units])
                    ->values()
                    ->all(),
            ];
        }

        usort($rows, fn ($a, $b) => $b['unitsSold'] <=> $a['unitsSold'] ?: strcasecmp($a['product'], $b['product']));
        foreach ($rows as $i => &$row) {
            $row = ['rank' => $i + 1] + $row;
        }
        unset($row);

        return ['periodStart' => $since->toDateString(), 'periodEnd' => $today->toDateString(), 'rows' => $rows];
    }

    /**
     * Fast- vs slow-moving products and the weekly sales trend.
     * "Sales" are non-adjustment stock-out movements from Stock Movement Tracking.
     * Fast = most units sold in the last 90 days; slow = in-stock items with the
     * fewest units sold in the same window (including items with no sales).
     */
    private function fastSlowMoving($products, ?Carbon $periodFrom = null, ?Carbon $periodTo = null, ?array $ledger = null): array
    {
        // Export period (2026-12-03): the window is the chosen period and
        // "stock" is the stock on its last day.
        $windowDays = $periodFrom ? (int) $periodFrom->diffInDays($periodTo, true) + 1 : 90;
        $since = $periodFrom ? $periodFrom->toDateString() : $this->shopToday()->subDays($windowDays)->toDateString();
        $until = $periodTo ? $periodTo->copy() : $this->shopToday();

        $sold = StockMovement::where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->where('movement_date', '>=', $since)
            ->where('movement_date', '<', $until->copy()->addDay()->toDateString())   // up to today (see topMoving)
            ->selectRaw('product_id, SUM(qty) as units')
            ->groupBy('product_id')
            ->pluck('units', 'product_id');
        $sinceDate = \Illuminate\Support\Carbon::parse($since);

        // Units sold = Stock Out + Past Sales in the same 90 days (2026-11-17;
        // Past Sales were missing, so imported sales history looked like 0 sold).
        $items = $products->map(fn (Product $p) => [
            'productId' => $p->code,
            'product'   => $p->name,
            'category'  => $p->category ?? '—',
            'unitsSold' => (int) ($sold[$p->id] ?? 0) + (int) round($this->pastUnitsSince($p, $sinceDate, $periodTo)),
            'stock'     => $ledger !== null ? (int) $ledger[$p->id]['end'] : (int) $p->stock_on_hand,
        ]);

        // Rank every product that sold or still has stock, then split the
        // ranking: the top half (max 10) is fast-moving, the bottom half of the
        // in-stock items (max 10) is slow-moving. The lists never overlap, so a
        // small catalog still shows both sides. (Max 5 before 2026-12-04: tall
        // screens had empty space under the bars.)
        $ranked = $items->filter(fn ($i) => $i['unitsSold'] > 0 || $i['stock'] > 0)
            ->sortBy([['unitsSold', 'desc'], ['stock', 'asc']])
            ->values();
        $fastCount = min(10, (int) ceil($ranked->count() / 2));
        $fast = $ranked->take($fastCount)->filter(fn ($i) => $i['unitsSold'] > 0)->values();

        $fastIds = $fast->pluck('productId')->all();
        $slow = $ranked->filter(fn ($i) => $i['stock'] > 0 && ! in_array($i['productId'], $fastIds, true))
            ->sortBy([['unitsSold', 'asc'], ['stock', 'desc']])
            ->take(10)
            ->values();

        $rows = [];
        foreach ($fast as $i => $item) {
            $rows[] = ['rank' => $i + 1, 'movement' => 'Fast-Moving'] + $item;
        }
        foreach ($slow as $i => $item) {
            $rows[] = ['rank' => $i + 1, 'movement' => 'Slow-Moving'] + $item;
        }

        // Weekly sales trend: stock-out units for the last 8 weeks (Monday start).
        $weeks = 8;
        $firstWeek = $this->shopToday()->startOfWeek(\Illuminate\Support\Carbon::MONDAY)->subWeeks($weeks - 1);
        $trend = [];
        for ($w = 0; $w < $weeks; $w++) {
            $start = $firstWeek->copy()->addWeeks($w);
            $trend[$start->toDateString()] = ['period' => $start->format('M j'), 'units' => 0];
        }
        $outs = StockMovement::where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->where('movement_date', '>=', $firstWeek->toDateString())
            ->get(['qty', 'movement_date']);
        foreach ($outs as $m) {
            $key = \Illuminate\Support\Carbon::parse($m->movement_date)
                ->startOfWeek(\Illuminate\Support\Carbon::MONDAY)
                ->toDateString();
            if (isset($trend[$key])) {
                $trend[$key]['units'] += (int) $m->qty;
            }
        }

        return [
            'windowDays' => $windowDays,
            'fast'       => $fast->all(),
            'slow'       => $slow->all(),
            'rows'       => $rows,
            'trend'      => array_values($trend),
        ];
    }

    /**
     * This month's forecast for each product — the same number the
     * Forecasting page shows (3-period WMA, plus any active seasonal event).
     * Suggested Reorder uses the same rule as the Dashboard's Order Soon card:
     * enough to cover the lead time and next month while keeping safety stock.
     */
    private function demandForecast($products, ?Carbon $periodFrom = null, ?Carbon $periodTo = null): array
    {
        // Export period (2026-12-03): the forecast always looks ahead (this
        // month), so the export adds the units sold inside the chosen period.
        $soldInPeriod = null;
        if ($periodFrom !== null) {
            $soldInPeriod = StockMovement::where('movement_type', 'out')
                ->where('is_adjustment', false)
                ->where('movement_date', '>=', $periodFrom->toDateString())
                ->where('movement_date', '<', $periodTo->copy()->addDay()->toDateString())
                ->selectRaw('product_id, SUM(qty) as units')
                ->groupBy('product_id')
                ->pluck('units', 'product_id');
        }
        $rows = [];
        foreach ($products as $p) {
            try {
                $forecast = $this->forecasts->forecast($p, 'month');
            } catch (\Illuminate\Validation\ValidationException) {
                continue;   // no completed month of sales yet
            }

            $monthly = (float) $forecast['adjustedForecast'];
            $periodDays = max(1, (int) ($forecast['periodDays'] ?? 30));
            $daily = $monthly / $periodDays;
            $stock = (int) $p->stock_on_hand;
            $safety = $this->reorderPoints->safetyStock($p);
            $lead = $this->reorderPoints->leadTimeDays($p) ?? 0;
            $suggested = max(0, (int) ceil($safety + $daily * $lead + $monthly - $stock));

            $rows[] = [
                'productId'        => $p->code,
                'product'          => $p->name,
                'forecastPeriod'   => $forecast['forecastPeriod'],
                'currentStock'     => $stock,
                'baseForecast'     => round((float) $forecast['baseForecast'], 1),
                'adjustmentPct'    => (float) ($forecast['adjustmentPct'] ?? 0),
                'forecastedDemand' => round($monthly, 1),
                'suggestedReorder' => $suggested,
                'confidence'       => $forecast['confidence'],
                // Phase 9 follow-up (2026-12-04): the formula used for this product.
                'formula'          => $forecast['methodName'] ?? SalesForecastService::FORMULA,
                'fallback'         => ($forecast['fallback'] ?? null) !== null,
                // 2026-12-05: demand profile + who chose the formula (auto = from the profile, manual = by hand).
                'profile'          => $forecast['profile']['primary'] ?? null,
                'profileReason'    => $forecast['profile']['reason'] ?? null,
                'formulaSource'    => $forecast['methodSource'] ?? 'default',
            ];
            if ($soldInPeriod !== null) {
                $rows[array_key_last($rows)]['unitsSoldInPeriod'] = (int) ($soldInPeriod[$p->id] ?? 0)
                    + (int) round($this->pastUnitsSince($p, $periodFrom, $periodTo));
            }
        }

        return ['rows' => $rows];
    }

    /** Every AutoCalculator computation logged (from the activity trail). */
    private function autoCalculatorLog(?Carbon $periodFrom = null, ?Carbon $periodTo = null): array
    {
        // Export period (2026-12-03): every calculation made on the shop's
        // days from $periodFrom to $periodTo (not only the newest 50).
        $inPeriod = function ($query) use ($periodFrom, $periodTo) {
            if ($periodFrom === null) {
                return $query;
            }
            $zone = config('app.business_timezone', 'Asia/Manila');
            $appZone = config('app.timezone', 'UTC');
            $start = Carbon::parse($periodFrom->toDateString().' 00:00:00', $zone)->setTimezone($appZone);
            $end = Carbon::parse($periodTo->copy()->addDay()->toDateString().' 00:00:00', $zone)->setTimezone($appZone);

            return $query->where('created_at', '>=', $start)->where('created_at', '<', $end);
        };
        $limit = $periodFrom === null ? 50 : 5000;
        $logs = $inPeriod(ActivityLog::where('action', 'formula.compute'))
            ->latest()
            ->limit($limit)
            ->get();

        $rows = $logs->map(fn (ActivityLog $log) => [
            'formula' => $log->meta['formula'] ?? '—',
            'product' => $log->meta['product'] ?? '—',
            'productId' => $log->meta['productId'] ?? null,
            'result'  => isset($log->meta['result']) ? (float) $log->meta['result'] : null,
            'unit'    => $log->meta['unit'] ?? '',
            'demandSource' => $log->meta['demandSource'] ?? 'historical',
            'annualDemand' => $log->meta['inputs']['annualDemand'] ?? null,
            'forecast' => $log->meta['forecast'] ?? null,
            'recommendedOrderQuantity' => $log->meta['recommendedOrderQuantity'] ?? null,
            'by'      => $log->meta['by'] ?? ($log->user?->name ?? '—'),
            'date'    => $log->created_at?->format('n/j/Y g:i A'),
        ])->all();

        // The table shows the newest 50; the card shows how many there are in all (2026-11-17).
        return [
            'total' => $inPeriod(ActivityLog::where('action', 'formula.compute'))->count(),
            'limit' => $limit,
            'rows'  => $rows,
        ];
    }

    /** Use the latest stock-in date, falling back to product creation as an estimate. */
    private function inventoryAging($products): array
    {
        // Latest real Stock In per product (corrections are not deliveries).
        $lastIns = StockMovement::where('movement_type', 'in')
            ->where('is_adjustment', false)
            ->selectRaw('product_id, MAX(movement_date) as last_in')
            ->groupBy('product_id')
            ->pluck('last_in', 'product_id');

        $rows = [];
        foreach ($products as $p) {
            if ((int) $p->stock_on_hand <= 0) continue;

            $lastIn = $lastIns[$p->id] ?? null;
            $lastIn = $lastIn ? substr((string) $lastIn, 0, 10) : null;
            $ageDate = $lastIn ?? $p->created_at?->toDateString();
            $ageEstimated = $lastIn === null;

            $days = $ageDate
                ? abs((int) $this->shopToday()->diffInDays(\Illuminate\Support\Carbon::parse($ageDate)->startOfDay()))
                : null;

            $status = $days === null ? 'Unknown' : ($days > 120 ? 'Slow Mover' : ($days > 60 ? 'Aging' : 'Healthy'));

            $rows[] = [
                'productId'  => $p->code,
                'product'    => $p->name,
                'daysInStock'=> $days,
                'ageEstimated' => $ageEstimated,
                'stock'      => (int) $p->stock_on_hand,
                'status'     => $status,
            ];
        }

        usort($rows, fn ($a, $b) => ($b['daysInStock'] ?? 0) <=> ($a['daysInStock'] ?? 0));

        return ['rows' => $rows];
    }

    /** Products at or below their reorder point — the same list as the Reorder List page. */
    private function reorderPoint($products, array $tracked = []): array
    {
        $rows = [];
        foreach ($products as $p) {
            // No stock entries yet = not in the Reorder List either (2026-11-08).
            if (! isset($tracked[$p->id])) continue;
            $stock = (int) $p->stock_on_hand;
            // Uses the product's status points (Automatic or Manual) — the
            // same points Stock Control and Reorder Alerts use.
            $points = $this->reorderPoints->statusPoints($p);
            $status = $this->reorderPoints->statusFor($p, $stock);
            if ($status === 'healthy') continue;

            $urgency = ['out' => 'Out of Stock', 'critical' => 'Critical', 'low' => 'Low'][$status];

            $rows[] = [
                'productId'     => $p->code,
                'product'       => $p->name,
                'currentStock'  => $stock,
                // The stock level where the product turns Low.
                'reorderPoint'  => (int) $points['low'],
                'criticalPoint' => (int) $points['critical'],
                // No Safety Stock Policy yet = the default 10 / 5 points, not
                // points typed by hand (2026-11-17: it said "manual").
                'mode'          => $p->safetyStock ? $points['mode'] : 'default',
                'urgency'       => $urgency,
            ];
        }

        usort($rows, fn ($a, $b) => $a['currentStock'] <=> $b['currentStock']);

        return ['rows' => $rows];
    }
    /* ===== INVENTORY KPIs (2026-12-05, Phase 12 — last slide of the PDF) =====
       For the period (the screen: last 8 weeks; exports: any period):
       - Cost of goods sold = stock value at the start + cost of Stock In in
         the period − stock value at the end (the standard accounting formula;
         values use the price batches, First In, First Out).
       - Inventory turnover = cost of goods sold ÷ average stock value
         ((start + end) ÷ 2). "2.5×" = the average stock was sold 2.5 times.
       - Sell-through rate = units sold ÷ (units at the start + units
         received) × 100 — the share of the stock that was available in the
         period that got sold (never above 100%).
       - Cost per unit = cost of Stock In ÷ units received (priced entries).
       - Aging inventory over 90 days = value of the batches still on hand
         that arrived more than 90 days before the last day ÷ total value.
       - At-risk table: each product in stock, oldest batch age, units sold,
         sell-through, value; status Aging stock (oldest batch > 90 days),
         Slow moving (sell-through below 20%), else Healthy.
       Corrections are not sales or purchases. No new table. */
    public const AT_RISK_AGE_DAYS = 90;
    public const SLOW_SELL_THROUGH_PCT = 20.0;

    private function inventoryKpis($products, array $ledger, Carbon $from, Carbon $to): array
    {
        $endLots = $this->priceLots($products, array_map(fn ($l) => $l['end'], $ledger), $to);
        $startLots = $this->priceLots($products, array_map(fn ($l) => max(0, $l['start']), $ledger), $from->copy()->subDay());

        // Cost of every Stock In inside the period (corrections excluded).
        $purchases = StockMovement::query()
            ->where('movement_type', 'in')
            ->where('is_adjustment', false)
            ->where('movement_date', '>=', $from->toDateString())
            ->where('movement_date', '<', $to->copy()->addDay()->toDateString())
            ->where('unit_price', '>', 0)
            ->selectRaw('product_id, SUM(qty) as units, SUM(qty * unit_price) as cost')
            ->groupBy('product_id')
            ->get()
            ->keyBy('product_id');

        $startValue = 0.0;
        $endValue = 0.0;
        $purchaseCost = 0.0;
        $pricedReceived = 0;
        $unitsStart = 0;
        $unitsIn = 0;
        $unitsOut = 0;
        $buckets = ['0-30' => 0.0, '31-60' => 0.0, '61-90' => 0.0, '90+' => 0.0];
        $categories = [];
        $rows = [];

        foreach ($products as $p) {
            $l = $ledger[$p->id];
            $startValue += $startLots[$p->id]['value'];
            $endValue += $endLots[$p->id]['value'];
            $bought = $purchases->get($p->id);
            if ($bought) {
                $purchaseCost += (float) $bought->cost;
                $pricedReceived += (int) $bought->units;
            }
            $available = max(0, $l['start']) + $l['in'];
            $unitsStart += max(0, $l['start']);
            $unitsIn += $l['in'];
            $unitsOut += $l['out'];

            $category = $p->category ?: '—';
            $categories[$category] ??= ['category' => $category, 'sold' => 0, 'available' => 0];
            $categories[$category]['sold'] += $l['out'];
            $categories[$category]['available'] += $available;

            $stock = (int) $l['end'];
            if ($stock <= 0) {
                continue;
            }
            // Age of each batch still on hand, on the period's last day.
            $created = $p->created_at ? Carbon::parse($p->created_at->toDateString()) : $to->copy();
            $oldest = 0;
            foreach ($endLots[$p->id]['lots'] as $lot) {
                $since = $lot['since'] ? Carbon::parse($lot['since']) : $created;
                $age = max(0, (int) $since->diffInDays($to, false));
                $oldest = max($oldest, $age);
                $lotValue = $lot['price'] !== null ? $lot['qty'] * $lot['price'] : 0.0;
                $bucket = $age > 90 ? '90+' : ($age > 60 ? '61-90' : ($age > 30 ? '31-60' : '0-30'));
                $buckets[$bucket] += $lotValue;
            }
            $sellThrough = $available > 0 ? round($l['out'] / $available * 100, 1) : null;
            $status = $oldest > self::AT_RISK_AGE_DAYS
                ? 'Aging stock'
                : ($sellThrough !== null && $sellThrough < self::SLOW_SELL_THROUGH_PCT ? 'Slow moving' : 'Healthy');
            $rows[] = [
                'productId'   => $p->code,
                'product'     => $p->name,
                'category'    => $category,
                'stock'       => $stock,
                'ageDays'     => $oldest,
                'sold'        => $l['out'],
                'sellThrough' => $sellThrough,
                'value'       => $endLots[$p->id]['hasPrice'] ? $endLots[$p->id]['value'] : null,
                'status'      => $status,
            ];
        }

        $order = ['Aging stock' => 0, 'Slow moving' => 1, 'Healthy' => 2];
        usort($rows, fn ($a, $b) => [$order[$a['status']], -($a['value'] ?? 0)] <=> [$order[$b['status']], -($b['value'] ?? 0)]);

        $cogs = max(0.0, $startValue + $purchaseCost - $endValue);
        $average = ($startValue + $endValue) / 2;
        $totalAged = array_sum($buckets);

        $byCategory = array_values(array_map(fn ($c) => $c + [
            'sellThrough' => $c['available'] > 0 ? round($c['sold'] / $c['available'] * 100, 1) : null,
        ], $categories));
        usort($byCategory, fn ($a, $b) => ($b['sellThrough'] ?? -1) <=> ($a['sellThrough'] ?? -1));

        return [
            'kpis' => [
                'costOfGoodsSold'    => round($cogs, 2),
                'startValue'         => round($startValue, 2),
                'endValue'           => round($endValue, 2),
                'purchaseCost'       => round($purchaseCost, 2),
                'averageValue'       => round($average, 2),
                'turnover'           => $average > 0 ? round($cogs / $average, 2) : null,
                'unitsSold'          => $unitsOut,
                'unitsReceived'      => $unitsIn,
                'unitsAtStart'       => $unitsStart,
                'sellThrough'        => ($unitsStart + $unitsIn) > 0 ? round($unitsOut / ($unitsStart + $unitsIn) * 100, 1) : null,
                'costPerUnit'        => $pricedReceived > 0 ? round($purchaseCost / $pricedReceived, 2) : null,
                'agingOver90Pct'     => $totalAged > 0 ? round($buckets['90+'] / $totalAged * 100, 1) : null,
                'atRisk'             => count(array_filter($rows, fn ($r) => $r['status'] !== 'Healthy')),
            ],
            'agingBuckets' => array_map(fn ($v) => round($v, 2), $buckets),
            'byCategory'   => $byCategory,
            'rows'         => $rows,
        ];
    }

    /**
     * Inventory Aging on the last day of an export period (2026-12-03):
     * products with stock that day, aged from their latest Stock In on or
     * before it.
     */
    private function inventoryAgingAsOf($products, array $ledger, Carbon $to): array
    {
        $lastIns = StockMovement::where('movement_type', 'in')
            ->where('is_adjustment', false)
            ->where('movement_date', '<', $to->copy()->addDay()->toDateString())
            ->selectRaw('product_id, MAX(movement_date) as last_in')
            ->groupBy('product_id')
            ->pluck('last_in', 'product_id');

        $rows = [];
        foreach ($products as $p) {
            $stock = (int) $ledger[$p->id]['end'];
            if ($stock <= 0) continue;

            $lastIn = $lastIns[$p->id] ?? null;
            $lastIn = $lastIn ? substr((string) $lastIn, 0, 10) : null;
            $ageDate = $lastIn ?? $p->created_at?->toDateString();
            $days = $ageDate ? max(0, (int) Carbon::parse($ageDate)->startOfDay()->diffInDays($to, false)) : null;
            $status = $days === null ? 'Unknown' : ($days > 120 ? 'Slow Mover' : ($days > 60 ? 'Aging' : 'Healthy'));

            $rows[] = [
                'productId'    => $p->code,
                'product'      => $p->name,
                'daysInStock'  => $days,
                'ageEstimated' => $lastIn === null,
                'stock'        => $stock,
                'status'       => $status,
            ];
        }
        usort($rows, fn ($a, $b) => ($b['daysInStock'] ?? 0) <=> ($a['daysInStock'] ?? 0));

        return ['rows' => $rows];
    }

    /**
     * Reorder Point report on the last day of an export period (2026-12-03):
     * products that were at or below their reorder point that day (today's
     * safety stock settings).
     */
    private function reorderPointAsOf($products, array $ledger): array
    {
        $rows = [];
        foreach ($products as $p) {
            $l = $ledger[$p->id];
            if (! $l['tracked']) continue;
            $stock = (int) $l['end'];
            $points = $this->reorderPoints->statusPoints($p);
            $status = $this->reorderPoints->statusFor($p, $stock);
            if ($status === 'healthy') continue;

            $rows[] = [
                'productId'     => $p->code,
                'product'       => $p->name,
                'currentStock'  => $stock,
                'reorderPoint'  => (int) $points['low'],
                'criticalPoint' => (int) $points['critical'],
                'mode'          => $p->safetyStock ? $points['mode'] : 'default',
                'urgency'       => ['out' => 'Out of Stock', 'critical' => 'Critical', 'low' => 'Low'][$status],
            ];
        }
        usort($rows, fn ($a, $b) => $a['currentStock'] <=> $b['currentStock']);

        return ['rows' => $rows];
    }
}
