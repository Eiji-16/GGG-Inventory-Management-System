<?php

namespace App\Http\Controllers;

use App\Models\AppSetting;
use App\Models\Product;
use App\Models\StockMovement;
use App\Services\ReorderPointService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Validation\ValidationException;

/**
 * Per-variant reorder point (2026-12-08, IT experts addition "give each size,
 * color or design its own stock"). No migration: each product's variant
 * settings are saved in app_settings "variant_policy.{code}" as JSON
 *   { "Black": {"safetyStock": 3, "lowPoint": null, "criticalPoint": null}, ... }
 *
 * Rules (empty = follow the product):
 *   stock      = Stock In − Stock Out of entries tagged with that variant
 *   share      = the variant's Stock Out in the last 12 months ÷ all Stock Out of
 *                the product's variants (no sales yet = equal shares)
 *   daily      = the product's daily sales (annual demand ÷ 365) × share
 *   safety     = typed, else the product's safety stock × share (rounded up)
 *   Low        = typed (with Critical), else safety + daily × lead time
 *   Critical   = typed (with Low), else safety
 *   status     = Out (≤ 0) / Critical / Low / Healthy, same rule as the product
 * The product's own status, Dashboard, bell and emails are unchanged.
 *
 * GET /api/variant-policies              → { "PRD-0001": { variants: [...] }, ... } (products with variants only)
 * PUT /api/variant-policies/{code}       → { variants: { "Black": {safetyStock, lowPoint, criticalPoint} } } (Super Admin)
 */
class VariantPolicyController extends Controller
{
    public const MAX_COUNT = 1_000_000;

    public function index(): JsonResponse
    {
        return response()->json($this->compute())->header('Cache-Control', 'no-store');
    }

    public function update(Request $request, string $code): JsonResponse
    {
        $product = Product::where('code', $code)->firstOrFail();
        $data = $request->validate([
            'variants' => ['present', 'array'],
            'variants.*.safetyStock' => ['nullable', 'integer', 'min:0', 'max:'.self::MAX_COUNT],
            'variants.*.lowPoint' => ['nullable', 'integer', 'min:0', 'max:'.self::MAX_COUNT],
            'variants.*.criticalPoint' => ['nullable', 'integer', 'min:0', 'max:'.self::MAX_COUNT],
        ]);

        $known = collect($this->variantNames($product))->keyBy(fn ($name) => mb_strtolower($name));
        $clean = [];
        foreach ($data['variants'] as $name => $values) {
            $key = mb_strtolower(trim((string) $name));
            if (! $known->has($key)) {
                throw ValidationException::withMessages(['variants' => "“{$name}” is not a variant of {$product->name}."]);
            }
            $entry = array_filter([
                'safetyStock' => $values['safetyStock'] ?? null,
                'lowPoint' => $values['lowPoint'] ?? null,
                'criticalPoint' => $values['criticalPoint'] ?? null,
            ], fn ($value) => $value !== null);
            if (isset($entry['lowPoint']) !== isset($entry['criticalPoint'])) {
                throw ValidationException::withMessages(['variants' => "{$known[$key]}: type both Low and Critical, or leave both empty."]);
            }
            if (isset($entry['lowPoint']) && $entry['lowPoint'] <= $entry['criticalPoint']) {
                throw ValidationException::withMessages(['variants' => "{$known[$key]}: Low must be above Critical."]);
            }
            if ($entry !== []) {
                $clean[$known[$key]] = array_map('intval', $entry);
            }
        }

        AppSetting::put($this->key($product), $clean === [] ? null : json_encode($clean));

        return response()->json($this->compute([$product->id])[$product->code] ?? ['variants' => []]);
    }

    private function key(Product $product): string
    {
        return 'variant_policy.'.$product->code;
    }

    /** Variant names of a product: its saved list + any name used on its stock entries (case-insensitive). */
    private function variantNames(Product $product, array $fromEntries = []): array
    {
        $names = collect((array) ($product->variants ?? []))
            ->merge($fromEntries ?: StockMovement::where('product_id', $product->id)
                ->whereNotNull('variant_name')->where('variant_name', '!=', '')
                ->distinct()->pluck('variant_name')->all())
            ->map(fn ($name) => trim((string) $name))
            ->filter()
            ->unique(fn ($name) => mb_strtolower($name))
            ->values();

        return $names->all();
    }

