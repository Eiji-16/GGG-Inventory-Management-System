<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\SafetyStock;
use App\Models\StockMovement;
use App\Models\User;
use App\Services\ReorderPointService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * Overstock (2026-12-04, panel revision 3.1 — Sir Lester):
 *   Maximum = safety stock + daily sales × (lead time + days between purchases)
 *   Overstock = stock above the maximum (Low / Critical / Out never change).
 * Numbers from the professor's PDF (Inventory Management, Example 2).
 */
class OverstockTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    /** 365 units sold today = 1 per day over the last 12 months. */
    private function product(string $code, int $stock, array $policy = [], int $soldLastYear = 365): Product
    {
        $product = Product::create(['code' => $code, 'name' => "Product {$code}", 'stock_on_hand' => $stock]);
        SafetyStock::create(['product_id' => $product->id, 'safety_stock' => 2, 'lead_time_days' => 7] + $policy);
        if ($soldLastYear > 0) {
            StockMovement::create([
                'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
                'is_adjustment' => false, 'qty' => $soldLastYear, 'remaining_stock' => $stock,
                'movement_date' => now()->toDateString(),
            ]);
        }

        return $product;
    }

    private function productRow(string $code): array
    {
        return collect($this->getJson('/api/products')->assertOk()->json())->firstWhere('id', $code);
    }

    public function test_pdf_example_two_gives_reorder_point_nine_and_maximum_ten(): void
    {
        // On hand 7, safety stock 2, lead time 7 days, 1 unit a day, order cycle 1 day.
        $this->product('PRD-PDF', 7, ['order_cycle_days' => 1]);

        $row = $this->productRow('PRD-PDF');

        $this->assertSame(10, $row['maximumLevel']);          // 2 + 1 × (7 + 1)
        $this->assertSame('formula', $row['maximumMode']);
        $this->assertSame(3, $row['buyUpTo']);                // PDF: buy 10 − 7 = 3
        $this->assertSame(1, $row['orderCycleDays']);
        $this->assertSame('typed', $row['orderCycleSource']);
        $this->assertEquals(7, $row['daysOfStock']);           // 7 ÷ 1 per day
        $this->assertFalse($row['overstock']);
        // Low at the reorder point 9 (2 + 1 × 7): 7 is still Low, the same as before.
        $this->getJson('/api/dashboard/summary')->assertOk()->assertJsonPath('kpis.lowStockItems', 1);
    }

    public function test_stock_above_the_maximum_is_overstock_on_every_page(): void
    {
        $this->product('PRD-OVER', 150, ['order_cycle_days' => 1]);

        $row = $this->productRow('PRD-OVER');
        $this->assertTrue($row['overstock']);
        $this->assertSame(140, $row['overBy']);                // 150 − 10
        $this->assertEquals(150, $row['daysOfStock']);

        $summary = $this->getJson('/api/reports')->assertOk()->json('stockSummary');
        $reportRow = collect($summary['rows'])->firstWhere('productId', 'PRD-OVER');
        $this->assertSame('Overstock', $reportRow['status']);
        $this->assertSame(10, $reportRow['maximum']);
        $this->assertSame(140, $reportRow['overBy']);
        $this->assertSame(1, $summary['kpis']['overstock']);
        $this->assertSame(0, $summary['kpis']['lowStock']);

        $this->getJson('/api/dashboard/summary')
            ->assertOk()
            ->assertJsonPath('kpis.overstockItems', 1)
            ->assertJsonPath('kpis.lowStockItems', 0)   // Overstock is not a reorder alert
            ->assertJsonPath('products.0.overstock', true);
    }

    public function test_days_between_purchases_default_to_economic_order_quantity_or_thirty_days(): void
    {
        $service = new ReorderPointService();

        $noCosts = $this->product('PRD-NOCOST', 20);
        $this->assertSame(['days' => 30, 'source' => 'default'], $service->orderCycle($noCosts->fresh('safetyStock')));
        $this->assertSame(39, $service->maximumLevel($noCosts->fresh('safetyStock'))['level']);   // 2 + 1 × (7 + 30)

        // Economic Order Quantity = √(2 × 365 × 50 ÷ 2) = 135.1 → every 135 days.
        $withCosts = $this->product('PRD-COST', 20, ['ordering_cost' => 50, 'holding_cost' => 2]);
        $this->assertSame(['days' => 135, 'source' => 'economic_order_quantity'], $service->orderCycle($withCosts->fresh('safetyStock')));
        $this->assertSame(144, $service->maximumLevel($withCosts->fresh('safetyStock'))['level']);  // 2 + 1 × (7 + 135)
    }

    public function test_no_sales_in_twelve_months_means_no_maximum_and_no_overstock(): void
    {
        $product = $this->product('PRD-NOSALE', 500, [], 0);
        StockMovement::create([
            'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'in',
            'is_adjustment' => false, 'qty' => 500, 'remaining_stock' => 500, 'movement_date' => now()->toDateString(),
        ]);

        $row = $this->productRow('PRD-NOSALE');
        $this->assertNull($row['maximumLevel']);
        $this->assertNull($row['daysOfStock']);
        $this->assertFalse($row['overstock']);
        $this->assertSame('In Stock', collect($this->getJson('/api/reports')->json('stockSummary.rows'))->firstWhere('productId', 'PRD-NOSALE')['status']);
    }

    public function test_policy_saves_a_typed_maximum_and_days_between_purchases(): void
    {
        $this->product('PRD-POL', 20);
        $base = ['productId' => 'PRD-POL', 'safetyStock' => 2, 'leadTimeDays' => 7, 'statusMode' => 'auto'];

        $this->putJson('/api/safety-stock', ['policies' => [$base + ['maxMode' => 'manual', 'maxPoint' => 40, 'orderCycleDays' => 14]]])
            ->assertOk();
        $row = collect($this->getJson('/api/safety-stock')->json())->firstWhere('productId', 'PRD-POL');
        $this->assertSame('manual', $row['maxMode']);
        $this->assertSame(40, $row['maxPoint']);
        $this->assertSame(40, $row['maximumLevel']);
        $this->assertSame(14, $row['orderCycleDays']);

        // An older screen that doesn't send the new fields keeps them.
        $this->putJson('/api/safety-stock', ['policies' => [$base]])->assertOk();
        $this->assertSame(40, SafetyStock::first()->max_point);
        $this->assertSame(14, SafetyStock::first()->order_cycle_days);

        // Back to Formula: 2 + 1 × (7 + 14) = 23.
        $this->putJson('/api/safety-stock', ['policies' => [$base + ['maxMode' => 'formula', 'maxPoint' => null]]])->assertOk();
        $row = collect($this->getJson('/api/safety-stock')->json())->firstWhere('productId', 'PRD-POL');
        $this->assertSame('formula', $row['maxMode']);
        $this->assertNull($row['maxPoint']);
        $this->assertSame(23, $row['maximumLevel']);

        // A typed maximum at or below the Low point is refused.
        $this->putJson('/api/safety-stock', ['policies' => [[
            'productId' => 'PRD-POL', 'safetyStock' => 2, 'leadTimeDays' => 7,
            'statusMode' => 'manual', 'lowPoint' => 50, 'criticalPoint' => 10,
            'maxMode' => 'manual', 'maxPoint' => 40,
        ]]])->assertUnprocessable()->assertJsonValidationErrors('policies.0.maxPoint');
    }

    public function test_three_falling_months_show_sales_trending_down(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 12:00:00'));
        $falling = Product::create(['code' => 'PRD-DOWN', 'name' => '11th Gen Board', 'stock_on_hand' => 80]);
        $rising = Product::create(['code' => 'PRD-UP', 'name' => '12th Gen Board', 'stock_on_hand' => 80]);
        foreach ([[$falling, [60, 40, 15]], [$rising, [20, 25, 60]]] as [$product, $units]) {
            foreach (['2026-09-10', '2026-10-10', '2026-11-10'] as $i => $date) {
                StockMovement::create([
                    'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
                    'is_adjustment' => false, 'qty' => $units[$i], 'remaining_stock' => 80, 'movement_date' => $date,
                ]);
            }
        }

        $down = $this->productRow('PRD-DOWN')['trendingDown'];
        $this->assertSame(['2026-09-01', '2026-10-01', '2026-11-01'], $down['months']);
        $this->assertEquals([60, 40, 15], $down['units']);
        $this->assertNull($this->productRow('PRD-UP')['trendingDown']);
    }

    public function test_super_admin_marks_a_product_as_being_replaced_by_a_newer_one(): void
    {
        Product::create(['code' => 'PRD-11', 'name' => '11th Gen Board', 'stock_on_hand' => 30]);
        Product::create(['code' => 'PRD-12', 'name' => '12th Gen Board', 'stock_on_hand' => 0]);

        $this->putJson('/api/products/PRD-11/replaced-by', ['replacedBy' => 'PRD-12'])
            ->assertOk()
            ->assertJsonPath('replacedBy.productName', '12th Gen Board');

        $this->assertSame('12th Gen Board', $this->productRow('PRD-11')['replacedBy']['productName']);
        $this->assertSame('11th Gen Board', $this->productRow('PRD-12')['replaces'][0]['productName']);
        $this->assertDatabaseHas('activity_logs', ['action' => 'product.replaced_by']);

        // Not itself, and not back and forth.
        $this->putJson('/api/products/PRD-11/replaced-by', ['replacedBy' => 'PRD-11'])->assertUnprocessable();
        $this->putJson('/api/products/PRD-12/replaced-by', ['replacedBy' => 'PRD-11'])->assertUnprocessable();

        // Clear the mark.
        $this->putJson('/api/products/PRD-11/replaced-by', ['replacedBy' => null])->assertOk();
        $this->assertNull($this->productRow('PRD-11')['replacedBy']);

        // Staff cannot set it.
        $this->actingAs(User::factory()->make(['role' => User::ROLE_STAFF, 'status' => User::STATUS_ACTIVE]));
        $this->putJson('/api/products/PRD-11/replaced-by', ['replacedBy' => 'PRD-12'])->assertForbidden();
    }

    /* ===== MAXIMUM FROM THE FORECAST (2026-12-08, Sir Lester) ===== */

    private function sale(Product $product, string $date, int $qty): void
    {
        StockMovement::create([
            'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
            'is_adjustment' => false, 'qty' => $qty, 'remaining_stock' => 0, 'movement_date' => $date,
        ]);
    }

    public function test_sir_lesters_case_the_maximum_follows_the_forecast_down(): void
    {
        config(['forecast.maximum_from_forecast' => true]);
        // 11th gen: Nov 20, Dec 25, January high 60, then the new model → February only 10.
        $product = $this->product('PRD-11G', 48, ['order_cycle_days' => 30], 0);
        $this->sale($product, '2025-11-10', 20);
        $this->sale($product, '2025-12-10', 25);
        $this->sale($product, '2026-01-10', 60);

        // End of January: February forecast (20×1 + 25×2 + 60×3) ÷ 6 ≈ 41.7 → 41.7 ÷ 28 days.
        $this->travelTo(Carbon::parse('2026-02-05 04:00:00'));
        $levels = (new ReorderPointService())->stockLevels($product->fresh('safetyStock'));
        $this->assertSame('forecast', $levels['demandSource']);
        $this->assertSame(58, $levels['maximumLevel']);       // ceil(2 + 1.49 × (7 + 30))
        $this->assertFalse($levels['overstock']);              // 48 is fine for a 42-a-month forecast

        // February sold only 10 → March forecast (25×1 + 60×2 + 10×3) ÷ 6 ≈ 29.2 → ÷ 31 days.
        $this->sale($product, '2026-02-10', 10);
        $this->travelTo(Carbon::parse('2026-03-05 04:00:00'));
        $levels = (new ReorderPointService())->stockLevels($product->fresh('safetyStock'));
        $this->assertSame(37, $levels['maximumLevel']);       // ceil(2 + 0.94 × 37)
        $this->assertTrue($levels['overstock']);
        $this->assertSame(11, $levels['overBy']);              // 48 − 37
        $this->assertEqualsWithDelta(29.2, $levels['forecastMonthly'], 0.1);
    }

    public function test_a_forecast_of_zero_falls_back_to_the_twelve_month_average(): void
    {
        config(['forecast.maximum_from_forecast' => true]);
        // Sold 100 last July; nothing in the last 6 months or the same months last year → start over, forecast 0.
        $product = $this->product('PRD-ZERO', 50, ['order_cycle_days' => 30], 0);
        $this->sale($product, '2025-07-10', 100);
        $this->travelTo(Carbon::parse('2026-03-05 04:00:00'));

        $levels = (new ReorderPointService())->stockLevels($product->fresh('safetyStock'));
        $this->assertSame('average', $levels['demandSource']);
        $this->assertSame(13, $levels['maximumLevel']);       // ceil(2 + 100 ÷ 365 × 37)
    }

    public function test_the_maximum_is_never_below_the_reorder_point(): void
    {
        config(['forecast.maximum_from_forecast' => true]);
        // A big sale last April, then 1 a month: the forecast is 1 a month, but the
        // 12-month reorder point is ceil(2 + 368 ÷ 365 × 7) = 10.
        $product = $this->product('PRD-FLOOR', 10, ['order_cycle_days' => 30], 0);
        $this->sale($product, '2025-04-10', 365);
        $this->sale($product, '2025-12-10', 1);
        $this->sale($product, '2026-01-10', 1);
        $this->sale($product, '2026-02-10', 1);
        $this->travelTo(Carbon::parse('2026-03-05 04:00:00'));

        $service = new ReorderPointService();
        $fresh = $product->fresh('safetyStock');
        $this->assertSame(10, $service->forProduct($fresh));
        $this->assertSame(10, $service->maximumLevel($fresh)['level']);   // raw ceil(2 + 1 ÷ 31 × 37) = 4, raised to the reorder point
    }
}
