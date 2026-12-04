<?php

namespace App\Services;

use App\Models\Product;
use App\Models\StockMovement;
use Illuminate\Support\Carbon;

/**
 * Reorder point = safety stock + (annual demand ÷ 365) × lead time.
 *
 * Annual demand comes only from real sales in the last 12 months: Stock Out
 * units, plus the Past Sales (typed or imported from Excel) of months before
 * the product's Stock Control records begin (2026-11-07). The forecast uses
 * the same rule, so the same sale is never counted twice. (A typed "annual
 * demand" in the safety stock policy was removed because it went stale and
 * overrode real sales.) Lead time is the product's override from the
 * policy, else its supplier's lead time, else the default lead time
 * from Settings (2026-11-11).
 */
class ReorderPointService
{
    public const DEFAULT_SAFETY_STOCK = 3;
    public const DEFAULT_LOW_POINT = 10;
    public const DEFAULT_CRITICAL_POINT = 5;
    /** Days between purchases when none is typed and no ordering/holding cost is saved (one month, the forecast's period). */
    public const DEFAULT_ORDER_CYCLE_DAYS = 30;

    /**
     * Annual demand for many products, read in ONE query by preload()
     * (product id => units). Null = not preloaded: ask per product.
     *
     * @var array<int, int>|null
     */
    private ?array $demandByProduct = null;

    /** The forecast service filled by preload(), reused by trendingDown() (no extra reads). */
    private ?SalesForecastService $forecasts = null;

    /**
     * Speed-up for screens that list many products (Dashboard, Safety Stock,
     * Reports): read every product's annual demand in one query instead of
     * one query per product. Gives the same numbers as annualDemand().
     *
     * @param  iterable<Product>  $products
     */
    public function preload(iterable $products): static
    {
        $totals = StockMovement::query()
            ->where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->where('movement_date', '>=', $this->windowStart()->toDateString())
            ->selectRaw('product_id, SUM(qty) as total')
            ->groupBy('product_id')
            ->pluck('total', 'product_id');

        // Past Sales of every product, read in three queries in total.
        $forecasts = app(SalesForecastService::class)->preload($products);
        $this->forecasts = $forecasts;

        $this->demandByProduct = [];
        foreach ($products as $product) {
            $this->demandByProduct[$product->id] = (int) ($totals[$product->id] ?? 0)
                + $this->pastSalesInWindow($product, $forecasts);
        }

        return $this;
    }

    public function annualDemand(Product $product): int
    {
        if ($this->demandByProduct !== null && array_key_exists($product->id, $this->demandByProduct)) {
            return $this->demandByProduct[$product->id];
        }

        $stockOut = (int) StockMovement::query()
            ->where('product_id', $product->id)
            ->where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->where('movement_date', '>=', $this->windowStart()->toDateString())
            ->sum('qty');

        return $stockOut + $this->pastSalesInWindow($product, app(SalesForecastService::class));
    }

    /** First day counted in "the last 12 months", on the shop's clock. */
    private function windowStart(): Carbon
    {
        return SalesForecastService::shopNow()->subYear()->startOfDay();
    }

    /**
     * Past Sales units of the last 12 months. Only months before the
     * product's Stock Control records begin are given by pastMonthlyTotals(),
     * so they never overlap Stock Out units.
     *
     * 2026-11-08: the oldest month counts only for its days inside the last
     * 12 months, so the total is exactly 12 months (Stock Out also counts
     * from the same day). Example on Nov 7, 2026: the window starts
     * Nov 7, 2025, so 30 units sold in November 2025 count as 30 × 24 ÷ 30 = 24.
     */
    private function pastSalesInWindow(Product $product, SalesForecastService $forecasts): int
    {
        // Plain dates (no time zone mix-up between the shop clock and the server clock).
        $windowStart = Carbon::parse($this->windowStart()->toDateString());
        $units = 0.0;
        foreach ($forecasts->pastMonthlyTotals($product) as $month => $row) {
            $monthStart = Carbon::parse($month)->startOfMonth();
            $monthEnd = $monthStart->copy()->endOfMonth()->startOfDay();
            if ($monthEnd->lt($windowStart)) {
                continue;   // the whole month is older than 12 months
            }
            $share = 1.0;
            if ($monthStart->lt($windowStart)) {
                $daysInside = (int) round($windowStart->diffInDays($monthEnd, true)) + 1;
                $share = $daysInside / $monthStart->daysInMonth;
            }
            $units += (float) $row['unitsSold'] * $share;
        }

        return (int) round($units);
    }

