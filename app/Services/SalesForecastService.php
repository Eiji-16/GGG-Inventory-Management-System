<?php

namespace App\Services;

use App\Models\PastSale;
use App\Models\Product;
use App\Models\SeasonalEvent;
use App\Models\StockMovement;
use Illuminate\Support\Carbon;
use Illuminate\Validation\ValidationException;

/**
 * SalesForecastService — Weighted Moving Average (WMA) demand forecasting.
 *
 * Historical "sales" are the Stock Out transactions recorded in Stock Movement
 * Tracking (adjustments excluded), totalled per completed week / month / year.
 * The newest three completed periods are weighted 1, 2 and 3, and active
 * seasonal events whose date range overlaps the forecast period adjust the
 * result in proportion to the days they cover (see seasonalAdjustment()).
 */
class SalesForecastService
{
    public const FORMULA = 'Weighted Moving Average';

    /** Oldest history shown/used, per period type. */
    private const MAX_PERIODS = ['week' => 104, 'month' => 60, 'year' => 20];

    /**
     * Sales data for many products, read once by preload() so screens that
     * forecast every product don't ask the database again for each one.
     * Null = not preloaded: each method reads what it needs, as before.
     *
     * @var array{ids: array<int, true>, sales: array<int, array>, past: array<int, array>, first: array<int, string>}|null
     */
    private ?array $preloaded = null;

    /** Seasonal events per forecast period (only while preloaded). */
    private array $eventsByPeriod = [];

    /** Yearly event adjustment per set of events (annual demand, 2026-12-04). */
    private array $yearlyAdjustments = [];

    /**
     * "Now" on the shop's clock (Philippines), 2026-11-07. The server clock
     * is UTC, so for the first 8 hours of a new month (or week) it still
     * showed the old one. This keeps the shop's date and time but in the
     * app's own timezone, so it compares cleanly with saved dates.
     */
    public static function shopNow(): Carbon
    {
        return Carbon::parse(now(config('app.business_timezone', 'Asia/Manila'))->format('Y-m-d H:i:s'));
    }

    /**
     * Speed-up: read the Stock Out sales, past monthly sales and first
     * recorded date of these products in three queries in total. The
     * forecasts come out exactly the same as without it.
     *
     * @param  iterable<Product>  $products
     */
    public function preload(iterable $products): static
    {
        $ids = [];
        foreach ($products as $product) {
            $ids[$product->id] = true;
        }
        $keys = array_keys($ids);
        $data = ['ids' => $ids, 'sales' => [], 'past' => [], 'first' => []];

        foreach (array_chunk($keys, 1000) as $chunk) {
            /* ===== FAST READ (2026-11-19) =====
               Plain rows instead of full models, and the date taken straight
               from the "YYYY-MM-DD" text: the same numbers, but much faster
               with thousands of products and years of past sales. The model
               scopes (soft deletes) are kept because toBase() runs after them. */
            StockMovement::query()
                ->whereIn('product_id', $chunk)
                ->where('movement_type', 'out')
                ->where('is_adjustment', false)
                ->toBase()
                ->get(['product_id', 'qty', 'movement_date'])
                ->each(function ($row) use (&$data): void {
                    $data['sales'][(int) $row->product_id][] = [self::plainDate($row->movement_date), (int) $row->qty];
                });
            PastSale::query()
                ->whereIn('product_id', $chunk)
                ->toBase()
                ->get(['product_id', 'period_type', 'period_date', 'units_sold'])
                ->each(function ($row) use (&$data): void {
                    $data['past'][(int) $row->product_id][] = [self::plainDate($row->period_date), (float) $row->units_sold, $row->period_type ?: 'month'];
                });
            StockMovement::query()
                ->whereIn('product_id', $chunk)
                ->selectRaw('product_id, MIN(movement_date) as first_date')
                ->groupBy('product_id')
                ->pluck('first_date', 'product_id')
                ->each(function ($date, $productId) use (&$data): void {
                    $data['first'][$productId] = $date;
                });
        }

        $this->preloaded = $data;
        $this->eventsByPeriod = [];
        $this->yearlyAdjustments = [];

        return $this;
    }

    /** "YYYY-MM-DD" from a date column (text or date object), without a full Carbon parse each time. */
    private static function plainDate($value): string
    {
        if (is_string($value) && preg_match('/^\d{4}-\d{2}-\d{2}/', $value)) {
            return substr($value, 0, 10);
        }

        return Carbon::parse($value)->toDateString();
    }

    private function isPreloaded(Product $product): bool
    {
        return $this->preloaded !== null && isset($this->preloaded['ids'][$product->id]);
    }

    public function periodStart(Carbon $date, string $periodType): Carbon
    {
        return match ($periodType) {
            'week' => $date->copy()->startOfWeek(Carbon::MONDAY)->startOfDay(),
            'year' => $date->copy()->startOfYear(),
            default => $date->copy()->startOfMonth(),
        };
    }

    public function periodEnd(Carbon $start, string $periodType): Carbon
    {
        return match ($periodType) {
            'week' => $start->copy()->addDays(6),
            'year' => $start->copy()->endOfYear()->startOfDay(),
            default => $start->copy()->endOfMonth()->startOfDay(),
        };
    }

    private function nextPeriod(Carbon $start, string $periodType): Carbon
    {
        return match ($periodType) {
            'week' => $start->copy()->addWeek(),
            'year' => $start->copy()->addYear(),
            default => $start->copy()->addMonthNoOverflow(),
        };
    }

    private function subPeriods(Carbon $start, string $periodType, int $count): Carbon
    {
        return match ($periodType) {
            'week' => $start->copy()->subWeeks($count),
            'year' => $start->copy()->subYears($count),
            default => $start->copy()->subMonthsNoOverflow($count),
        };
    }

