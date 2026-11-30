<?php

namespace App\Http\Controllers;

use App\Models\ActivityLog;
use App\Models\PastSale;
use App\Models\Product;
use App\Services\SalesForecastService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * PastSalesController — /api/past-sales
 *
 * Sales from before the product's Stock Control records begin, used as extra
 * forecasting history. Two ways in: a grid for one product (per MONTH or per
 * WEEK), or an Excel import of monthly sales for many products (the browser
 * reads the sheet and sends rows here; this controller matches products and
 * validates every row). Monthly rows feed the month/year forecasts, weekly
 * rows feed the weekly forecast.
 */
class PastSalesController extends Controller
{
    private const MONTH_PATTERN = '/^\d{4}-(0[1-9]|1[0-2])$/';

    private const WEEK_PATTERN = '/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/';

    private const MAX_UNITS = '4294967295';

    private const MAX_MANUAL_UNITS = '9999';

    private const UNITS_SCALE = 11;

    public function __construct(private readonly SalesForecastService $forecasts) {}

    /** GET /api/past-sales?product={code}&periodType=month|week (month by default) */
    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'product'    => ['required', 'string'],
            'periodType' => ['nullable', Rule::in(['month', 'week'])],
        ]);
        $product = Product::withTrashed()->where('code', $data['product'])->firstOrFail();

        if (($data['periodType'] ?? 'month') === 'week') {
            $cutoff = $this->forecasts->weeklyPastSalesCutoff($product);
            $monthCutoff = $this->forecasts->pastSalesCutoff($product);
            $rows = PastSale::where('product_id', $product->id)
                ->where('period_type', 'week')
                ->orderBy('period_date')
                ->get()
                ->map(fn (PastSale $sale) => [
                    'week'      => $sale->period_date->toDateString(),
                    'unitsSold' => (float) $sale->units_sold,
                    'source'    => $sale->source,
                    'used'      => $sale->period_date->lt($cutoff),
                ]);
            $monthlyRows = PastSale::where('product_id', $product->id)
                ->where('period_type', 'month')
                ->whereDate('period_date', '<', $monthCutoff->toDateString())
                ->get(['period_date', 'units_sold'])
                ->mapWithKeys(fn (PastSale $sale) => [
                    $sale->period_date->format('Y-m') => (float) $sale->units_sold,
                ]);
            $fromWeeks = collect($this->weeklyMonthTotals($product, $cutoff))
                ->map(fn (array $info, string $month) => ['month' => $month] + $info)
                ->values();

            return response()->json([
                'periodType'     => 'week',
                'productId'      => $product->code,
                'productName'    => $product->name,
                'cutoff'         => $cutoff->toDateString(),   // Monday of the first week NOT allowed
                'monthCutoff'    => $monthCutoff->format('Y-m'),
                'recordingStart' => $this->forecasts->firstMovementDate($product)?->toDateString(),
                'rows'           => $rows,
                'monthlyRows'    => $monthlyRows,
                'fromWeeks'      => $fromWeeks,
                // Read-only: units sold (Stock Out) in each locked week, so the
                // grid can show them instead of only "From Stock Control".
                'stockSales'     => $this->stockSales($product, $cutoff, 'week'),
                'monthStockSales' => $this->stockSales($product, $monthCutoff, 'month'),
            ]);
        }

        $cutoff = $this->forecasts->pastSalesCutoff($product);

        $rows = PastSale::where('product_id', $product->id)
            ->where('period_type', 'month')
            ->orderBy('period_date')
            ->get()
            ->map(fn (PastSale $sale) => [
                'month'     => $sale->period_date->format('Y-m'),
                'unitsSold' => (float) $sale->units_sold,
                'source'    => $sale->source,
                'used'      => $sale->period_date->lt($cutoff),
            ]);

        // Month totals worked out from the WEEKLY entries, so the month grid
        // can show them: used automatically when a month has no monthly entry
        // and all its weeks are entered; otherwise shown as a check/warning.
        $weekCutoff = $this->forecasts->weeklyPastSalesCutoff($product);
        $typedMonths = $rows->pluck('month')->all();
        $fromWeeks = collect($this->weeklyMonthTotals($product, $weekCutoff))
            ->map(fn (array $info, string $month) => [
                'month'        => $month,
                'unitsSold'    => $info['unitsSold'],
                'weeksEntered' => $info['weeksEntered'],
                'weeksNeeded'  => $info['weeksNeeded'],
                'complete'     => $info['complete'],
                // Counts in the forecast only when no monthly entry exists for it.
                'used'         => $info['complete'] && $month < $cutoff->format('Y-m') && ! in_array($month, $typedMonths, true),
            ])
            ->values();

        return response()->json([
            'periodType'     => 'month',
            'productId'      => $product->code,
            'productName'    => $product->name,
            'cutoff'         => $cutoff->format('Y-m'),
            'recordingStart' => $this->forecasts->recordingStart($product)?->format('Y-m'),
            // The exact day of the first Stock Control entry (e.g. 2026-10-24).
            'firstEntryDate' => $this->forecasts->firstMovementDate($product)?->toDateString(),
            'rows'           => $rows,
            'fromWeeks'      => $fromWeeks,
            // Read-only: units sold (Stock Out) in each locked month.
            'stockSales'     => $this->stockSales($product, $cutoff, 'month'),
        ]);
    }

    /**
     * Weekly past sales prorated into calendar months, keyed by YYYY-MM.
     *
     * @return array<string, array{unitsSold: int|float, weeksEntered: int, weeksNeeded: int, complete: bool}>
     */
    private function weeklyMonthTotals(Product $product, Carbon $cutoff): array
    {
        $weeks = PastSale::where('product_id', $product->id)
            ->where('period_type', 'week')
            ->get(['period_date', 'units_sold'])
            ->filter(fn (PastSale $sale) => $sale->period_date->lt($cutoff))
            ->mapWithKeys(fn (PastSale $sale) => [
                $sale->period_date->toDateString() => (float) $sale->units_sold,
            ])
            ->all();

        return collect($this->forecasts->monthsFromWeeks($weeks))
            ->mapWithKeys(fn (array $info, string $month) => [
                substr($month, 0, 7) => $info,
            ])
            ->all();
    }

    /**
     * Units sold (Stock Out, not corrections) per week or month, from the
     * cutoff on — the periods the grid shows as "From Stock Control"
     * (2026-11-08). Display only; the forecast reads the same Stock Out rows.
     * Keys: '2026-10-19' (week, its Monday) or '2026-10' (month).
     *
     * @return array<string, int>
     */
    private function stockSales(Product $product, Carbon $cutoff, string $periodType): array
    {
        $totals = [];
        \App\Models\StockMovement::query()
            ->where('product_id', $product->id)
            ->where('movement_type', 'out')
            ->where('is_adjustment', false)
            ->where('movement_date', '>=', $cutoff->toDateString())
            ->get(['qty', 'movement_date'])
            ->each(function ($movement) use (&$totals, $periodType): void {
                $start = $this->forecasts->periodStart(Carbon::parse($movement->movement_date), $periodType);
                $key = $periodType === 'week' ? $start->toDateString() : $start->format('Y-m');
                $totals[$key] = ($totals[$key] ?? 0) + (int) $movement->qty;
            });

        return $totals;
    }

    /**
     * PUT /api/past-sales — save the month grid (or, with periodType=week,
     * the week grid) for one product. A null/blank unitsSold removes it.
     */
    public function save(Request $request): JsonResponse
    {
        if ($request->input('periodType') === 'week') {
            return $this->saveWeeks($request);
        }

        $data = $request->validate([
            'productId'           => ['required', 'string', Rule::exists('products', 'code')->whereNull('deleted_at')],
            'records'             => ['required', 'array', 'max:120'],
            'records.*.month'     => ['required', 'string', 'distinct', 'regex:'.self::MONTH_PATTERN],
            'records.*.unitsSold' => ['nullable', 'numeric', 'decimal:0,'.self::UNITS_SCALE, 'min:0', 'max:'.self::MAX_MANUAL_UNITS],
        ]);

        $product = Product::where('code', $data['productId'])->firstOrFail();
        $cutoff = $this->forecasts->pastSalesCutoff($product);

        foreach ($data['records'] as $index => $record) {
            if ($record['unitsSold'] !== null && ! Carbon::parse($record['month'].'-01')->lt($cutoff)) {
                throw ValidationException::withMessages([
                    "records.{$index}.month" => "Past sales can only be entered for months before {$cutoff->format('M Y')} — from then on, sales come from Stock Control.",
                ]);
            }
        }

        DB::transaction(function () use ($data, $product): void {
            $now = now();
            foreach ($data['records'] as $record) {
                $date = $record['month'].'-01';
                if ($record['unitsSold'] === null) {
                    PastSale::where('product_id', $product->id)->where('period_type', 'month')->whereDate('period_date', $date)->delete();
                    continue;
                }
                DB::table('past_sales')->upsert(
                    [[
                        'product_id'  => $product->id,
                        'period_type' => 'month',
                        'period_date' => $date,
                        'units_sold'  => $record['unitsSold'],
                        'source'      => 'manual',
                        'created_at'  => $now,
                        'updated_at'  => $now,
                    ]],
                    ['product_id', 'period_type', 'period_date'],
                    ['units_sold', 'source', 'updated_at']
                );
            }
        });

        ActivityLog::record('pastsales.save', "Updated past monthly sales — {$product->name}", 'boxes', ['product' => $product->name]);

        return $this->index(new Request(['product' => $product->code]));
    }

    /** The week grid: records = [{ week: 'YYYY-MM-DD' (a Monday), unitsSold }]. */
    private function saveWeeks(Request $request): JsonResponse
    {
        $data = $request->validate([
            'productId'           => ['required', 'string', Rule::exists('products', 'code')->whereNull('deleted_at')],
            'periodType'          => ['required', Rule::in(['week'])],
            'records'             => ['required', 'array', 'max:260'],
            'records.*.week'      => ['required', 'string', 'distinct', 'regex:'.self::WEEK_PATTERN],
            'records.*.unitsSold' => ['nullable', 'numeric', 'decimal:0,'.self::UNITS_SCALE, 'min:0', 'max:'.self::MAX_MANUAL_UNITS],
        ]);

        $product = Product::where('code', $data['productId'])->firstOrFail();
        $cutoff = $this->forecasts->weeklyPastSalesCutoff($product);

        foreach ($data['records'] as $index => $record) {
            $week = Carbon::parse($record['week']);
            if (! $week->isMonday()) {
                throw ValidationException::withMessages([
                    "records.{$index}.week" => 'A week must start on a Monday.',
                ]);
            }
            if ($record['unitsSold'] !== null && ! $week->lt($cutoff)) {
                throw ValidationException::withMessages([
                    "records.{$index}.week" => 'Past sales can only be entered for weeks before the week of '.$cutoff->format('M j, Y').' — from then on, sales come from Stock Control.',
                ]);
            }
        }

        DB::transaction(function () use ($data, $product): void {
            $now = now();
            foreach ($data['records'] as $record) {
                $date = Carbon::parse($record['week'])->toDateString();
                if ($record['unitsSold'] === null) {
                    PastSale::where('product_id', $product->id)->where('period_type', 'week')->whereDate('period_date', $date)->delete();
                    continue;
                }
                DB::table('past_sales')->upsert(
                    [[
                        'product_id'  => $product->id,
                        'period_type' => 'week',
                        'period_date' => $date,
                        'units_sold'  => $record['unitsSold'],
                        'source'      => 'manual',
                        'created_at'  => $now,
                        'updated_at'  => $now,
                    ]],
                    ['product_id', 'period_type', 'period_date'],
                    ['units_sold', 'source', 'updated_at']
                );
            }
        });

        ActivityLog::record('pastsales.save', "Updated past weekly sales — {$product->name}", 'boxes', ['product' => $product->name, 'periodType' => 'week']);

        return $this->index(new Request(['product' => $product->code, 'periodType' => 'week']));
    }

    /**
     * POST /api/past-sales/import
     *
     * rows: [{ row, productId?, productName?, month: 'YYYY-MM', unitsSold }]
     * commit=false → preview only; commit=true → save the ready rows.
     * Rows for the same product and month are added together, so a sheet of
     * individual sales (one row per sale) becomes monthly totals.
     */
    public function import(Request $request): JsonResponse
    {
        $data = $request->validate([
            'rows'   => ['required', 'array', 'min:1', 'max:60000'],
            'commit' => ['sometimes', 'boolean'],
        ]);

        $products = Product::query()->get(['id', 'code', 'name']);
        $byCode = $products->keyBy(fn (Product $p) => mb_strtolower(trim($p->code)));
        $byName = $products->groupBy(fn (Product $p) => mb_strtolower(trim($p->name)));

        $cutoffs = [];
        $cutoffFor = function (Product $product) use (&$cutoffs): Carbon {
            return $cutoffs[$product->id] ??= $this->forecasts->pastSalesCutoff($product);
        };

        $issues = [];
        $ready = [];
        $issue = function (array $row, string $type, string $message) use (&$issues): void {
            $issues[] = [
                'row'     => $row['row'] ?? null,
                'product' => $row['productId'] ?? $row['productName'] ?? '',
                'month'   => $row['month'] ?? '',
                'type'    => $type,
                'message' => $message,
            ];
        };

        foreach ($data['rows'] as $row) {
            if (! is_array($row)) {
                $issue([], 'error', 'Row must be an object.');
                continue;
            }

            $code = mb_strtolower(trim((string) ($row['productId'] ?? '')));
            $name = mb_strtolower(trim((string) ($row['productName'] ?? '')));
            $product = $code !== '' ? $byCode->get($code) : null;
            if (! $product && $name !== '') {
                $matches = $byName->get($name);
                if ($matches && $matches->count() > 1) {
                    $issue($row, 'error', 'More than one product has this name — use the Product ID instead.');
                    continue;
                }
                $product = $matches?->first();
            }
            if (! $product) {
                $issue($row, 'error', $code === '' && $name === '' ? 'Missing product.' : 'Product not found in the system.');
                continue;
            }

            $month = (string) ($row['month'] ?? '');
            if (! preg_match(self::MONTH_PATTERN, $month)) {
                $issue($row, 'error', 'Month could not be read.');
                continue;
            }

            $units = $row['unitsSold'] ?? null;
            if ($units === null || $units === '') {
                continue; // blank cell — nothing sold recorded, skip quietly
            }
            $units = $this->normalizeUnits($units);
            if ($units === null) {
                $issue($row, 'error', 'Units sold must be from 0 to 4,294,967,295 with no more than 11 decimal places.');
                continue;
            }

            $date = Carbon::parse($month.'-01');
            if (! $date->lt(\App\Services\SalesForecastService::shopNow()->startOfMonth())) {
                $issue($row, 'skipped', 'This month is not finished yet.');
                continue;
            }
            $cutoff = $cutoffFor($product);
            if (! $date->lt($cutoff)) {
                $issue($row, 'skipped', "Already recorded in Stock Control from {$cutoff->format('M Y')}.");
                continue;
            }

            $key = $product->id.'|'.$month;
            $ready[$key] ??= ['productId' => $product->id, 'code' => $product->code, 'name' => $product->name, 'month' => $month, 'unitsSold' => '0', 'rows' => 0];
            $totalUnits = $this->addUnits($ready[$key]['unitsSold'], $units);
            if ($totalUnits === null) {
                $issue($row, 'error', 'Combined units sold exceed the database limit.');
                continue;
            }

            $ready[$key]['unitsSold'] = $totalUnits;
            $ready[$key]['rows']++;
        }

        $saved = 0;
        if ($request->boolean('commit') && $ready) {
            DB::transaction(function () use ($ready, &$saved): void {
                $now = now();
                foreach (array_chunk(array_values($ready), 500) as $chunk) {
                    DB::table('past_sales')->upsert(
                        array_map(fn (array $r) => [
                            'product_id'  => $r['productId'],
                            'period_type' => 'month',
                            'period_date' => $r['month'].'-01',
                            'units_sold'  => $r['unitsSold'],
                            'source'      => 'import',
                            'created_at'  => $now,
                            'updated_at'  => $now,
                        ], $chunk),
                        ['product_id', 'period_type', 'period_date'],
                        ['units_sold', 'source', 'updated_at']
                    );
                    $saved += count($chunk);
                }
            });
            ActivityLog::record('pastsales.import', "Imported {$saved} months of past sales from Excel", 'boxes', ['months' => $saved]);
        }

        $readyList = array_values($ready);
        usort($readyList, fn ($a, $b) => [$a['name'], $a['month']] <=> [$b['name'], $b['month']]);
        $errors = count(array_filter($issues, fn ($i) => $i['type'] === 'error'));

        return response()->json([
            'committed' => $request->boolean('commit'),
            'saved'     => $saved,
            'summary'   => [
                'rowsRead'     => count($data['rows']),
                'readyMonths'  => count($readyList),
                'products'     => count(array_unique(array_column($readyList, 'productId'))),
                'totalUnits'   => array_sum(array_map('floatval', array_column($readyList, 'unitsSold'))),
                'errors'       => $errors,
                'skipped'      => count($issues) - $errors,
            ],
            'ready'     => array_map(fn ($r) => [
                'productId' => $r['code'],
                'product'   => $r['name'],
                'month'     => $r['month'],
                'unitsSold' => (float) $r['unitsSold'],
                'rows'      => $r['rows'],
            ], array_slice($readyList, 0, 300)),
            'issues'    => array_slice($issues, 0, 500),
        ]);
    }

    private function normalizeUnits(mixed $units): ?string
    {
        if (! is_numeric($units) || ! is_finite((float) $units) || (float) $units < 0) {
            return null;
        }

        $value = trim((string) $units);
        if (str_contains(strtolower($value), 'e')) {
            $value = $this->expandScientificNotation($value);
            if ($value === null) {
                return null;
            }
        }
        if (! preg_match('/^\d+(?:\.\d{1,11})?$/D', $value)) {
            return null;
        }

        [$whole, $fraction] = array_pad(explode('.', $value, 2), 2, '');
        $whole = ltrim($whole, '0') ?: '0';
        $fraction = rtrim($fraction, '0');
        $maxWhole = self::MAX_UNITS;
        if (strlen($whole) > strlen($maxWhole)
            || (strlen($whole) === strlen($maxWhole) && strcmp($whole, $maxWhole) > 0)
            || ($whole === $maxWhole && $fraction !== '')) {
            return null;
        }

        return $fraction === '' ? $whole : $whole.'.'.$fraction;
    }

    private function expandScientificNotation(string $value): ?string
    {
        if (! preg_match('/^(\d+)(?:\.(\d*))?[eE]([+-]?\d+)$/D', $value, $matches)) {
            return null;
        }

        $exponent = (int) $matches[3];
        if (abs($exponent) > 20) {
            return null;
        }

        $digits = $matches[1].($matches[2] ?? '');
        $decimalPosition = strlen($matches[1]) + $exponent;
        if ($decimalPosition <= 0) {
            return '0.'.str_repeat('0', -$decimalPosition).$digits;
        }
        if ($decimalPosition >= strlen($digits)) {
            return $digits.str_repeat('0', $decimalPosition - strlen($digits));
        }

        return substr($digits, 0, $decimalPosition).'.'.substr($digits, $decimalPosition);
    }

    private function addUnits(string $left, string $right): ?string
    {
        $leftParts = array_pad(explode('.', $left, 2), 2, '');
        $rightParts = array_pad(explode('.', $right, 2), 2, '');
        $scale = str_repeat('0', self::UNITS_SCALE);
        $leftScaled = ltrim($leftParts[0].str_pad($leftParts[1], self::UNITS_SCALE, '0'), '0') ?: '0';
        $rightScaled = ltrim($rightParts[0].str_pad($rightParts[1], self::UNITS_SCALE, '0'), '0') ?: '0';
        $sum = $this->addUnsignedIntegers($leftScaled, $rightScaled);
        $maxScaled = self::MAX_UNITS.$scale;

        if (strlen($sum) > strlen($maxScaled)
            || (strlen($sum) === strlen($maxScaled) && strcmp($sum, $maxScaled) > 0)) {
            return null;
        }

        $sum = str_pad($sum, self::UNITS_SCALE + 1, '0', STR_PAD_LEFT);
        $whole = substr($sum, 0, -self::UNITS_SCALE);
        $fraction = rtrim(substr($sum, -self::UNITS_SCALE), '0');

        return $fraction === '' ? ($whole ?: '0') : ($whole ?: '0').'.'.$fraction;
    }

    private function addUnsignedIntegers(string $left, string $right): string
    {
        $leftIndex = strlen($left) - 1;
        $rightIndex = strlen($right) - 1;
        $carry = 0;
        $sum = '';

        while ($leftIndex >= 0 || $rightIndex >= 0 || $carry > 0) {
            $digit = $carry
                + ($leftIndex >= 0 ? (int) $left[$leftIndex--] : 0)
                + ($rightIndex >= 0 ? (int) $right[$rightIndex--] : 0);
            $sum = (string) ($digit % 10).$sum;
            $carry = intdiv($digit, 10);
        }

        return ltrim($sum, '0') ?: '0';
    }
}
