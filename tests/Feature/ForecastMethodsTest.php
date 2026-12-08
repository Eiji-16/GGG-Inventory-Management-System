<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\StockMovement;
use App\Services\SalesForecastService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * Phase 9 (2026-12-04): forecast methods per product (Weighted Moving Average
 * stays the default; client's PDF approaches only since 2026-12-05), demand profile, the
 * no-sales fallback and a new product borrowing a similar product × %.
 */
class ForecastMethodsTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function product(string $code, array $sales = []): Product
    {
        $product = Product::create(['code' => $code, 'name' => "Product {$code}", 'stock_on_hand' => 40]);
        foreach ($sales as $date => $qty) {
            StockMovement::create([
                'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
                'is_adjustment' => false, 'qty' => $qty, 'remaining_stock' => 40, 'movement_date' => $date,
            ]);
        }

        return $product;
    }

    private function forecast(string $code): array
    {
        return $this->postJson('/api/forecasts', ['productId' => $code, 'periodType' => 'month'])->assertOk()->json();
    }

    public function test_the_formulas_match_hand_calculations(): void
    {
        $this->assertEqualsWithDelta(40, SalesForecastService::linearRegression([10, 20, 30]), 0.0001);
        $this->assertEqualsWithDelta(5, SalesForecastService::linearRegression([5, 5, 5]), 0.0001);

        // 12 months of 10 with December at 20 → December forecast 20.
        $units = array_merge(array_fill(0, 11, 10), [20]);
        $dates = array_map(fn ($m) => sprintf('2025-%02d-01', $m), range(1, 12));
        $this->assertEqualsWithDelta(20, SalesForecastService::seasonalIndexForecast($units, $dates, '2026-12-01'), 0.0001);
    }

    public function test_weighted_moving_average_stays_the_default_and_other_methods_can_be_chosen(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $this->product('PRD-F', ['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90]);

        $default = $this->forecast('PRD-F');
        $this->assertSame('wma', $default['method']);
        $this->assertEquals(70, $default['baseForecast']);                      // (30 + 120 + 270) ÷ 6

        // Exponential Smoothing is not one of the client's formulas (removed 2026-12-05).
        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'smoothing'])->assertUnprocessable();

        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'regression'])->assertOk()->assertJsonPath('chosen', 'regression');
        $trend = $this->forecast('PRD-F');
        $this->assertSame('regression', $trend['method']);
        $this->assertEquals(120, $trend['baseForecast']);                       // line 30, 60, 90 → 120

        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'seasonal'])->assertUnprocessable();   // needs 12+ months
        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'wma'])->assertOk();
        $this->assertEquals(70, $this->forecast('PRD-F')['baseForecast']);
        $this->assertDatabaseHas('activity_logs', ['action' => 'forecast.method']);
    }

    public function test_formula_list_profile_and_suggested_method(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $this->product('PRD-C', ['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90]);

        $data = $this->getJson('/api/forecasts/methods?product=PRD-C')->assertOk()->json();
        // Only the client's PDF approaches (+ the team's Weighted Moving Average):
        // average of all months, moving average, trend, seasonality index, similar product.
        $this->assertSame(['average', 'wma', 'regression', 'seasonal', 'similar'], array_column($data['methods'], 'key'));
        $this->assertArrayNotHasKey('mostAccurate', $data);
        $this->assertContains('trending_up', $data['profile']['labels']);
        $this->assertContains('jumpy', $data['profile']['labels']);             // variability 33.3%
        $this->assertEquals(33.3, $data['profile']['variability']);
        $this->assertSame('regression', $data['profile']['suggested']);          // trending → recent months (trend)
        $seasonal = collect($data['methods'])->firstWhere('key', 'seasonal');
        $this->assertFalse($seasonal['available']);
    }

    public function test_no_sales_in_the_last_three_months_uses_the_same_months_last_year(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $this->product('PRD-OLD', ['2025-09-10' => 10, '2025-10-10' => 20, '2025-11-10' => 30]);

        $result = $this->forecast('PRD-OLD');
        $this->assertEquals(23.3, $result['baseForecast']);                     // (10 + 40 + 90) ÷ 6
        $this->assertSame('No recent sales — used the same months from last year.', $result['fallback']['note']);
    }

    public function test_a_new_product_can_borrow_a_similar_products_forecast(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $this->product('PRD-11', ['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90]);   // forecast 70
        $this->product('PRD-12');                                                                   // no sales yet

        $saved = $this->putJson('/api/forecasts/methods/PRD-12', ['method' => 'similar', 'similarProductId' => 'PRD-11', 'similarFactorPct' => 120])
            ->assertOk()->json();
        $this->assertEquals(84, $saved['similar']['forecast']);

        $result = $this->forecast('PRD-12');
        $this->assertSame('similar', $result['method']);
        $this->assertEquals(84, $result['baseForecast']);                       // 70 × 120%

        $this->putJson('/api/forecasts/methods/PRD-12', ['method' => 'similar', 'similarProductId' => 'PRD-12'])->assertUnprocessable();
    }

    public function test_trend_uses_only_the_recent_months_and_an_old_smoothing_choice_falls_back(): void
    {
        // 8 months: 100 ×2 then 10, 20, 30, 40, 50, 60 → the line through the last 6 only → 70.
        $this->assertEqualsWithDelta(70, SalesForecastService::linearRegression([10, 20, 30, 40, 50, 60]), 0.0001);
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $p = $this->product('PRD-T', [
            '2026-03-10' => 100, '2026-04-10' => 100, '2026-05-10' => 10, '2026-06-10' => 20,
            '2026-07-10' => 30, '2026-08-10' => 40, '2026-09-10' => 50, '2026-10-10' => 60, '2026-11-10' => 70,
        ]);
        $this->putJson('/api/forecasts/methods/PRD-T', ['method' => 'regression'])->assertOk();
        $this->assertEquals(80, $this->forecast('PRD-T')['baseForecast']);       // last 6: 20…70 → 80

        // A product saved with Exponential Smoothing before 2026-12-05 uses the Weighted Moving Average now.
        $p->forceFill(['forecast_method' => 'smoothing'])->save();
        $this->assertSame('wma', $this->forecast('PRD-T')['method']);
    }

    /* ===== NO-SALES STEPS + EACH FORMULA ITS OWN NUMBER (2026-12-08, tech critic) ===== */

    private function forecastWith(Product $product, ?string $method): array
    {
        $product->forceFill(['forecast_method' => $method])->save();

        return app(SalesForecastService::class)->forecast($product->fresh(), 'month');
    }

    public function test_each_formula_gives_its_own_number_when_the_last_three_months_are_empty(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        // The Micrometer case: 17 units over 14 months, nothing since July.
        $p = $this->product('PRD-MIC', ['2025-10-10' => 2, '2025-11-10' => 3, '2026-02-10' => 2,
            '2026-04-10' => 4, '2026-06-10' => 4, '2026-07-10' => 2]);

        $wma = $this->forecastWith($p, 'wma');
        $this->assertEquals(1.0, $wma['baseForecast']);                          // step 1: last 6 months 4+2+0+0+0+0 ÷ 6
        $this->assertSame('six_months', $wma['fallback']['step']);
        $this->assertSame('Low', $wma['confidence']);
        $this->assertEquals(1.0, $this->forecastWith($p, 'regression')['baseForecast']);
        $average = $this->forecastWith($p, 'average');
        $this->assertEquals(1.2, $average['baseForecast']);                      // 17 ÷ 14 — not blocked by the steps
        $this->assertNull($average['fallback']);
        $this->assertEquals(0, $this->forecastWith($p, 'seasonal')['baseForecast']);   // sold nothing last December

        // The dropdown shows the same numbers.
        $rows = collect(app(SalesForecastService::class)->methodComparison($p->fresh())['methods'])->keyBy('key');
        $this->assertEquals(1.2, $rows['average']['nextForecast']);
        $this->assertEquals(1.0, $rows['wma']['nextForecast']);
        $this->assertSame('six_months', $rows['wma']['step']);
        $this->assertNull($rows['average']['step']);
    }

    public function test_a_month_before_the_first_record_counts_as_zero_last_year(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        // First sale Oct 2025: last year's Sep–Nov = (no record) 0, 2, 3.
        $p = $this->product('PRD-LY', ['2025-10-10' => 2, '2025-11-10' => 3]);

        $result = $this->forecastWith($p, null);
        $this->assertEquals(2.2, $result['baseForecast']);                       // (0×1 + 2×2 + 3×3) ÷ 6
        $this->assertSame('last_year', $result['fallback']['step']);
    }

    public function test_no_sales_anywhere_starts_over_at_zero(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $p = $this->product('PRD-OVER', ['2025-03-10' => 5]);

        $result = $this->forecastWith($p, null);
        $this->assertEquals(0, $result['baseForecast']);
        $this->assertSame('start_over', $result['fallback']['step']);
    }
}
