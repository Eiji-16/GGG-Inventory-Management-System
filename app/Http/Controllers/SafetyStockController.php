<?php

namespace App\Http\Controllers;

use App\Models\Product;
use App\Services\ReorderPointService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;

/**
 * Safety stock policy (Settings → Advanced Options, Super Admin).
 *
 * The policy is: safety stock, an optional lead-time override for products
 * that ship slower or faster than their supplier's usual lead time, and the
 * status points (Automatic, or Manual Low/Critical values).
 * Each row also returns the reorder point those values produce, and (2026-12-04)
 * the maximum stock level for Overstock: Formula, or a typed Manual maximum,
 * with optional typed days between purchases. Ordering and
 * holding costs are saved from the EOQ Calculator instead (see
 * saveEoqCosts) and are never changed by saving the policy.
 */
class SafetyStockController extends Controller
{
    public function index(ReorderPointService $reorderPoints): JsonResponse
    {
        $products = Product::with(['safetyStock', 'supplier'])->withoutPhoto()->orderBy('name')->get();
        // Speed: every product's annual demand in one query.
        $reorderPoints->preload($products);
        // Used when neither the policy nor the supplier has a lead time (2026-11-11).
        $defaultLeadTime = \App\Models\AppSetting::defaultLeadTimeDays();

        return response()->json($products->map(function (Product $product) use ($reorderPoints, $defaultLeadTime) {
            $policy = $product->safetyStock;
            $hasPolicy = $policy !== null;
            // Maximum stock level and days between purchases (2026-12-04, Overstock).
            $maximum = $reorderPoints->maximumLevel($product);
            $defaultCycle = $reorderPoints->defaultOrderCycle($product);
            // One place for computations (2026-12-04, Phase 5): the Low and
            // Critical levels that decide the status, worked out here only.
            $points = $reorderPoints->statusPoints($product);

            return [
                'productId' => $product->code,
                'productName' => $product->name,
                'category' => $product->category,
                'brand' => $product->brand,
                'model' => $product->model,
                'safetyStock' => $policy?->safety_stock ?? ReorderPointService::DEFAULT_SAFETY_STOCK,
                'leadTimeDays' => $policy?->lead_time_days,
                'supplierName' => $product->supplier?->name,
                'supplierLeadTimeDays' => $product->supplier?->lead_time_days,
                'defaultLeadTimeDays' => $defaultLeadTime,
                'demandFromHistory' => $reorderPoints->annualDemand($product),
                'reorderPoint' => $reorderPoints->forProduct($product),
                'statusMode' => $policy?->status_mode ?? ($hasPolicy ? 'auto' : 'manual'),
                'lowPoint' => $hasPolicy ? $policy->low_point : ReorderPointService::DEFAULT_LOW_POINT,
                'criticalPoint' => $hasPolicy ? $policy->critical_point : ReorderPointService::DEFAULT_CRITICAL_POINT,
                'orderingCost' => self::canSeeEoqCosts() ? $policy?->ordering_cost : null,
                'holdingCost' => self::canSeeEoqCosts() ? $policy?->holding_cost : null,
                'configured' => $hasPolicy,
                // Maximum: 'formula' (maxPoint null) or 'manual' (the typed maxPoint).
                'maxMode' => $maximum['mode'],
                'maxPoint' => $policy?->max_point,
                'maximumLevel' => $maximum['level'],
                // 2026-12-08: daily sales behind the maximum (next month's forecast ÷ days, else the 12-month average).
                'maximumDailyDemand' => round($reorderPoints->maximumDemand($product)['daily'], 4),
                'maximumDemandSource' => $reorderPoints->maximumDemand($product)['source'],
                // Typed days between purchases (null = use the default below).
                'orderCycleDays' => $policy?->order_cycle_days,
                'orderCycleDefaultDays' => $defaultCycle['days'],
                'orderCycleDefaultSource' => $defaultCycle['source'],
                // The levels every screen uses for the status (Phase 5):
                // Formula = reorder point / safety stock, Manual = typed,
                // no policy yet = 10 / 5. Screens show these as they are.
                'effectiveStatusMode' => $points['mode'],
                'effectiveLowPoint' => $points['low'],
                'effectiveCriticalPoint' => $points['critical'],
                // Phase 8 (2026-12-04): Typed / Calculated / Days. safetyStock above
                // stays the typed number; effectiveSafetyStock is what the formulas use.
                'safetyMode' => $policy?->safety_mode ?? 'typed',
                'safetyDays' => $policy?->safety_days !== null ? (float) $policy->safety_days : null,
                'effectiveSafetyStock' => $reorderPoints->safetyStock($product),
                'calculatedSafety' => $reorderPoints->calculatedSafetyStock($product),
                'serviceLevel' => $reorderPoints->currentServiceLevel(),
            ];
        }));
    }

