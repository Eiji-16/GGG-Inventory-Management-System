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

    /**
     * Safety stock used by every formula (2026-12-04, Phase 8):
     *   typed      (default) — the number typed in the Safety Stock Policy
     *   calculated — the professor's PDF formula (calculatedSafetyStock)
     *   days       — days of stock × average daily sales
     * Calculated / Days fall back to the typed number when there isn't
     * enough data yet (calculatedSafetyStock / dailyDemand say why).
     */
    public function safetyStock(Product $product): int
    {
        $typed = $this->typedSafetyStock($product);
        $mode = $product->safetyStock?->safety_mode ?? 'typed';
        if ($mode === 'calculated') {
            return $this->calculatedSafetyStock($product)['units'] ?? $typed;
        }
        if ($mode === 'days') {
            $days = (float) ($product->safetyStock?->safety_days ?? 0);
            $daily = $this->dailyDemand($product);

            return $days > 0 && $daily > 0 ? (int) ceil($days * $daily) : $typed;
        }

        return $typed;
    }

    /** The safety stock typed in the policy (or the default 3). */
    public function typedSafetyStock(Product $product): int
    {
        return (int) ($product->safetyStock?->safety_stock ?? self::DEFAULT_SAFETY_STOCK);
    }

    /* ===== CALCULATED SAFETY STOCK (2026-12-04, Phase 8 — professor's PDF) =====
       Safety stock = Z × √( average lead time × (spread of daily sales)²
                           + (average daily sales)² × (spread of lead time)² )
       Z comes from the service level in Settings (90% → 1.28, 95% → 1.65,
       97.5% → 1.96, 99% → 2.33). Daily sales = each completed month's units ÷
       its days (last 12 months, at least 3); spread = standard deviation.
       Lead time: real deliveries (requested → fully arrived, Phase 7) when
       there are 2 or more, else the product's lead time with no spread. */
    public const SERVICE_LEVELS = ['90' => 1.28, '95' => 1.65, '97.5' => 1.96, '99' => 2.33];
    public const DEFAULT_SERVICE_LEVEL = '95';

    /** The service level from Settings (one for all products). */
    public static function serviceLevel(): string
    {
        $value = (string) \App\Models\AppSetting::get('safety_service_level', self::DEFAULT_SERVICE_LEVEL);

        return array_key_exists($value, self::SERVICE_LEVELS) ? $value : self::DEFAULT_SERVICE_LEVEL;
    }

    /** The service level, read once per service (forgetServiceLevel() after saving a new one). */
    private ?string $serviceLevelMemo = null;

    public function currentServiceLevel(): string
    {
        return $this->serviceLevelMemo ??= self::serviceLevel();
    }

    public function forgetServiceLevel(): void
    {
        $this->serviceLevelMemo = null;
        $this->calculatedCache = [];
    }

    /** Real lead times per product code, from the activity log (read once). */
    private ?array $leadTimeHistory = null;

    /** @return array<int, int> real lead times (days) of this product's past deliveries */
    public function realLeadTimes(Product $product): array
    {
        if ($this->leadTimeHistory === null) {
            $this->leadTimeHistory = [];
            \App\Models\ActivityLog::query()->where('action', 'restock.arrived')->get(['meta'])
                ->each(function ($log): void {
                    $meta = $log->meta ?? [];
                    if (isset($meta['productId'], $meta['leadTimeDays']) && $meta['leadTimeDays'] !== null) {
                        $this->leadTimeHistory[(string) $meta['productId']][] = (int) $meta['leadTimeDays'];
                    }
                });
        }

        return $this->leadTimeHistory[(string) $product->code] ?? [];
    }

    /**
     * @return array{units: int|null, serviceLevel: string, z: float, months: int,
     *   averageDaily: float|null, dailySpread: float|null, averageLeadTime: float|null,
     *   leadTimeSpread: float|null, deliveries: int, reason: string|null}
     */
    /** Worked-out results per product (statusFor() etc. ask several times per request). */
    private array $calculatedCache = [];

    public function calculatedSafetyStock(Product $product): array
    {
        $key = $product->id.'|'.$this->currentServiceLevel().'|'.($this->leadTimeDays($product) ?? '-');

        return $this->calculatedCache[$key] ??= $this->workOutCalculatedSafetyStock($product);
    }

    private function workOutCalculatedSafetyStock(Product $product): array
    {
        $level = $this->currentServiceLevel();
        $z = self::SERVICE_LEVELS[$level];
        $result = ['units' => null, 'serviceLevel' => $level, 'z' => $z, 'months' => 0, 'averageDaily' => null,
            'dailySpread' => null, 'averageLeadTime' => null, 'leadTimeSpread' => null, 'deliveries' => 0, 'reason' => null];

        $forecasts = $this->forecasts ?? app(SalesForecastService::class);
        $series = array_slice($forecasts->salesSeries($product, 'month'), -12);
        $daily = array_map(fn (array $row) => (float) $row['unitsSold'] / Carbon::parse($row['periodDate'])->daysInMonth, $series);
        $result['months'] = count($daily);
        if (count($daily) < 3) {
            $result['reason'] = 'Needs at least 3 completed months of sales.';

            return $result;
        }

        $real = $this->realLeadTimes($product);
        $result['deliveries'] = count($real);
        if (count($real) >= 2) {
            [$leadAverage, $leadSpread] = self::meanAndSpread($real);
        } else {
            $leadAverage = $this->leadTimeDays($product);
            $leadSpread = 0.0;
            if ($leadAverage === null) {
                $result['reason'] = 'Needs a lead time (policy, supplier or Settings default).';

                return $result;
            }
        }
        [$dailyAverage, $dailySpread] = self::meanAndSpread($daily);

        $units = $z * sqrt(($leadAverage * $dailySpread ** 2) + ($dailyAverage ** 2 * $leadSpread ** 2));
        $result['units'] = (int) ceil(round($units, 6));
        $result['averageDaily'] = round($dailyAverage, 2);
        $result['dailySpread'] = round($dailySpread, 2);
        $result['averageLeadTime'] = round((float) $leadAverage, 1);
        $result['leadTimeSpread'] = round($leadSpread, 1);

        return $result;
    }

    /** Average and standard deviation (sample, n − 1) of a list of numbers. */
    public static function meanAndSpread(array $values): array
    {
        $count = count($values);
        if ($count === 0) {
            return [0.0, 0.0];
        }
        $mean = array_sum($values) / $count;
        if ($count < 2) {
            return [$mean, 0.0];
        }
        $squares = array_sum(array_map(fn ($value) => ($value - $mean) ** 2, $values));

        return [$mean, sqrt($squares / ($count - 1))];
    }

    /* ===== PACK SIZE ROUNDING (2026-12-04, Phase 8 — PDF "Case / MOQ") =====
       A suggested quantity is raised to the supplier minimum, then rounded UP
       to whole packs. Empty pack size / minimum = no change. */
    public static function roundToPack(int $qty, ?int $packSize, ?int $minimum): int
    {
        if ($minimum !== null && $minimum > 0) {
            $qty = max($qty, $minimum);
        }
        if ($packSize !== null && $packSize > 1) {
            $qty = (int) (ceil($qty / $packSize) * $packSize);
        }

        return $qty;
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

    /** Fix A cache: product id => daily sales used by the maximum (one forecast per product per request). */
    private array $maximumDemand = [];

    /**
     * Daily sales used by the MAXIMUM level and days of stock (2026-12-08,
     * Sir Lester's January-high / February-new-model case; client's PDF
     * "What Demand Data to Use: Profile of the product").
     *   forecast — next month's forecast (the product's formula from its
     *              demand profile + seasonal events) ÷ days in that month,
     *              so the maximum drops as soon as the forecast drops
     *   average  — the 12-month average (switch off, no forecast possible,
     *              or a forecast of 0 — guard: 0 would flag every unit)
     * No sales in 12 months → 0 (no maximum, same as before).
     * Switch: config forecast.maximum_from_forecast (env FORECAST_MAXIMUM).
     *
     * @return array{daily: float, monthly: float|null, source: string}
     */
    public function maximumDemand(Product $product): array
    {
        if (isset($this->maximumDemand[$product->id])) {
            return $this->maximumDemand[$product->id];
        }
        $average = $this->dailyDemand($product);
        $result = ['daily' => $average, 'monthly' => null, 'source' => 'average'];
        if ($average > 0 && config('forecast.maximum_from_forecast', true)) {
            try {
                $forecast = ($this->forecasts ?? app(SalesForecastService::class))->forecast($product, 'month');
                $monthly = (float) ($forecast['adjustedForecast'] ?? 0);
                if ($monthly > 0) {
                    $days = Carbon::parse($forecast['forecastPeriod'])->daysInMonth;
                    $result = ['daily' => $monthly / $days, 'monthly' => $monthly, 'source' => 'forecast'];
                }
            } catch (\Illuminate\Validation\ValidationException) {
                // No completed month of sales yet: keep the 12-month average.
            }
        }

        return $this->maximumDemand[$product->id] = $result;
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
        $daily = $this->maximumDemand($product)['daily'];
        if ($daily <= 0) {
            return ['mode' => 'formula', 'level' => null];
        }
        $leadTime = $this->leadTimeDays($product) ?? 0;
        $cycle = $this->orderCycle($product)['days'];
        $level = (int) ceil($this->safetyStock($product) + $daily * ($leadTime + $cycle));

        // Guard (2026-12-08): never below the reorder point, so a falling
        // forecast can't put the maximum under the Low level.
        return ['mode' => 'formula', 'level' => max($level, $this->forProduct($product))];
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
        $demand = $this->maximumDemand($product);
        $daily = $demand['daily'];
        $overstock = $this->isOverstock($product, $stock);

        return [
            'maximumLevel'     => $maximum['level'],
            'maximumMode'      => $maximum['mode'],
            'orderCycleDays'   => $cycle['days'],
            'orderCycleSource' => $cycle['source'],
            'dailyDemand'      => round($daily, 2),
            // 2026-12-08: the forecast behind the maximum (null = 12-month average used).
            'forecastMonthly'  => $demand['monthly'] !== null ? round($demand['monthly'], 1) : null,
            'demandSource'     => $demand['source'],
            // Days of stock = stock on hand ÷ daily sales (the same daily sales as the maximum).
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