    /**
     * First day of the month in which this product's Stock Control records
     * begin (its earliest stock movement of any kind), or null if none yet.
     */
    public function recordingStart(Product $product): ?Carbon
    {
        $first = $this->isPreloaded($product)
            ? ($this->preloaded['first'][$product->id] ?? null)
            : StockMovement::query()->where('product_id', $product->id)->min('movement_date');

        return $first ? Carbon::parse($first)->startOfMonth() : null;
    }

    /** The exact date of the product's first stock movement, or null if none yet. */
    public function firstMovementDate(Product $product): ?Carbon
    {
        $first = $this->isPreloaded($product)
            ? ($this->preloaded['first'][$product->id] ?? null)
            : StockMovement::query()->where('product_id', $product->id)->min('movement_date');

        return $first ? Carbon::parse($first)->startOfDay() : null;
    }

    /**
     * Weekly past sales are used only for weeks BEFORE this Monday: the week
     * in which the product's Stock Control records begin, and never the
     * current, unfinished week. Same idea as pastSalesCutoff() for months.
     */
    public function weeklyPastSalesCutoff(Product $product): Carbon
    {
        $currentWeek = self::shopNow()->startOfWeek(Carbon::MONDAY)->startOfDay();
        $first = $this->firstMovementDate($product);
        $firstWeek = $first?->copy()->startOfWeek(Carbon::MONDAY);

        return $firstWeek && $firstWeek->lt($currentWeek) ? $firstWeek : $currentWeek;
    }

    /**
     * Past monthly sales (entered or imported from Excel) are used only for
     * months BEFORE this date: before the product's Stock Control records
     * begin, and never for the current, unfinished month. From this month on,
     * Stock Out transactions are the only source, so nothing is counted twice.
     */
    public function pastSalesCutoff(Product $product): Carbon
    {
        $currentMonth = self::shopNow()->startOfMonth();
        $recordingStart = $this->recordingStart($product);

        return $recordingStart && $recordingStart->lt($currentMonth) ? $recordingStart : $currentMonth;
    }

    /**
     * All past-sales rows of one product as [date, units, 'month'|'week'].
     *
     * @return array<int, array{0: string, 1: int, 2: string}>
     */
    private function pastRowsFor(Product $product): array
    {
        return PastSale::query()
            ->where('product_id', $product->id)
            ->get(['period_type', 'period_date', 'units_sold'])
            ->map(fn (PastSale $row) => [Carbon::parse($row->period_date)->toDateString(), (float) $row->units_sold, $row->period_type ?: 'month'])
            ->all();
    }

    /**
     * Past sales per calendar month, as used by the month and year forecasts.
     *
     * 1. A month typed in (or imported) as a MONTHLY entry is used as it is.
     * 2. Otherwise, if EVERY week touching that month has a WEEKLY entry, the
     *    month total is worked out from those weeks (see monthsFromWeeks()).
     * 3. Months with only some weeks entered are left out, so half-entered
     *    data never looks like a slow month.
     * Only months before pastSalesCutoff() count, and only weeks before
     * weeklyPastSalesCutoff(), so nothing overlaps Stock Control sales.
     *
     * @param  array<int, array{0: string, 1: int, 2: string}>|null  $rows  [date, units, type]; null = read them
     * @return array<string, array{unitsSold: int|float, fromWeeks: bool}>  keyed by 'YYYY-MM-01', oldest first
     */
    public function pastMonthlyTotals(Product $product, ?array $rows = null): array
    {
        $rows ??= $this->isPreloaded($product) ? ($this->preloaded['past'][$product->id] ?? []) : $this->pastRowsFor($product);
        $monthCutoff = $this->pastSalesCutoff($product)->toDateString();
        $weekCutoff = $this->weeklyPastSalesCutoff($product)->toDateString();

        $months = [];
        $weeks = [];
        foreach ($rows as [$date, $units, $type]) {
            if ($type === 'week') {
                if ($date < $weekCutoff) {
                    $weeks[$date] = $units;
                }
            } elseif ($date < $monthCutoff) {
                $months[Carbon::parse($date)->startOfMonth()->toDateString()] = ['unitsSold' => $units, 'fromWeeks' => false];
            }
        }

        foreach ($this->monthsFromWeeks($weeks) as $month => $info) {
            if ($info['complete'] && $month < $monthCutoff && ! isset($months[$month])) {
                $months[$month] = ['unitsSold' => $info['unitsSold'], 'fromWeeks' => true];
            }
        }

        ksort($months);

        return $months;
    }