    /** Default lead time from Settings, read once per service (2026-11-11). */
    private ?int $defaultLeadTime = null;
    private bool $defaultLeadTimeLoaded = false;

    /**
     * Lead time: the product's policy override, else its supplier's lead
     * time, else the default lead time from Settings (2026-11-11), else none.
     */
    public function leadTimeDays(Product $product): ?int
    {
        $leadTime = $product->safetyStock?->lead_time_days ?? $product->supplier?->lead_time_days;
        if ($leadTime === null) {
            if (! $this->defaultLeadTimeLoaded) {
                $this->defaultLeadTime = \App\Models\AppSetting::defaultLeadTimeDays();
                $this->defaultLeadTimeLoaded = true;
            }
            $leadTime = $this->defaultLeadTime;
        }

        return $leadTime === null ? null : (int) $leadTime;
    }

    public function safetyStock(Product $product): int
    {
        return (int) ($product->safetyStock?->safety_stock ?? self::DEFAULT_SAFETY_STOCK);
    }

    /**
     * The stock levels where a product turns Low and Critical.
     *   auto   (default): Low at the reorder point, Critical at safety stock
     *   manual: the owner's own Low and Critical points from the policy
     *
     * @return array{mode: string, low: int, critical: int}
     */
    public function statusPoints(Product $product): array
    {
        $policy = $product->safetyStock;
        if ($policy === null) {
            return [
                'mode' => 'manual',
                'low' => self::DEFAULT_LOW_POINT,
                'critical' => self::DEFAULT_CRITICAL_POINT,
            ];
        }
        if (($policy?->status_mode ?? 'auto') === 'manual' && $policy->low_point !== null && $policy->critical_point !== null) {
            return ['mode' => 'manual', 'low' => (int) $policy->low_point, 'critical' => (int) $policy->critical_point];
        }

        return ['mode' => 'auto', 'low' => $this->forProduct($product), 'critical' => $this->safetyStock($product)];
    }

    /**
     * Stock status (no hidden thresholds):
     *   out      = 0 or less
     *   critical = at or below the Critical point
     *   low      = at or below the Low point
     *   healthy  = above the Low point
     */
    public function statusFor(Product $product, ?int $stock = null): string
    {
        $stock ??= (int) $product->stock_on_hand;
        if ($stock <= 0) {
            return 'out';
        }
        $points = $this->statusPoints($product);
        if ($stock <= $points['critical']) {
            return 'critical';
        }

        return $stock <= $points['low'] ? 'low' : 'healthy';
    }

    public function forProduct(Product $product): int
    {
        $safetyStock = $this->safetyStock($product);
        $leadTimeDays = $this->leadTimeDays($product);
        $annualDemand = $this->annualDemand($product);

        if ($leadTimeDays === null || $annualDemand <= 0) {
            return $safetyStock;
        }

        return (int) ceil($safetyStock + ($annualDemand / 365) * $leadTimeDays);
    }

    /* ===== OVERSTOCK (2026-12-04, panel revision 3.1 — Sir Lester) =====
       The forecast only looks at past sales, so it cannot say "too much
       stock". Overstock is found by comparing the stock with a MAXIMUM
       level (professor's PDF, Inventory Management, page 5):
         Maximum inventory = Safety stock + Lead time + Order cycle
       each counted as stock for that many days. In units, with the average
       daily sales d (annual demand ÷ 365, the same d as the reorder point):
         Reorder point = safety stock + d × lead time
         Maximum       = safety stock + d × (lead time + days between purchases)
       PDF Example 2: d = 1, lead time 7, safety stock 2, cycle 1 → reorder
       point 9, maximum 10. statusFor() is NOT changed: Low / Critical / Out
       stay exactly the same; Overstock only replaces "Healthy". */

    /** Average units sold per day: annual demand (last 12 months) ÷ 365. */
    public function dailyDemand(Product $product): float
    {
        return $this->annualDemand($product) / 365;
    }

    /**
     * Days between purchases (the PDF's "order cycle"):
     *   typed — the Super Admin's own number (Safety Stock Policy)
     *   economic_order_quantity — the PDF's Optimal Order Cycle =
     *       Economic Order Quantity ÷ average daily sales, when the product's
     *       ordering and holding costs are saved (same as the calculator's
     *       "about every N days": 365 ÷ purchases per year)
     *   default — 30 days
     *
     * @return array{days: int, source: string}
     */
    public function orderCycle(Product $product): array
    {
        $typed = $product->safetyStock?->order_cycle_days;
        if ($typed !== null && (int) $typed > 0) {
            return ['days' => (int) $typed, 'source' => 'typed'];
        }

        return $this->defaultOrderCycle($product);
    }