    /** PUT /api/safety-stock — safety stock and lead-time override only. */
    public function update(Request $request, ReorderPointService $reorderPoints): JsonResponse
    {
        $data = $request->validate([
            'policies' => ['required', 'array'],
            'policies.*.productId' => ['required', 'string', 'distinct', Rule::exists('products', 'code')->whereNull('deleted_at')],
            'policies.*.safetyStock' => ['required', 'integer', 'min:0', 'max:1000000'],
            'policies.*.leadTimeDays' => ['nullable', 'integer', 'min:0', 'max:365'],
            'policies.*.statusMode' => ['sometimes', Rule::in(['auto', 'manual'])],
            'policies.*.lowPoint' => ['nullable', 'integer', 'min:0', 'max:1000000', 'required_if:policies.*.statusMode,manual'],
            'policies.*.criticalPoint' => ['nullable', 'integer', 'min:0', 'max:1000000', 'required_if:policies.*.statusMode,manual'],
            // Overstock (2026-12-04). Sent only by the new Settings screen;
            // left out = keep the saved values.
            'policies.*.maxMode' => ['sometimes', Rule::in(['formula', 'manual'])],
            'policies.*.maxPoint' => ['nullable', 'integer', 'min:1', 'max:1000000', 'required_if:policies.*.maxMode,manual'],
            'policies.*.orderCycleDays' => ['sometimes', 'nullable', 'integer', 'min:1', 'max:365'],
            // Phase 8 (2026-12-04). Left out = keep the saved values.
            'policies.*.safetyMode' => ['sometimes', Rule::in(['typed', 'calculated', 'days'])],
            'policies.*.safetyDays' => ['nullable', 'numeric', 'min:0.5', 'max:365', 'required_if:policies.*.safetyMode,days'],
            'serviceLevel' => ['sometimes', Rule::in(array_keys(ReorderPointService::SERVICE_LEVELS))],
        ]);
        foreach ($data['policies'] as $index => $policy) {
            if (($policy['statusMode'] ?? 'auto') === 'manual' && (int) $policy['criticalPoint'] > (int) $policy['lowPoint']) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    "policies.{$index}.criticalPoint" => 'The Critical point must be at or below the Low point.',
                ]);
            }
            // A typed maximum must be above the Low point (Manual status) —
            // otherwise a product could be Low and Overstock at once.
            if (($policy['maxMode'] ?? null) === 'manual' && ($policy['statusMode'] ?? 'auto') === 'manual'
                && (int) $policy['maxPoint'] <= (int) $policy['lowPoint']) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    "policies.{$index}.maxPoint" => 'The maximum must be above the Low point.',
                ]);
            }
        }

        // Status-point columns arrive with the 2026_10_24_000003 migration;
        // until it runs, save the rest instead of failing.
        $hasStatusPoints = Schema::hasColumn('safety_stock', 'status_mode');
        // max_point arrives with the 2026_12_04_000001 migration (same idea).
        $hasMaxPoint = Schema::hasColumn('safety_stock', 'max_point');
        // safety_mode / safety_days arrive with the 2026_12_04_000003 migration.
        $hasSafetyMode = Schema::hasColumn('safety_stock', 'safety_mode');
        if (array_key_exists('serviceLevel', $data)) {
            \App\Models\AppSetting::put('safety_service_level', (string) $data['serviceLevel']);
            $reorderPoints->forgetServiceLevel();
        }

        DB::transaction(function () use ($data, $hasStatusPoints, $hasMaxPoint, $hasSafetyMode): void {
            foreach ($data['policies'] as $policy) {
                if (! $hasStatusPoints) {
                    unset($policy['statusMode']);
                }
                $overstockValues = [];
                if ($hasMaxPoint && array_key_exists('maxMode', $policy)) {
                    $overstockValues['max_point'] = $policy['maxMode'] === 'manual' ? $policy['maxPoint'] : null;
                }
                if (array_key_exists('orderCycleDays', $policy)) {
                    $overstockValues['order_cycle_days'] = $policy['orderCycleDays'];
                }
                if ($hasSafetyMode && array_key_exists('safetyMode', $policy)) {
                    $overstockValues['safety_mode'] = $policy['safetyMode'];
                    $overstockValues['safety_days'] = $policy['safetyMode'] === 'days' ? $policy['safetyDays'] : null;
                }
                $product = Product::where('code', $policy['productId'])->firstOrFail();
                $product->safetyStock()->updateOrCreate(
                    ['product_id' => $product->id],
                    [
                        'safety_stock' => $policy['safetyStock'],
                        'lead_time_days' => $policy['leadTimeDays'] ?? null,
                    ] + (array_key_exists('statusMode', $policy) ? [
                        'status_mode' => $policy['statusMode'],
                        'low_point' => $policy['statusMode'] === 'manual' ? $policy['lowPoint'] : null,
                        'critical_point' => $policy['statusMode'] === 'manual' ? $policy['criticalPoint'] : null,
                    ] : []) + $overstockValues
                );
            }
        });

        return $this->index($reorderPoints);
    }

    /**
     * PUT /api/products/{code}/eoq-costs — save ordering and holding cost as
     * this product's defaults for the EOQ Calculator (Admin and above).
     */
    public function saveEoqCosts(Request $request, string $code): JsonResponse
    {
        $data = $request->validate([
            // Same limits as the calculator (2026-11-07).
            'orderingCost' => ['required', 'numeric', 'min:0.01', 'max:99999.99', 'decimal:0,2'],
            'holdingCost' => ['required', 'numeric', 'min:0.01', 'max:99999.99', 'decimal:0,2'],
        ]);
        $product = Product::with('safetyStock')->where('code', $code)->firstOrFail();
        // A product with no policy yet turns Low at 10 and Critical at 5.
        // Saving costs must not change that, so a new row keeps those same
        // levels (only the Super Admin changes them, in the Safety Stock Policy).
        $keepLevels = $product->safetyStock === null && Schema::hasColumn('safety_stock', 'status_mode')
            ? [
                'status_mode' => 'manual',
                'low_point' => ReorderPointService::DEFAULT_LOW_POINT,
                'critical_point' => ReorderPointService::DEFAULT_CRITICAL_POINT,
            ]
            : [];
        $product->safetyStock()->updateOrCreate(
            ['product_id' => $product->id],
            ['ordering_cost' => $data['orderingCost'], 'holding_cost' => $data['holdingCost']] + $keepLevels
        );
        $policy = $product->safetyStock()->first();

        return response()->json([
            'productId' => $product->code,
            'orderingCost' => $policy->ordering_cost,
            'holdingCost' => $policy->holding_cost,
        ]);
    }

    /**
     * Saved ordering / holding costs: Admin and Super Admin, or anyone whose
     * role has the calculator (Role Access "Economic Order Quantity" box) —
     * before 2026-11-10 a Staff member with the calculator saw them empty.
     */
    private static function canSeeEoqCosts(): bool
    {
        $user = auth()->user();

        return (bool) ($user?->isAdminOrAbove() || \App\Services\RoleAccessService::allows($user, 'calculator.use'));
    }
}