    /**
     * Pure (no database) — turn weekly entries into calendar-month totals.
     *
     * A week that lies inside one month counts fully for that month. A week
     * that crosses two months (e.g. Mon Sep 28 – Sun Oct 4) is split by its
     * days, assuming its sales were spread evenly over the 7 days (proration):
     * the first month gets round(units × days / 7) and the second month gets
     * the rest, so the two parts always add back to the exact weekly total.
     *
     * Example: 22 units for Sep 28 – Oct 4 → September 3/7 × 22 = 9.4 → 9,
     * October 22 − 9 = 13.
     *
     * A month is "complete" when every Monday-to-Sunday week that touches it
     * has an entry.
     *
     * @param  array<string, int|float>  $weeks  Monday date ('YYYY-MM-DD') => units sold that week
     * @return array<string, array{unitsSold: int|float, weeksEntered: int, weeksNeeded: int, complete: bool}>  keyed by 'YYYY-MM-01'
     */
    public function monthsFromWeeks(array $weeks): array
    {
        $months = [];
        foreach ($weeks as $monday => $units) {
            $start = Carbon::parse($monday)->startOfWeek(Carbon::MONDAY)->startOfDay();
            $end = $start->copy()->addDays(6);
            $firstMonth = $start->copy()->startOfMonth()->toDateString();
            $lastMonth = $end->copy()->startOfMonth()->toDateString();

            if ($firstMonth === $lastMonth) {
                $parts = [$firstMonth => $units];
            } else {
                $daysInFirst = (int) round($start->diffInDays($end->copy()->startOfMonth())); // days before the 1st of the next month
                $first = floor((float) $units) === (float) $units
                    ? (int) round($units * $daysInFirst / 7, 0, PHP_ROUND_HALF_UP)
                    : round($units * $daysInFirst / 7, 11, PHP_ROUND_HALF_UP);
                $parts = [$firstMonth => $first, $lastMonth => $units - $first];
            }

            foreach ($parts as $month => $share) {
                $months[$month] ??= ['unitsSold' => 0, 'weeksEntered' => 0];
                $months[$month]['unitsSold'] += $share;
                $months[$month]['weeksEntered']++;
            }
        }

        foreach ($months as $month => &$info) {
            $info['weeksNeeded'] = $this->weeksTouchingMonth(Carbon::parse($month));
            $info['complete'] = $info['weeksEntered'] >= $info['weeksNeeded'];
        }
        unset($info);
        ksort($months);

        return $months;
    }

    /** How many Monday-to-Sunday weeks touch this calendar month (4, 5 or 6). */
    public function weeksTouchingMonth(Carbon $month): int
    {
        $firstMonday = $month->copy()->startOfMonth()->startOfWeek(Carbon::MONDAY);
        $lastMonday = $month->copy()->endOfMonth()->startOfDay()->startOfWeek(Carbon::MONDAY);

        return (int) $firstMonday->diffInWeeks($lastMonday) + 1;
    }

    /**
     * Units sold per completed period, oldest first, zero-filled from the first
     * period with a sale up to the last completed period.
     *
     * Sources: Stock Out transactions (Stock Movement Tracking) plus Past
     * Sales from before the product's Stock Control records begin:
     *  - month and year views use the MONTHLY past sales; a month with no
     *    monthly entry uses its WEEKLY entries instead, once every week of
     *    that month is entered (see pastMonthlyTotals()),
     *  - the week view uses the WEEKLY past sales only (a monthly total
     *    cannot be split into weeks — nobody knows which week it sold in).
     * A month is never taken from both, so the same sale is never counted twice.
     *
     * @return array<int, array{periodDate: string, unitsSold: int|float, source: string}>
     */
    public function salesSeries(Product $product, string $periodType = 'month'): array
    {
        $current = $this->periodStart(self::shopNow(), $periodType);

        $totals = [];
        $sources = [];
        $first = null;
        $fromWeeks = [];
        $add = function (Carbon $date, int|float $units, string $source, bool $weekly = false) use (&$totals, &$sources, &$first, &$fromWeeks, $periodType): void {
            $start = $this->periodStart($date, $periodType);
            $key = $start->toDateString();
            $totals[$key] = ($totals[$key] ?? 0) + $units;
            $sources[$key][$source] = true;
            if ($weekly) {
                $fromWeeks[$key] = true;
            }
            if ($first === null || $start->lt($first)) {
                $first = $start;
            }
        };

        if ($this->isPreloaded($product)) {
            // Same rows as the queries below, already read by preload().
            $currentDate = $current->toDateString();
            foreach ($this->preloaded['sales'][$product->id] ?? [] as [$date, $qty]) {
                if ($date < $currentDate) {
                    $add(Carbon::parse($date), $qty, 'stock');
                }
            }
            $pastRows = $this->preloaded['past'][$product->id] ?? [];
        } else {
            $movements = StockMovement::query()
                ->where('product_id', $product->id)
                ->where('movement_type', 'out')
                ->where('is_adjustment', false)
                ->where('movement_date', '<', $current->toDateString())
                ->get(['qty', 'movement_date']);
            foreach ($movements as $movement) {
                $add(Carbon::parse($movement->movement_date), (int) $movement->qty, 'stock');
            }

            $pastRows = $this->pastRowsFor($product);
        }

        if ($periodType === 'week') {
            $cutoff = $this->weeklyPastSalesCutoff($product)->toDateString();
            foreach ($pastRows as [$date, $units, $type]) {
                if ($type === 'week' && $date < $cutoff) {
                    $add(Carbon::parse($date), $units, 'past');
                }
            }
        } else {
            foreach ($this->pastMonthlyTotals($product, $pastRows) as $month => $row) {
                $add(Carbon::parse($month), $row['unitsSold'], 'past', $row['fromWeeks']);
            }
        }

        if ($first === null || ! $first->lt($current)) {
            return [];
        }

        $earliest = $this->subPeriods($current, $periodType, self::MAX_PERIODS[$periodType] ?? 60);
        if ($first->lt($earliest)) {
            $first = $earliest;
        }

        $series = [];
        for ($period = $first->copy(); $period->lt($current); $period = $this->nextPeriod($period, $periodType)) {
            $key = $period->toDateString();
            $kinds = array_keys($sources[$key] ?? []);
            $series[] = [
                'periodDate' => $key,
                'unitsSold'  => $this->outputUnits((float) ($totals[$key] ?? 0)),
                'source'     => count($kinds) > 1 ? 'mixed' : ($kinds[0] ?? 'none'),
            ] + (isset($fromWeeks[$key]) ? ['fromWeeks' => true] : []);
        }

        return $series;
    }