    /**
     * Days between purchases used when none is typed.
     *
     * @return array{days: int, source: string}
     */
    public function defaultOrderCycle(Product $product): array
    {
        $annual = $this->annualDemand($product);
        $orderingCost = (float) ($product->safetyStock?->ordering_cost ?? 0);
        $holdingCost = (float) ($product->safetyStock?->holding_cost ?? 0);
        if ($annual > 0 && $orderingCost > 0 && $holdingCost > 0) {
            $economicOrderQuantity = sqrt((2 * $annual * $orderingCost) / $holdingCost);
            $days = (int) round(365 / ($annual / $economicOrderQuantity));

            return ['days' => max(1, min(365, $days)), 'source' => 'economic_order_quantity'];
        }

        return ['days' => self::DEFAULT_ORDER_CYCLE_DAYS, 'source' => 'default'];
    }

    /**
     * Maximum stock level:
     *   manual  — the Super Admin's typed maximum (safety_stock.max_point)
     *   formula — ceil(safety stock + d × (lead time + days between purchases))
     * level = null when the product sold nothing in the last 12 months
     * (no daily sales to count days of stock with), so it is never marked
     * Overstock by the formula; the Inventory Aging report covers old stock.
     *
     * @return array{mode: string, level: int|null}
     */
    public function maximumLevel(Product $product): array
    {
        $typed = $product->safetyStock?->max_point;
        if ($typed !== null) {
            return ['mode' => 'manual', 'level' => (int) $typed];
        }
        $daily = $this->dailyDemand($product);
        if ($daily <= 0) {
            return ['mode' => 'formula', 'level' => null];
        }
        $leadTime = $this->leadTimeDays($product) ?? 0;
        $cycle = $this->orderCycle($product)['days'];

        return ['mode' => 'formula', 'level' => (int) ceil($this->safetyStock($product) + $daily * ($leadTime + $cycle))];
    }

    /**
     * Overstock = stock above the maximum level (and above the Low point, so
     * a product is never Low and Overstock at the same time).
     */
    public function isOverstock(Product $product, ?int $stock = null): bool
    {
        $stock ??= (int) $product->stock_on_hand;
        $maximum = $this->maximumLevel($product)['level'];

        return $maximum !== null
            && $stock > $maximum
            && $stock > $this->statusPoints($product)['low'];
    }

    /**
     * Everything the screens show about Overstock for one product, worked
     * out here only (the screens just display it).
     *
     * @return array<string, mixed>
     */
    public function stockLevels(Product $product, ?int $stock = null): array
    {
        $stock ??= (int) $product->stock_on_hand;
        $maximum = $this->maximumLevel($product);
        $cycle = $this->orderCycle($product);
        $daily = $this->dailyDemand($product);
        $overstock = $this->isOverstock($product, $stock);

        return [
            'maximumLevel'     => $maximum['level'],
            'maximumMode'      => $maximum['mode'],
            'orderCycleDays'   => $cycle['days'],
            'orderCycleSource' => $cycle['source'],
            'dailyDemand'      => round($daily, 2),
            // Days of stock = stock on hand ÷ average daily sales.
            'daysOfStock'      => $daily > 0 ? round(max(0, $stock) / $daily, 1) : null,
            'overstock'        => $overstock,
            'overBy'           => $overstock ? $stock - (int) $maximum['level'] : 0,
            // PDF: quantity to buy = Maximum − Balance (balance = stock on hand for now).
            'buyUpTo'          => $maximum['level'] !== null ? max(0, (int) $maximum['level'] - max(0, $stock)) : null,
        ];
    }

    /**
     * "Sales are trending down" (PDF demand profile "Trending Down"): each of
     * the last 3 completed months sold less than the month before. The
     * Weighted Moving Average still leans on the older, higher months, so the
     * forecast may be too high (Sir Lester's January-high, February-drop case).
     *
     * @return array{months: array<int, string>, units: array<int, float>}|null
     */
    public function trendingDown(Product $product): ?array
    {
        $forecasts = $this->forecasts ?? app(SalesForecastService::class);
        $series = $forecasts->salesSeries($product, 'month');
        if (count($series) < 3) {
            return null;
        }
        $last = array_slice($series, -3);
        $units = array_map(fn (array $row) => (float) $row['unitsSold'], $last);
        if (! ($units[0] > $units[1] && $units[1] > $units[2])) {
            return null;
        }

        return ['months' => array_column($last, 'periodDate'), 'units' => $units];
    }
}
