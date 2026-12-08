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
        // 2026-12-05 (client's PDF): the product's demand profile and who chose the formula.
        $profile = $periodType === 'month'
            ? ($method['profile'] ?? self::demandProfile($units, array_column($history['rows'], 'periodDate'), ! empty($product->similar_product_id)))
            : null;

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
            // Low when the recent months are empty and a no-sales step made the number (2026-12-08).
            'confidence'        => ! empty($method['fallback']) ? 'Low' : $this->confidenceFor($history['dataPoints']),
            'averageDemand'     => $units ? round(array_sum($units) / count($units), 1) : 0,
            // Phase 9: which method made baseForecast, and the no-sales fallback note.
            'method'            => $method['method'] ?? 'wma',
            'methodName'        => self::METHOD_NAMES[$method['method'] ?? 'wma'],
            'fallback'          => $method['fallback'] ?? null,
            'similar'           => $method['similar'] ?? null,
            // 'auto' = picked from the demand profile, 'manual' = chosen by hand, 'default' = Weighted Moving Average (automatic off / week / year).
            'methodSource'      => $method['source'] ?? 'default',
            'profile'           => $profile,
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

    /* ===== FORECAST METHODS (2026-12-04, Phase 9; aligned 2026-12-05 to the client's PDF) =====
       Monthly forecasts only (weekly / yearly keep the Weighted Moving Average).
       Client's PDF, "What Demand Data to Use" — the product's PROFILE decides
       which past sales are used:
         Steady / Jumpy (low / high MADP)  → as much data as possible  = Average of all past months
         Trending up / down                → recent data / trend       = Trend line through the last 6 months
         Seasonal                          → same season ± factor      = Seasonality Index
         New                               → similar product ± factor  = Similar product × %
       2026-12-05 (team): AUTOMATIC — a product with no hand choice uses the
       formula its profile points to (config forecast.auto_profile, on by
       default). A hand choice (Admin / Super Admin, products.forecast_method)
       always wins. Not enough history (New) and no similar product set →
       Weighted Moving Average. Seasonal events still apply on top.
       No-sales steps (§5.7, tech critic 2026-12-08) — only for the formulas
       that look at the recent months (Weighted Moving Average, Trend): last
       3 completed months all 0 → average of the last 6 months → the same 3
       months last year → start over (0). Average of all past months,
       Seasonality Index and Similar product keep their own answer, so every
       formula in the dropdown gives its own number. Standard formulas:
         Average of all past months  Σ monthly sales ÷ number of months (every completed month on record)
         Trend (Linear Regression)   least-squares straight line through the last 6 months, next month on the line
         Seasonality Index           (average of the last 12 months) × (that calendar month's average ÷ average of all months); 12+ months
         Similar product × %         the similar product's forecast × factor */
    /** Trend line: only the recent months (PDF: trending → "use recent data"). */
    public const TREND_MONTHS = 6;
    public const METHOD_NAMES = [
        'auto' => 'Automatic (demand profile)',
        'average' => 'Average of all past months',
        'wma' => 'Weighted Moving Average',
        'regression' => 'Trend (Linear Regression)',
        'seasonal' => 'Seasonality Index',
        'similar' => 'Similar product × %',
    ];
    /** Formulas built on the recent months: the no-sales steps apply only to these (2026-12-08). */
    public const RECENT_METHODS = ['wma', 'regression'];
    /** What can be saved: 'auto' clears the hand choice. */
    public const METHODS = ['auto', 'average', 'wma', 'regression', 'seasonal', 'similar'];
    /** Formulas a person can pick by hand (saved in products.forecast_method). */
    public const HAND_METHODS = ['average', 'wma', 'regression', 'seasonal', 'similar'];

    /**
     * Profile rules — the ONE place for the thresholds (2026-12-05, team).
     * Shown on screen in "How profiles are decided". Checked in this order:
     * New → Seasonal → Trending → Steady / Jumpy.
     */
    public const PROFILE_RULES = [
        'newUnderMonths' => 3,             // fewer completed months than this = New
        'variabilityMonths' => 12,         // variability (MADP) is measured on the last 12 months
        'steadyUnderPct' => 25,            // variability under this = Steady, else Jumpy
        'trendMonths' => 3,                // the last 3 months keep rising / falling = Trending
        'seasonalMinMonths' => 12,         // Seasonal needs at least 12 months
        'seasonalAwayPct' => 25,           // a calendar month at least 25% above / below the average month
        'trendLineMonths' => self::TREND_MONTHS,
    ];

    /** Automatic formula from the profile (config/forecast.php, FORECAST_AUTO_PROFILE). */
    public static function autoProfileOn(): bool
    {
        return (bool) config('forecast.auto_profile', true);
    }

    /** The plain-language rules for the "How profiles are decided" note. */
    public static function profileRuleLines(): array
    {
        $r = self::PROFILE_RULES;

        return [
            ['label' => 'New', 'rule' => "Fewer than {$r['newUnderMonths']} completed months of sales.", 'formula' => 'Similar product × % (if one is set), otherwise the Weighted Moving Average'],
            ['label' => 'Seasonal', 'rule' => "{$r['seasonalMinMonths']}+ months of sales and one calendar month sells at least {$r['seasonalAwayPct']}% above or below the average month.", 'formula' => self::METHOD_NAMES['seasonal']],
            ['label' => 'Trending up / down', 'rule' => "The last {$r['trendMonths']} completed months keep rising / keep dropping.", 'formula' => self::METHOD_NAMES['regression']." (last {$r['trendLineMonths']} months only)"],
            ['label' => 'Steady', 'rule' => "Variability under {$r['steadyUnderPct']}% (last {$r['variabilityMonths']} months).", 'formula' => self::METHOD_NAMES['average']],
            ['label' => 'Jumpy', 'rule' => "Variability {$r['steadyUnderPct']}% or more (last {$r['variabilityMonths']} months).", 'formula' => self::METHOD_NAMES['average']],
        ];
    }

    /**
     * @return array{method: string, forecast: float, fallback: ?array, similar?: ?array, source: string, profile: array}|null
     *         null = automatic is off and nothing was chosen → today's Weighted Moving Average, unchanged.
     */
    public function monthMethod(Product $product, array $history): ?array
    {
        $units = array_map(fn (array $row) => (float) $row['unitsSold'], $history['rows']);
        $dates = array_column($history['rows'], 'periodDate');
        $hasSimilar = ! empty($product->similar_product_id) && (int) $product->similar_product_id !== (int) $product->id;
        $profile = self::demandProfile($units, $dates, $hasSimilar);
        $hand = in_array($product->forecast_method, self::HAND_METHODS, true) ? $product->forecast_method : null;

        if ($hand !== null) {
            [$chosen, $source] = [$hand, 'manual'];
        } elseif (self::autoProfileOn()) {
            [$chosen, $source] = [$profile['suggested'], 'auto'];
        } else {
            return $this->legacyMonthMethod($product, $units, $dates);
        }
        $extra = ['source' => $source, 'profile' => $profile];

        if ($chosen === 'similar') {
            $similar = $this->similarForecast($product);
            if ($similar !== null) {
                return ['method' => 'similar', 'forecast' => $similar['forecast'], 'fallback' => null, 'similar' => $similar] + $extra;
            }
            $chosen = 'wma';
        }
        if ($units === []) {
            return null;
        }
        // No-sales steps only for the formulas built on the recent months.
        if (in_array($chosen, self::RECENT_METHODS, true) && ($fallback = $this->noSalesFallback($units, $dates)) !== null) {
            return ['method' => $chosen, 'forecast' => $fallback['forecast'], 'fallback' => $fallback] + $extra;
        }
        if ($chosen === 'wma') {
            // Same number as before (the history table's Weighted Moving Average).
            return ['method' => 'wma', 'forecast' => (float) $history['nextForecast'], 'fallback' => null] + $extra;
        }
        $value = $this->methodForecast($chosen, $units, $dates, (string) $history['nextPeriod']);
        if ($value === null) {
            return ['method' => 'wma', 'forecast' => (float) $history['nextForecast'], 'fallback' => null] + $extra;
        }

        return ['method' => $chosen, 'forecast' => round(max(0, $value), 1), 'fallback' => null] + $extra;
    }

    /** Automatic off and nothing chosen: exactly the Phase 9 behaviour (Weighted Moving Average + no-sales fallback). */
    private function legacyMonthMethod(Product $product, array $units, array $dates): ?array
    {
        if ($units === []) {
            return null;
        }
        $fallback = $this->noSalesFallback($units, $dates);

        return $fallback !== null ? ['method' => 'wma', 'forecast' => $fallback['forecast'], 'fallback' => $fallback, 'source' => 'default'] : null;
    }

    /** Next-month forecast of one method from the months given (null = not enough data). */
    public function methodForecast(string $method, array $units, array $dates, string $targetMonth): ?float
    {
        if ($units === []) {
            return null;
        }

        return match ($method) {
            'average' => array_sum($units) / count($units),
            'wma' => $this->weightedMovingAverage($units),
            'regression' => self::linearRegression(array_slice(array_values($units), -self::TREND_MONTHS)),
            'seasonal' => count($units) >= 12 ? self::seasonalIndexForecast($units, $dates, $targetMonth) : null,
            default => null,
        };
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

    /**
     * No-sales steps (§5.7; tech critic 2026-12-08: "adjust to 6 months, then
     * last year, else start over"). Null = the last 3 completed months had
     * sales (the formula works normally).
     *   1. last 3 months all 0 → average of the last 6 months (fewer when the
     *      product is younger)
     *   2. those are 0 too    → the same 3 months last year, weights 1-2-3
     *      (a month from before the first record counts as 0)
     *   3. nothing at all     → start over: 0 until it sells again
     */
    public function noSalesFallback(array $units, array $dates): ?array
    {
        $units = array_values($units);
        $dates = array_values($dates);
        if (count($units) < 3 || array_sum(array_slice($units, -3)) > 0) {
            return null;
        }
        $six = array_slice($units, -6);
        if (array_sum($six) > 0) {
            return ['step' => 'six_months', 'forecast' => round(array_sum($six) / count($six), 1),
                'months' => array_slice($dates, -6), 'units' => $six,
                'note' => 'No sales in the last 3 months — used the average of the last '.count($six).' months.'];
        }
        $byDate = array_combine($dates, $units);
        $lastYear = array_map(fn ($date) => Carbon::parse($date)->subYearNoOverflow()->toDateString(), array_slice($dates, -3));
        $values = array_map(fn ($date) => (float) ($byDate[$date] ?? 0), $lastYear);
        if (array_sum($values) > 0) {
            return ['step' => 'last_year', 'forecast' => round($this->weightedMovingAverage($values), 1), 'months' => $lastYear, 'units' => $values,
                'note' => 'No recent sales — used the same months from last year.'];
        }

        return ['step' => 'start_over', 'forecast' => 0.0, 'months' => $lastYear, 'units' => $values,
            'note' => 'No sales in the last 6 months or the same months last year — start over: the forecast restarts when it sells again.'];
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
     * Demand profile (PDF "What Demand Data to Use"), rules in PROFILE_RULES:
     * New (under 3 months) → Seasonal (12+ months, a calendar month ≥ 25% away
     * from the average month) → Trending up / down (last 3 months keep rising /
     * falling) → Steady (variability < 25%) / Jumpy. Variability = PDF MADP =
     * average |month − average| ÷ average × 100 over the last 12 months.
     * Returns every label, the main one, a plain reason and the formula it points to.
     */
    public static function demandProfile(array $units, array $dates, bool $hasSimilar = false): array
    {
        $r = self::PROFILE_RULES;
        $values = array_values($units);
        $dates = array_values($dates);
        $n = count($values);
        $recent = array_slice($values, -$r['variabilityMonths']);
        $mean = $recent ? array_sum($recent) / count($recent) : 0;
        $variability = $mean > 0 ? round(array_sum(array_map(fn ($v) => abs($v - $mean), $recent)) / count($recent) / $mean * 100, 1) : null;
        $fmt = fn ($v) => rtrim(rtrim(number_format((float) $v, 1, '.', ''), '0'), '.');

        $labels = [];
        $trendText = null;
        if ($n < $r['newUnderMonths']) {
            $labels[] = 'new';
        } else {
            if ($variability !== null) {
                $labels[] = $variability < $r['steadyUnderPct'] ? 'steady' : 'jumpy';
            }
            $last = array_slice($values, -$r['trendMonths']);
            $rising = $falling = count($last) >= 2;
            for ($i = 1; $i < count($last); $i++) {
                $rising = $rising && $last[$i] > $last[$i - 1];
                $falling = $falling && $last[$i] < $last[$i - 1];
            }
            if ($rising || $falling) {
                $labels[] = $rising ? 'trending_up' : 'trending_down';
                $trendText = implode(' → ', array_map($fmt, $last));
            }
        }
        $seasonText = null;
        if ($n >= $r['seasonalMinMonths']) {
            $overall = array_sum($values) / $n;
            $byMonth = [];
            foreach ($dates as $i => $date) {
                $byMonth[substr((string) $date, 5, 2)][] = $values[$i];
            }
            $best = null;
            foreach ($byMonth as $month => $list) {
                if ($overall <= 0) {
                    break;
                }
                $away = (array_sum($list) / count($list)) / $overall - 1;
                if (abs($away) * 100 >= $r['seasonalAwayPct'] && ($best === null || abs($away) > abs($best[1]))) {
                    $best = [$month, $away];
                }
            }
            if ($best !== null) {
                $labels[] = 'seasonal';
                $seasonText = Carbon::create(2000, (int) $best[0], 1)->format('F').' sells '.round(abs($best[1]) * 100).'% '.($best[1] > 0 ? 'above' : 'below').' the average month';
            }
        }

        $vText = $variability === null ? '0' : $fmt($variability);
        [$primary, $suggested, $reason] = match (true) {
            in_array('new', $labels, true) => ['new', $hasSimilar ? 'similar' : 'wma',
                "New: only {$n} completed month".($n === 1 ? '' : 's')." of sales (under {$r['newUnderMonths']})."
                .($hasSimilar ? ' Uses the similar product × %.' : ' No similar product set, so the Weighted Moving Average is used.')],
            in_array('seasonal', $labels, true) => ['seasonal', 'seasonal', "Seasonal: {$seasonText} — uses the same season × the seasonality index."],
            in_array('trending_up', $labels, true) => ['trending_up', 'regression', "Trending up: the last {$r['trendMonths']} months keep rising ({$trendText}) — uses only the recent months."],
            in_array('trending_down', $labels, true) => ['trending_down', 'regression', "Trending down: the last {$r['trendMonths']} months keep dropping ({$trendText}) — uses only the recent months."],
            in_array('jumpy', $labels, true) => ['jumpy', 'average', "Jumpy: sales swing a lot (variability {$vText}%, {$r['steadyUnderPct']}% or more) — uses as much history as possible."],
            in_array('steady', $labels, true) => ['steady', 'average', "Steady: sales stay close to the average (variability {$vText}%, under {$r['steadyUnderPct']}%) — uses as much history as possible."],
            default => ['steady', 'average', 'No sales in the last 12 months — uses the average of all past months.'],
        };

        return [
            'labels' => $labels,
            'primary' => $primary,
            'variability' => $variability,
            'suggested' => $suggested,
            'suggestedName' => self::METHOD_NAMES[$suggested],
            'reason' => $reason,
        ];
    }

    /**
     * The Formula dropdown (aligned to the client's PDF): each formula's
     * next-month forecast, the demand profile, the automatic choice, the
     * hand choice (if any) and the profile rules.
     */
    public function methodComparison(Product $product): array
    {
        $history = $this->history($product, 'month');
        $units = array_map(fn (array $row) => (float) $row['unitsSold'], $history['rows']);
        $dates = array_column($history['rows'], 'periodDate');
        $next = (string) $history['nextPeriod'];
        $n = count($units);
        $similar = $this->similarForecast($product);
        $profile = self::demandProfile($units, $dates, $similar !== null);
        $fallback = $this->noSalesFallback($units, $dates);
        $rows = [];
        foreach (['average', 'wma', 'regression', 'seasonal'] as $key) {
            $available = $n >= 1 && ($key !== 'seasonal' || $n >= 12);
            $nextValue = $available ? $this->methodForecast($key, $units, $dates, $next) : null;
            // Same number the formula gives when picked (no-sales steps for the recent-month formulas).
            $step = $available && in_array($key, self::RECENT_METHODS, true) ? $fallback : null;
            if ($step !== null) {
                $nextValue = $step['forecast'];
            }
            $rows[] = [
                'key' => $key,
                'name' => self::METHOD_NAMES[$key],
                'available' => $available,
                'reason' => $available ? null : ($key === 'seasonal' ? 'Needs 12 or more months of sales' : 'No sales yet'),
                'nextForecast' => $nextValue === null ? null : round(max(0, $nextValue), 1),
                'step' => $step['step'] ?? null,
            ];
        }
        $rows[] = [
            'key' => 'similar', 'name' => self::METHOD_NAMES['similar'],
            'available' => $n < 3,
            'reason' => $n < 3 ? null : 'For new products (under 3 months of sales)',
            'nextForecast' => $similar['forecast'] ?? null,
        ];
        $hand = in_array($product->forecast_method, self::HAND_METHODS, true) ? $product->forecast_method : null;
        $inUse = $history['dataPoints'] > 0 || $similar !== null ? $this->monthMethod($product, $history) : null;

        return [
            'productId' => $product->code,
            'nextPeriod' => $next,
            'dataPoints' => $n,
            'trendMonths' => self::TREND_MONTHS,
            'methods' => $rows,
            // 'auto' = no hand choice (automatic from the profile when autoOn).
            'chosen' => $hand ?? 'auto',
            'autoOn' => self::autoProfileOn(),
            'inUse' => $inUse['method'] ?? 'wma',
            'inUseName' => self::METHOD_NAMES[$inUse['method'] ?? 'wma'],
            'inUseForecast' => $inUse['forecast'] ?? ($n ? (float) $history['nextForecast'] : null),
            'profile' => $profile,
            'rules' => self::profileRuleLines(),
            // The no-sales step of the formula in use (null for average / seasonal / similar).
            'fallback' => $inUse['fallback'] ?? null,
            'similar' => $similar,
            'similarFactorPct' => $product->similar_factor_pct !== null ? (float) $product->similar_factor_pct : null,
        ];
    }
}