    /**
     * The WMA working table for a product: actual sales per completed period,
     * the weight each recent period carries in the next forecast, the WMA
     * forecast each past period would have received, and the variance.
     */
    public function history(Product $product, string $periodType = 'month'): array
    {
        return [
            'periodType' => $periodType,
            'nextPeriod' => $this->periodStart(self::shopNow(), $periodType)->toDateString(),
        ] + $this->buildTable($this->salesSeries($product, $periodType));
    }

    /**
     * Pure WMA table builder (no database) — easy to verify by hand.
     *
     * For each period at index i >= 3, wmaForecast = WMA of periods i-3..i-1
     * with weights 1, 2, 3, and variance = actual − wmaForecast. The newest
     * three periods carry weights 1, 2, 3 for the next forecast.
     *
     * @param  array<int, array{periodDate: string, unitsSold: int|float}>  $series
     */
    public function buildTable(array $series): array
    {
        $series = array_values($series);
        $units = array_map(fn (array $row) => (float) $row['unitsSold'], $series);
        $count = count($units);
        $weighted = min(3, $count);

        $rows = [];
        foreach ($series as $index => $row) {
            $forecast = $index >= 3
                ? round($this->weightedMovingAverage(array_slice($units, $index - 3, 3)), 1)
                : null;

            $rows[] = [
                'periodDate'  => $row['periodDate'],
                'unitsSold'   => $this->outputUnits((float) $row['unitsSold']),
                'weight'      => $index >= $count - $weighted ? $index - ($count - $weighted) + 1 : null,
                'wmaForecast' => $forecast,
                'variance'    => $forecast === null ? null : round($units[$index] - $forecast, 1),
                'source'      => $row['source'] ?? 'stock',
            ] + (empty($row['fromWeeks']) ? [] : ['fromWeeks' => true]);
        }

        $variances = array_values(array_filter(array_column($rows, 'variance'), fn ($value) => $value !== null));

        return [
            'rows'                  => $rows,
            'dataPoints'            => $count,
            'nextForecast'          => $count ? round(max(0, $this->weightedMovingAverage($units)), 1) : null,
            'meanAbsoluteDeviation' => $variances
                ? round(array_sum(array_map('abs', $variances)) / count($variances), 1)
                : null,
        ];
    }

    private function outputUnits(float $units): int|float
    {
        return floor($units) === $units ? (int) $units : $units;
    }

    public function confidenceFor(int $dataPoints): string
    {
        return $dataPoints >= 6 ? 'High' : ($dataPoints >= 3 ? 'Medium' : 'Low');
    }

    public function forecast(Product $product, string $periodType = 'month'): array
    {
        $history = $this->history($product, $periodType);
        // Phase 9 (2026-12-04): the product's chosen method, the no-sales
        // fallback, or a similar product × % (new products, even with no
        // sales). Null = today's Weighted Moving Average, unchanged.
        $method = $periodType === 'month' ? $this->monthMethod($product, $history) : null;
        if ($history['dataPoints'] === 0 && ($method['method'] ?? null) !== 'similar') {
            throw ValidationException::withMessages([
                'productId' => "No completed {$periodType} of sales yet. Record Stock Out transactions in Stock Control, or add past sales in Forecasting → Past Sales.",
            ]);
        }

        $units = array_map(fn (array $row) => (float) $row['unitsSold'], $history['rows']);
        $baseForecast = $method !== null ? (float) $method['forecast'] : (float) $history['nextForecast'];

        $forecastStart = Carbon::parse($history['nextPeriod']);
        $forecastEnd = $this->periodEnd($forecastStart, $periodType);
        $loadEvents = fn () => SeasonalEvent::query()
            ->overlapping($forecastStart, $forecastEnd)
            ->orderBy('start_date')
            ->get();
        // While preloaded, every product forecasting the same period shares one read.
        $periodEvents = $this->isPreloaded($product)
            ? ($this->eventsByPeriod[$forecastStart->toDateString().'|'.$forecastEnd->toDateString()] ??= $loadEvents())
            : $loadEvents();
        $events = $periodEvents
            ->filter(fn (SeasonalEvent $event) => $event->appliesTo($product))
            ->values();

        $seasonal = $this->seasonalAdjustment($events->all(), $forecastStart, $forecastEnd);
        $seasonalEvents = $seasonal['events'];

        // Round first so the EOQ check (CalculationController) can reproduce
        // the adjusted forecast exactly from the submitted percentage.
        $adjustmentPct = round($seasonal['adjustmentPct'], 2);
        $adjustedForecast = round(max(0, $baseForecast * (1 + $adjustmentPct / 100)), 1);
        $annual = $this->annualDemandFor($product, $baseForecast, $periodType, $forecastStart);

        return [
            'product' => [
                'id'       => $product->code,
                'name'     => $product->name,
                'category' => $product->category,
                'brand'    => $product->brand,
                'stock'    => $product->stock_on_hand,
            ],
            'formula'           => self::FORMULA,
            'source'            => 'stock_movements',
            'recordingStart'    => $this->recordingStart($product)?->toDateString(),
            'periodType'        => $periodType,
            'baseForecast'      => $baseForecast,
            'adjustedForecast'  => $adjustedForecast,
            'seasonalEnabled'   => $events->isNotEmpty(),
            'seasonalEvents'    => $seasonalEvents,
            'adjustmentPct'     => $adjustmentPct,
            'periodDays'        => $seasonal['periodDays'],
            'forecastPeriod'    => $forecastStart->toDateString(),
            'forecastPeriodEnd' => $forecastEnd->toDateString(),
            'dataPoints'        => $history['dataPoints'],
            'confidence'        => $this->confidenceFor($history['dataPoints']),
            'averageDemand'     => $units ? round(array_sum($units) / count($units), 1) : 0,
            // Phase 9: which method made baseForecast, and the no-sales fallback note.
            'method'            => $method['method'] ?? 'wma',
            'methodName'        => self::METHOD_NAMES[$method['method'] ?? 'wma'],
            'fallback'          => $method['fallback'] ?? null,
            'similar'           => $method['similar'] ?? null,
            'meanAbsoluteDeviation' => $history['meanAbsoluteDeviation'],
            // Economic Order Quantity's annual demand (2026-12-04, team):
            // base forecast × periods in a year, with each seasonal event
            // counted only for its own dates (see annualDemandFor()).
            'annualDemand'      => $annual['units'],
            'annualDemandDetail' => $annual,
            'history'           => $history['rows'],
        ];
    }

