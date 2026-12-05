<?php

namespace App\Http\Controllers;

use App\Models\Product;
use App\Services\SalesForecastService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class ForecastController extends Controller
{
    public function __construct(private readonly SalesForecastService $forecaster)
    {
    }

    /**
     * GET /api/forecasts/history?product={code}&periodType=month
     *
     * Stock-out sales per completed period with WMA weights, past WMA
     * forecasts and variances — shown before a forecast is computed.
     */
    public function history(Request $request): JsonResponse
    {
        $data = $request->validate([
            'product' => ['required', 'string'],
            'periodType' => ['sometimes', 'in:week,month,year'],
        ]);

        $product = Product::where('code', $data['product'])->firstOrFail();

        return response()->json($this->forecaster->history($product, $data['periodType'] ?? 'month'));
    }

    /** POST /api/forecasts */
    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'productId' => ['required', 'string', Rule::exists('products', 'code')->whereNull('deleted_at')],
            'periodType' => ['sometimes', 'in:week,month,year'],
        ]);

        $product = Product::where('code', $data['productId'])->firstOrFail();

        return response()->json($this->forecaster->forecast(
            $product,
            $data['periodType'] ?? 'month'
        ));
    }

    /**
     * GET /api/forecasts/methods?product={code} — Phase 9 (2026-12-04):
     * the methods compared (average error, next forecast, most accurate),
     * the demand profile and suggested method, the chosen method, the
     * no-sales fallback and the similar product.
     */
    public function methods(Request $request): JsonResponse
    {
        $data = $request->validate(['product' => ['required', 'string']]);
        $product = Product::query()->withoutPhoto()->where('code', $data['product'])->firstOrFail();

        return response()->json($this->forecaster->methodComparison($product));
    }

    /**
     * PUT /api/forecasts/methods/{code} — choose the product's forecast method
     * (Admin / Super Admin). method "auto" clears the choice: the demand profile
     * decides (2026-12-05). Any other method is a hand choice and always wins.
     */
    public function saveMethod(Request $request, string $code): JsonResponse
    {
        if (! Product::hasForecastColumns()) {
            abort(503, 'Run the latest database update first (php artisan migrate).');
        }
        $data = $request->validate([
            'method' => ['required', Rule::in(SalesForecastService::METHODS)],
            'similarProductId' => ['nullable', 'required_if:method,similar', 'string', Rule::exists('products', 'code')->whereNull('deleted_at')],
            'similarFactorPct' => ['nullable', 'numeric', 'min:1', 'max:1000'],
        ]);
        $product = Product::query()->withoutPhoto()->where('code', $code)->firstOrFail();
        $similar = ! empty($data['similarProductId']) ? Product::query()->withoutPhoto()->where('code', $data['similarProductId'])->first() : null;
        if ($similar !== null && $similar->id === $product->id) {
            throw \Illuminate\Validation\ValidationException::withMessages(['similarProductId' => 'Choose a different product to borrow from.']);
        }
        if ($data['method'] === 'seasonal' && $this->forecaster->history($product, 'month')['dataPoints'] < 12) {
            throw \Illuminate\Validation\ValidationException::withMessages(['method' => 'The Seasonality Index needs 12 or more months of sales.']);
        }

        $product->forceFill([
            // 2026-12-05: 'auto' clears the hand choice (the profile decides); any other formula is a hand choice and always wins.
            'forecast_method' => $data['method'] === 'auto' ? null : $data['method'],
            'similar_product_id' => $data['method'] === 'similar' ? $similar?->id : $product->similar_product_id,
            'similar_factor_pct' => $data['method'] === 'similar' ? ($data['similarFactorPct'] ?? 100) : $product->similar_factor_pct,
        ])->save();

        \App\Models\ActivityLog::record('forecast.method', "Forecast method for {$product->name}: ".SalesForecastService::METHOD_NAMES[$data['method']]
            .($data['method'] === 'similar' && $similar ? " ({$similar->name} × ".($data['similarFactorPct'] ?? 100).'%)' : ''), 'chart', [
            'productId' => $product->code,
            'method' => $data['method'],
        ]);

        return response()->json($this->forecaster->methodComparison($product->fresh()));
    }
}