    /**
     * @param  int[]|null  $onlyIds  limit to these product ids
     * @return array<string, array{variants: array}>
     */
    private function compute(?array $onlyIds = null): array
    {
        // Stock and 12-month sales per product + variant, in two grouped queries.
        $entries = StockMovement::query()
            ->whereNotNull('variant_name')->where('variant_name', '!=', '')
            ->when($onlyIds, fn ($q) => $q->whereIn('product_id', $onlyIds))
            ->selectRaw("product_id, variant_name, SUM(CASE WHEN movement_type = 'in' THEN qty ELSE -qty END) as balance")
            ->groupBy('product_id', 'variant_name')
            ->get();
        $since = Carbon::now('Asia/Manila')->subMonths(12)->toDateString();
        $sold = StockMovement::query()
            ->whereNotNull('variant_name')->where('variant_name', '!=', '')
            ->where('movement_type', 'out')->where('is_adjustment', false)
            ->where('movement_date', '>=', $since)
            ->when($onlyIds, fn ($q) => $q->whereIn('product_id', $onlyIds))
            ->selectRaw('product_id, variant_name, SUM(qty) as sold')
            ->groupBy('product_id', 'variant_name')
            ->get();

        $byProduct = [];
        foreach ($entries as $row) {
            $key = mb_strtolower(trim($row->variant_name));
            $byProduct[$row->product_id][$key]['name'] ??= trim($row->variant_name);
            $byProduct[$row->product_id][$key]['stock'] = ($byProduct[$row->product_id][$key]['stock'] ?? 0) + (int) $row->balance;
        }
        foreach ($sold as $row) {
            $key = mb_strtolower(trim($row->variant_name));
            $byProduct[$row->product_id][$key]['name'] ??= trim($row->variant_name);
            $byProduct[$row->product_id][$key]['sold'] = ($byProduct[$row->product_id][$key]['sold'] ?? 0) + (int) $row->sold;
        }

        $products = Product::with(['supplier', 'safetyStock'])
            ->withoutPhoto()
            ->when($onlyIds, fn ($q) => $q->whereIn('id', $onlyIds))
            ->get()
            ->filter(fn ($p) => ! empty($p->variants) || isset($byProduct[$p->id]));
        if ($products->isEmpty()) {
            return [];
        }

        $points = app(ReorderPointService::class)->preload($products);
        $saved = AppSetting::query()
            ->whereIn('key', $products->map(fn ($p) => $this->key($p))->all())
            ->pluck('value', 'key');

        $result = [];
        foreach ($products as $product) {
            $rows = $byProduct[$product->id] ?? [];
            foreach ((array) ($product->variants ?? []) as $name) {
                $name = trim((string) $name);
                if ($name !== '') {
                    $rows[mb_strtolower($name)]['name'] ??= $name;
                }
            }
            if ($rows === []) {
                continue;
            }
            $policy = json_decode((string) ($saved[$this->key($product)] ?? ''), true);
            $policy = is_array($policy) ? array_change_key_case($policy, CASE_LOWER) : [];

            $totalSold = array_sum(array_map(fn ($r) => $r['sold'] ?? 0, $rows));
            $count = count($rows);
            $daily = $points->dailyDemand($product);
            $productSafety = $points->safetyStock($product);
            $lead = $points->leadTimeDays($product);

            $variants = [];
            foreach ($rows as $key => $row) {
                $share = $totalSold > 0 ? ($row['sold'] ?? 0) / $totalSold : 1 / $count;
                $typed = $policy[mb_strtolower($row['name'])] ?? $policy[$key] ?? [];
                $safetyTyped = isset($typed['safetyStock']);
                $safety = $safetyTyped ? (int) $typed['safetyStock'] : (int) ceil($productSafety * $share);
                $variantDaily = $daily * $share;
                $reorderPoint = $lead === null || $variantDaily <= 0 ? $safety : (int) ceil($safety + $variantDaily * $lead);
                $manual = isset($typed['lowPoint'], $typed['criticalPoint']);
                $low = $manual ? (int) $typed['lowPoint'] : $reorderPoint;
                $critical = $manual ? (int) $typed['criticalPoint'] : $safety;
                $stock = (int) ($row['stock'] ?? 0);
                $status = $stock <= 0 ? 'out' : ($stock <= $critical ? 'critical' : ($stock <= $low ? 'low' : 'healthy'));

                $variants[] = [
                    'name' => $row['name'],
                    'stock' => $stock,
                    'soldLast12Months' => (int) ($row['sold'] ?? 0),
                    'sharePct' => round($share * 100, 1),
                    'safetyStock' => $safety,
                    'safetyTyped' => $safetyTyped ? (int) $typed['safetyStock'] : null,
                    'reorderPoint' => $reorderPoint,
                    'statusMode' => $manual ? 'manual' : 'auto',
                    'lowPoint' => $low,
                    'criticalPoint' => $critical,
                    'lowTyped' => $manual ? (int) $typed['lowPoint'] : null,
                    'criticalTyped' => $manual ? (int) $typed['criticalPoint'] : null,
                    'status' => $status,
                ];
            }
            usort($variants, fn ($a, $b) => strcasecmp($a['name'], $b['name']));
            $result[$product->code] = ['variants' => $variants];
        }

        return $result;
    }
}