    /**
     * Annual demand for the Economic Order Quantity (2026-12-04, team):
     *
     *     annual demand = base forecast × periods in a year × (1 + yearly event %)
     *     yearly event % = Σ (event % × days it applies) ÷ 365   (seasonalAdjustment over 1 year)
     *
     * Seasonal events have dates, so each one counts only for its own days in
     * the 12 months from the forecast period — before, this month's adjusted
     * forecast × 12 counted a December sale for all 12 months.
     * Example: base 40/month, Christmas Sale +35% on Dec 1–25 →
     * 40 × 12 × (1 + 35 × 25 ÷ 365 %) = 480 × 1.024 = 492 (not 51.3 × 12 = 616).
     *
     * @return array{units: int, base: float, periodsPerYear: int, yearlyAdjustmentPct: float, from: string, to: string, events: array}
     */
    public function annualDemandFor(Product $product, float $baseForecast, string $periodType, Carbon $forecastStart): array
    {
        $periods = match ($periodType) {
            'week' => 52,
            'year' => 1,
            default => 12,
        };
        $from = $forecastStart->copy()->startOfDay();
        $to = $from->copy()->addYear()->subDay();
        $key = $from->toDateString();
        $load = fn () => SeasonalEvent::query()->overlapping($from, $to)->orderBy('start_date')->get();
        // While preloaded, every product of a page shares one read of the year's events.
        $yearEvents = $this->isPreloaded($product)
            ? ($this->eventsByPeriod['year|'.$key] ??= $load())
            : $load();
        $events = $yearEvents->filter(fn (SeasonalEvent $event) => $event->appliesTo($product))->values();

        $pct = 0.0;
        $details = [];
        if ($events->isNotEmpty()) {
            $cacheKey = $key.'|'.$events->pluck('id')->implode(',');
            $yearly = $this->yearlyAdjustments[$cacheKey] ??= $this->seasonalAdjustment($events->all(), $from, $to);
            $pct = round($yearly['adjustmentPct'], 2);
            $details = $yearly['events'];
        }

        return [
            'units'               => (int) round(max(0, $baseForecast * $periods * (1 + $pct / 100))),
            'base'                => round($baseForecast, 1),
            'periodsPerYear'      => $periods,
            'yearlyAdjustmentPct' => $pct,
            'from'                => $from->toDateString(),
            'to'                  => $to->toDateString(),
            'events'              => $details,
        ];
    }

    /**
     * Seasonal adjustment for one forecast period, prorated by day.
     *
     * Each day of the period gets the percentage of the event covering it;
     * when several events cover the same day, only the strongest one (largest
     * absolute percentage) counts, so one demand spike is never added twice.
     * The period adjustment is the average of those daily percentages:
     *
     *     adjustment = Σ (event % × days it is the applied event) ÷ days in period
     *
     * Example: Christmas Sale +35% on Dec 1–25 adds 35 × 25 ÷ 31 = +28.23% to a
     * December forecast, but only 35 × 25 ÷ 365 = +2.40% to a whole-year one.
     *
     * @param  array<int, SeasonalEvent>  $events  events that apply to the product
     * @return array{adjustmentPct: float, periodDays: int, events: array<int, array<string, mixed>>}
     */
    public function seasonalAdjustment(array $events, Carbon $periodStart, Carbon $periodEnd): array
    {
        $start = $periodStart->copy()->startOfDay();
        $end = $periodEnd->copy()->startOfDay();
        $periodDays = (int) $start->diffInDays($end) + 1;

        $overlapDays = [];
        $appliedDays = [];
        $pctDays = 0.0;
        for ($day = $start->copy(); $day->lte($end); $day->addDay()) {
            $applied = null;
            foreach ($events as $event) {
                if ($day->lt($event->start_date->copy()->startOfDay()) || $day->gt($event->end_date->copy()->startOfDay())) {
                    continue;
                }
                $overlapDays[$event->id] = ($overlapDays[$event->id] ?? 0) + 1;
                $pct = (float) $event->adjustment_pct;
                $current = $applied ? (float) $applied->adjustment_pct : null;
                if ($current === null || abs($pct) > abs($current) || (abs($pct) === abs($current) && $pct > $current)) {
                    $applied = $event;
                }
            }
            if ($applied) {
                $appliedDays[$applied->id] = ($appliedDays[$applied->id] ?? 0) + 1;
                $pctDays += (float) $applied->adjustment_pct;
            }
        }

        $details = [];
        foreach ($events as $event) {
            $overlap = $overlapDays[$event->id] ?? 0;
            if ($overlap === 0) {
                continue;
            }
            $applied = $appliedDays[$event->id] ?? 0;
            $details[] = [
                'id'              => $event->id,
                'name'            => $event->name,
                'adjustmentPct'   => (float) $event->adjustment_pct,
                'startDate'       => $event->start_date->toDateString(),
                'endDate'         => $event->end_date->toDateString(),
                'overlapDays'     => $overlap,
                'appliedDays'     => $applied,
                'contributionPct' => round((float) $event->adjustment_pct * $applied / $periodDays, 2),
            ];
        }

        return [
            'adjustmentPct' => $periodDays > 0 ? max(-100, min(1000, $pctDays / $periodDays)) : 0.0,
            'periodDays'    => $periodDays,
            'events'        => $details,
        ];
    }

