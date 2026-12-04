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
 * stays the default), comparison with average error, demand profile, the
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
        // Roadmap example: previous forecast 38, actual 42, α 0.3 → 39.2.
        $this->assertEqualsWithDelta(39.2, SalesForecastService::exponentialSmoothing([38, 42]), 0.0001);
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

        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'smoothing'])->assertOk()->assertJsonPath('chosen', 'smoothing');
        $smooth = $this->forecast('PRD-F');
        $this->assertSame('smoothing', $smooth['method']);
        $this->assertEquals(54.3, $smooth['baseForecast']);                     // 30 → 39 → 54.3

        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'regression'])->assertOk();
        $this->assertEquals(120, $this->forecast('PRD-F')['baseForecast']);     // line 30, 60, 90 → 120

        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'seasonal'])->assertUnprocessable();   // needs 12+ months
        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'wma'])->assertOk();
        $this->assertEquals(70, $this->forecast('PRD-F')['baseForecast']);
        $this->assertDatabaseHas('activity_logs', ['action' => 'forecast.method']);
    }

    public function test_comparison_profile_and_most_accurate_method(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $this->product('PRD-C', ['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90]);

        $data = $this->getJson('/api/forecasts/methods?product=PRD-C')->assertOk()->json();
        $this->assertCount(5, $data['methods']);
        $this->assertSame('regression', $data['mostAccurate']);                 // forecast 90 for November, exactly right
        $this->assertContains('trending_up', $data['profile']['labels']);
        $this->assertContains('jumpy', $data['profile']['labels']);             // variability 33.3%
        $this->assertEquals(33.3, $data['profile']['variability']);
        $this->assertSame('smoothing', $data['profile']['suggested']);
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
}