    /**
     * Suggest a seasonal adjustment for a planned event from past sales.
     *
     * Looks at the same calendar month(s) in earlier years and compares the
     * units actually sold with what the WMA would have forecast for that month
     * (the "WMA Forecast" column of the forecast table), across every product
     * the event would affect. Months are weighted by how many event days fall
     * in them. Returns a null suggestion with a reason when there is no
     * comparable history (a month needs three earlier months to have a WMA).
     *
     * @param  iterable<Product>  $products
     */
    public function suggestAdjustment(iterable $products, Carbon $eventStart, Carbon $eventEnd): array
    {
        // Event days per calendar month (1–12).
        $daysPerMonth = [];
        $end = $eventEnd->copy()->startOfDay();
        for ($day = $eventStart->copy()->startOfDay(); $day->lte($end); $day->addDay()) {
            $daysPerMonth[$day->month] = ($daysPerMonth[$day->month] ?? 0) + 1;
        }

        $actual = [];
        $expected = [];
        $basis = [];
        $productCount = 0;
        foreach ($products as $product) {
            $productCount++;
            foreach ($this->history($product, 'month')['rows'] as $row) {
                $date = Carbon::parse($row['periodDate']);
                if (! isset($daysPerMonth[$date->month]) || $row['wmaForecast'] === null || $row['wmaForecast'] <= 0) {
                    continue;
                }
                $key = $date->format('Y-m');
                $actual[$date->month] = ($actual[$date->month] ?? 0) + $row['unitsSold'];
                $expected[$date->month] = ($expected[$date->month] ?? 0) + $row['wmaForecast'];
                $basis[$key]['period'] = $key;
                $basis[$key]['actual'] = ($basis[$key]['actual'] ?? 0) + $row['unitsSold'];
                $basis[$key]['expected'] = round(($basis[$key]['expected'] ?? 0) + $row['wmaForecast'], 1);
            }
        }

        if ($productCount === 0) {
            return ['suggestedPct' => null, 'basis' => [], 'message' => 'No products match this event yet, so there is no history to learn from. Enter the adjustment manually.'];
        }

        $weighted = 0.0;
        $weights = 0;
        foreach ($daysPerMonth as $month => $days) {
            if (empty($expected[$month])) {
                continue;
            }
            $weighted += $days * (($actual[$month] / $expected[$month]) - 1) * 100;
            $weights += $days;
        }

        if ($weights === 0) {
            return [
                'suggestedPct' => null,
                'basis' => [],
                'message' => 'Not enough sales history for these months yet. A suggestion needs the same month in an earlier year, with at least three months of sales before it. Enter the adjustment manually for now.',
            ];
        }

        ksort($basis);
        $basis = array_values(array_map(fn (array $row) => $row + [
            'upliftPct' => round((($row['actual'] / $row['expected']) - 1) * 100, 1),
        ], $basis));
        $suggested = (int) round(max(-100, min(1000, $weighted / $weights)));
        $years = count(array_unique(array_map(fn (array $row) => substr($row['period'], 0, 4), $basis)));

        return [
            'suggestedPct' => $suggested,
            'basis' => $basis,
            'message' => sprintf(
                'Based on %d past month%s across %d year%s: sales in these months ran %s%d%% compared with the weighted moving average forecast.%s',
                count($basis),
                count($basis) === 1 ? '' : 's',
                $years,
                $years === 1 ? '' : 's',
                $suggested > 0 ? '+' : '',
                $suggested,
                $years < 2 ? ' Only one year of data, so treat it as a rough guide.' : '',
            ),
        ];
    }

    /** Weights 1, 2, 3 on the newest three values (fewer if less history). */
    public function weightedMovingAverage(array $units): float
    {
        $recent = array_values(array_slice($units, -3));
        $weightedTotal = 0;
        $weightTotal = 0;

        foreach ($recent as $index => $value) {
            $weight = $index + 1;
            $weightedTotal += $value * $weight;
            $weightTotal += $weight;
        }

        return $weightTotal > 0 ? $weightedTotal / $weightTotal : 0.0;
    }

    /* ===== FORECAST METHODS (2026-12-04, Phase 9 — professor's PDF) =====
       Monthly forecasts only (weekly / yearly keep the Weighted Moving Average).
       Weighted Moving Average stays the default for every product; another
       method is used only when chosen for that product (products.forecast_method).
       The PDF names these methods but gives no formulas, so the standard ones are used:
         Exponential Smoothing  next = 0.3 × latest actual + 0.7 × previous forecast
         Linear Regression      least-squares straight line through the months, next month on the line
         Seasonality Index      (average of the last 12 months) × (that calendar month's average ÷ average of all months); 12+ months
         Similar product × %    the similar product's forecast × factor (new products)
       No-sales fallback (§5.7): when the last 3 completed months all sold 0, the
       same 3 months last year are used (0 with a note if those are empty too). */
    public const SMOOTHING_ALPHA = 0.3;
    public const METHOD_NAMES = [
        'wma' => 'Weighted Moving Average',
        'smoothing' => 'Exponential Smoothing',
        'regression' => 'Linear Regression',
        'seasonal' => 'Seasonality Index',
        'similar' => 'Similar product × %',
    ];
    public const METHODS = ['wma', 'smoothing', 'regression', 'seasonal', 'similar'];

    /** @return array{method: string, forecast: float, fallback: ?array, similar?: ?array}|null  null = today's Weighted Moving Average */
    public function monthMethod(Product $product, array $history): ?array
    {
        $units = array_map(fn (array $row) => (float) $row['unitsSold'], $history['rows']);
        $dates = array_column($history['rows'], 'periodDate');
        $chosen = in_array($product->forecast_method, self::METHODS, true) ? $product->forecast_method : 'wma';

        if ($chosen === 'similar') {
            $similar = $this->similarForecast($product);
            if ($similar !== null) {
                return ['method' => 'similar', 'forecast' => $similar['forecast'], 'fallback' => null, 'similar' => $similar];
            }
            $chosen = 'wma';
        }
        if ($units === []) {
            return null;
        }
        $fallback = $this->noSalesFallback($units, $dates);
        if ($fallback !== null) {
            return ['method' => 'wma', 'forecast' => $fallback['forecast'], 'fallback' => $fallback];
        }
        if ($chosen === 'wma') {
            return null;
        }
        $value = $this->methodForecast($chosen, $units, $dates, (string) $history['nextPeriod']);

        return $value === null ? null : ['method' => $chosen, 'forecast' => round(max(0, $value), 1), 'fallback' => null];
    }

    /** Next-month forecast of one method from the months given (null = not enough data). */
    public function methodForecast(string $method, array $units, array $dates, string $targetMonth): ?float
    {
        if ($units === []) {
            return null;
        }

        return match ($method) {
            'wma' => $this->weightedMovingAverage($units),
            'smoothing' => self::exponentialSmoothing($units),
            'regression' => self::linearRegression($units),
            'seasonal' => count($units) >= 12 ? self::seasonalIndexForecast($units, $dates, $targetMonth) : null,
            default => null,
        };
    }

    /** F(1) = first actual; F(t+1) = α × actual(t) + (1 − α) × F(t); returns the forecast after the last month. */
    public static function exponentialSmoothing(array $units, float $alpha = self::SMOOTHING_ALPHA): float
    {
        $values = array_values($units);
        $forecast = (float) ($values[0] ?? 0);
        foreach ($values as $actual) {
            $forecast = $alpha * (float) $actual + (1 - $alpha) * $forecast;
        }

        return $forecast;
    }

    /** Least-squares line y = a + b·x through x = 1..n; returns the value at x = n + 1. */
    public static function linearRegression(array $units): float
    {
        $values = array_values($units);
        $n = count($values);
        if ($n < 2) {
            return (float) ($values[0] ?? 0);
        }
        $sumX = $n * ($n + 1) / 2;
        $sumX2 = $n * ($n + 1) * (2 * $n + 1) / 6;
        $sumY = array_sum($values);
        $sumXY = 0.0;
        foreach ($values as $i => $y) {
            $sumXY += ($i + 1) * (float) $y;
        }
        $slope = ($n * $sumXY - $sumX * $sumY) / ($n * $sumX2 - $sumX ** 2);
        $intercept = ($sumY - $slope * $sumX) / $n;

        return $intercept + $slope * ($n + 1);
    }

    /** Average of the last 12 months × (target calendar month's average ÷ average of all months). */
    public static function seasonalIndexForecast(array $units, array $dates, string $targetMonth): float
    {
        $values = array_values($units);
        $overall = array_sum($values) / max(1, count($values));
        if ($overall <= 0) {
            return 0.0;
        }
        $month = substr($targetMonth, 5, 2);
        $same = [];
        foreach (array_values($dates) as $i => $date) {
            if (substr((string) $date, 5, 2) === $month) {
                $same[] = (float) $values[$i];
            }
        }
        $index = $same ? (array_sum($same) / count($same)) / $overall : 1.0;
        $recent = array_slice($values, -12);

        return (array_sum($recent) / count($recent)) * $index;
    }

    /** §5.7: last 3 completed months all 0 → the same 3 months last year. */
    public function noSalesFallback(array $units, array $dates): ?array
    {
        $count = count($units);
        if ($count < 3 || array_sum(array_slice($units, -3)) > 0) {
            return null;
        }
        $byDate = array_combine(array_values($dates), array_values($units));
        $lastYear = array_map(fn ($date) => Carbon::parse($date)->subYearNoOverflow()->toDateString(), array_slice(array_values($dates), -3));
        $values = array_map(fn ($date) => $byDate[$date] ?? null, $lastYear);
        if (in_array(null, $values, true) || array_sum($values) <= 0) {
            return ['forecast' => 0.0, 'months' => $lastYear, 'units' => $values,
                'note' => 'No sales in the last 3 months and the same months last year.'];
        }

        return ['forecast' => round($this->weightedMovingAverage($values), 1), 'months' => $lastYear, 'units' => $values,
            'note' => 'No recent sales — used the same months from last year.'];
    }

    /** New product: the similar product's monthly forecast × factor %. */
    public function similarForecast(Product $product): ?array
    {
        if (empty($product->similar_product_id) || (int) $product->similar_product_id === (int) $product->id) {
            return null;
        }
        $similar = Product::query()->withoutPhoto()->find($product->similar_product_id);
        if ($similar === null) {
            return null;
        }
        $history = $this->history($similar, 'month');
        if ($history['dataPoints'] === 0) {
            return null;
        }
        $factor = (float) ($product->similar_factor_pct ?? 100);
        $base = (float) $history['nextForecast'];

        return ['productId' => $similar->code, 'productName' => $similar->name, 'factorPct' => $factor,
            'base' => $base, 'forecast' => round(max(0, $base * $factor / 100), 1)];
    }

    /**
     * Demand profile (PDF "What Demand Data to Use"): Steady / Jumpy from MADP
     * (average |month − average| ÷ average × 100, last 12 months; under 25% =
     * Steady), Trending up / down (last 3 months keep rising / falling),
     * Seasonal (12+ months and a calendar month's index at least 25% away from
     * 1), New (under 3 months). Suggested method from the PDF's profile → data.
     */
    public static function demandProfile(array $units, array $dates): array
    {
        $values = array_values($units);
        $n = count($values);
        $recent = array_slice($values, -12);
        $mean = $recent ? array_sum($recent) / count($recent) : 0;
        $variability = $mean > 0 ? round(array_sum(array_map(fn ($v) => abs($v - $mean), $recent)) / count($recent) / $mean * 100, 1) : null;
        $labels = [];
        if ($n < 3) {
            $labels[] = 'new';
        } else {
            if ($variability !== null) {
                $labels[] = $variability < 25 ? 'steady' : 'jumpy';
            }
            $last = array_slice($values, -3);
            if ($last[0] < $last[1] && $last[1] < $last[2]) {
                $labels[] = 'trending_up';
            } elseif ($last[0] > $last[1] && $last[1] > $last[2]) {
                $labels[] = 'trending_down';
            }
        }
        if ($n >= 12) {
            $overall = array_sum($values) / $n;
            $byMonth = [];
            foreach (array_values($dates) as $i => $date) {
                $byMonth[substr((string) $date, 5, 2)][] = $values[$i];
            }
            foreach ($byMonth as $list) {
                if ($overall > 0 && abs((array_sum($list) / count($list)) / $overall - 1) >= 0.25) {
                    $labels[] = 'seasonal';
                    break;
                }
            }
        }
        [$suggested, $reason] = match (true) {
            in_array('new', $labels, true) => ['similar', 'New products: use a similar product ± a factor.'],
            in_array('seasonal', $labels, true) => ['seasonal', 'Seasonal products: use the same season ± a factor (seasonality index).'],
            in_array('trending_up', $labels, true), in_array('trending_down', $labels, true) => ['smoothing', 'Trending products: follow the recent months more closely.'],
            in_array('jumpy', $labels, true) => ['regression', 'Jumpy sales: use as much data as possible (all months).'],
            default => ['wma', 'Steady sales: the Weighted Moving Average works well.'],
        };

        return ['labels' => $labels, 'variability' => $variability, 'suggested' => $suggested, 'reason' => $reason];
    }

    /**
     * Comparison table: each method forecasts each of the last (up to) 6
     * completed months from the months before it; average error = average of
     * |actual − forecast| ÷ actual (months with 0 sales are skipped).
     */
    public function methodComparison(Product $product): array
    {
        $history = $this->history($product, 'month');
        $units = array_map(fn (array $row) => (float) $row['unitsSold'], $history['rows']);
        $dates = array_column($history['rows'], 'periodDate');
        $next = (string) $history['nextPeriod'];
        $n = count($units);
        $rows = [];
        foreach (['wma' => 3, 'smoothing' => 2, 'regression' => 2, 'seasonal' => 12] as $key => $minimum) {
            $available = $n >= 1 && ($key !== 'seasonal' || $n >= 12);
            $errors = [];
            for ($t = max($minimum, $n - 6); $t < $n; $t++) {
                if ($units[$t] <= 0) {
                    continue;
                }
                $value = $this->methodForecast($key, array_slice($units, 0, $t), array_slice($dates, 0, $t), $dates[$t]);
                if ($value !== null) {
                    $errors[] = abs($units[$t] - max(0, $value)) / $units[$t];
                }
            }
            $nextValue = $available ? $this->methodForecast($key, $units, $dates, $next) : null;
            $rows[] = [
                'key' => $key,
                'name' => self::METHOD_NAMES[$key],
                'available' => $available,
                'reason' => $available ? null : ($key === 'seasonal' ? 'Needs 12 or more months of sales' : 'No sales yet'),
                'averageError' => $errors ? round(array_sum($errors) / count($errors) * 100, 1) : null,
                'testedMonths' => count($errors),
                'nextForecast' => $nextValue === null ? null : round(max(0, $nextValue), 1),
            ];
        }
        $similar = $this->similarForecast($product);
        $rows[] = [
            'key' => 'similar', 'name' => self::METHOD_NAMES['similar'],
            'available' => $n < 3,
            'reason' => $n < 3 ? null : 'For new products (under 3 months of sales)',
            'averageError' => null, 'testedMonths' => 0,
            'nextForecast' => $similar['forecast'] ?? null,
        ];
        $best = null;
        foreach ($rows as $row) {
            if ($row['available'] && $row['averageError'] !== null && ($best === null || $row['averageError'] < $best['averageError'])) {
                $best = $row;
            }
        }

        return [
            'productId' => $product->code,
            'nextPeriod' => $next,
            'dataPoints' => $n,
            'alpha' => self::SMOOTHING_ALPHA,
            'methods' => $rows,
            'mostAccurate' => $best['key'] ?? null,
            'chosen' => in_array($product->forecast_method, self::METHODS, true) ? $product->forecast_method : 'wma',
            'profile' => self::demandProfile($units, $dates),
            'fallback' => $this->noSalesFallback($units, $dates),
            'similar' => $similar,
            'similarFactorPct' => $product->similar_factor_pct !== null ? (float) $product->similar_factor_pct : null,
        ];
    }
}
