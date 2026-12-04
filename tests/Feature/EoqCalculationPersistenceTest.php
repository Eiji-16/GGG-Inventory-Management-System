<?php

namespace Tests\Feature;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\SeasonalEvent;
use App\Models\StockMovement;
use Illuminate\Support\Carbon;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class EoqCalculationPersistenceTest extends TestCase
{
    use RefreshDatabase;

    public function test_historical_eoq_is_recalculated_and_saved_with_authenticated_user(): void
    {
        $user = User::factory()->create([
            'role' => User::ROLE_ADMIN,
            'status' => User::STATUS_ACTIVE,
        ]);
        $product = $this->createProduct();

        $this->actingAs($user)->postJson('/calculations', [
            'formula' => 'EOQ',
            'productId' => $product->code,
            'demandSource' => 'historical',
            'inputs' => [
                'annualDemand' => 100,
                'orderingCost' => 500,
                'holdingCost' => 50,
            ],
        ])->assertCreated()
            ->assertJsonPath('saved', true)
            ->assertJsonPath('recommendedOrderQuantity', 45);

        $log = ActivityLog::where('action', 'formula.compute')->firstOrFail();
        $this->assertSame($user->id, $log->user_id);
        $this->assertSame($product->name, $log->meta['product']);
        $this->assertSame('historical', $log->meta['demandSource']);
        $this->assertEquals(sqrt(2000), $log->meta['result']);
        $this->assertSame(45, $log->meta['recommendedOrderQuantity']);
    }

    public function test_historical_eoq_saves_when_the_screen_sends_an_empty_forecast(): void
    {
        $user = User::factory()->create([
            'role' => User::ROLE_SUPER_ADMIN,
            'status' => User::STATUS_ACTIVE,
        ]);

        // Exactly what a non-forecast calculation from the screen may send.
        $this->actingAs($user)->postJson('/calculations', [
            'formula' => 'EOQ',
            'result' => 200,
            'unit' => 'units',
            'productId' => null,
            'demandSource' => 'historical',
            'inputs' => ['annualDemand' => 1200, 'orderingCost' => 400, 'holdingCost' => 24],
            'forecast' => null,
        ])->assertCreated()
            ->assertJsonPath('recommendedOrderQuantity', 200);
    }

    public function test_forecast_eoq_revalidates_current_wma_and_saves_seasonal_metadata(): void
    {
        $user = User::factory()->create([
            'role' => User::ROLE_SUPER_ADMIN,
            'status' => User::STATUS_ACTIVE,
        ]);
        $this->travelTo(Carbon::parse('2026-05-15'));
        $product = $this->createProduct();
        foreach ([
            ['2026-01-10', 1000],
            ['2026-02-10', 10],
            ['2026-03-10', 20],
            ['2026-04-10', 40],
        ] as [$date, $units]) {
            $this->stockOut($product, $date, $units);
        }
        SeasonalEvent::create([
            'name' => 'Christmas',
            'start_date' => '2026-05-01',
            'end_date' => '2026-05-31',
            'adjustment_pct' => 25,
            'scope' => 'all',
            'is_active' => true,
        ]);

        // 2026-12-04 (team): annual demand = base forecast × 12, the event
        // counted only for its own dates: 28.3 × 12 × (1 + 25% × 31 ÷ 365 days)
        // = 339.6 × 1.0212 = 347 (was the adjusted 35.4 × 12 = 425).
        $this->actingAs($user)->postJson('/calculations', [
            'formula' => 'EOQ',
            'productId' => $product->code,
            'demandSource' => 'forecast',
            'inputs' => [
                'annualDemand' => 347,
                'orderingCost' => 500,
                'holdingCost' => 50,
            ],
            'forecast' => [
                'productId' => $product->code,
                'periodType' => 'month',
                'forecastPeriod' => '2026-05-01',
                'baseForecast' => 28.3,
                'seasonalEnabled' => true,
                'seasonalEvent' => 'Christmas',
                'adjustmentPct' => 25,
                'adjustedForecast' => 35.4,
            ],
        ])->assertCreated()
            // sqrt(2 × 347 × 500 ÷ 50) = 83.3 → 83
            ->assertJsonPath('recommendedOrderQuantity', 83);

        $log = ActivityLog::where('action', 'formula.compute')->firstOrFail();
        $this->assertSame('forecast', $log->meta['demandSource']);
        $this->assertSame(347, $log->meta['inputs']['annualDemand']);
        $this->assertEquals(2.12, $log->meta['forecast']['yearlyAdjustmentPct']);
        $this->assertSame('2026-05-01', $log->meta['forecast']['forecastPeriod']);
        $this->assertEquals(28.3, $log->meta['forecast']['baseForecast']);
        $this->assertEquals(35.4, $log->meta['forecast']['adjustedForecast']);
        $this->assertEquals(25.0, $log->meta['forecast']['adjustmentPct']);

        $this->getJson('/api/reports')
            ->assertOk()
            ->assertJsonPath('autoCalculator.rows.0.demandSource', 'forecast')
            ->assertJsonPath('autoCalculator.rows.0.productId', $product->code)
            ->assertJsonPath('autoCalculator.rows.0.annualDemand', 347)
            ->assertJsonPath('autoCalculator.rows.0.forecast.forecastPeriod', '2026-05-01')
            ->assertJsonPath('autoCalculator.rows.0.recommendedOrderQuantity', 83);
    }

    public function test_order_now_forecast_handoff_is_accepted_with_prorated_seasonal_demand(): void
    {
        $user = User::factory()->create([
            'role' => User::ROLE_SUPER_ADMIN,
            'status' => User::STATUS_ACTIVE,
        ]);
        $this->travelTo(Carbon::parse('2026-05-15'));
        $product = $this->createProduct();
        foreach ([['2026-02-10', 10], ['2026-03-10', 20], ['2026-04-10', 40]] as [$date, $units]) {
            $this->stockOut($product, $date, $units);
        }
        SeasonalEvent::create([
            'name' => 'Mid-year Sale',
            'start_date' => '2026-05-01',
            'end_date' => '2026-05-10',
            'adjustment_pct' => 31,
            'scope' => 'all',
            'is_active' => true,
        ]);

        // Same steps as src/utils/forecastHandoff.js (Order Now).
        $forecast = $this->actingAs($user)->postJson('/api/forecasts', [
            'productId' => $product->code,
            'periodType' => 'month',
        ])->assertOk()->json();
        $this->assertEquals(10, $forecast['adjustmentPct']);          // 31% × 10 ÷ 31 days
        $this->assertEquals(31.1, $forecast['adjustedForecast']);     // 28.3 × 1.10
        // 2026-12-04 (team): the server's annual demand counts the 10-day
        // event only for its 10 days of the year: 28.3 × 12 × (1 + 31% × 10 ÷ 365)
        // = 339.6 × 1.0085 = 342 (not May's adjusted 31.1 × 12 = 373).
        $annualDemand = $forecast['annualDemand'];
        $this->assertSame(342, $annualDemand);
        $this->assertEquals(0.85, $forecast['annualDemandDetail']['yearlyAdjustmentPct']);
        $this->assertSame(12, $forecast['annualDemandDetail']['periodsPerYear']);

        $this->postJson('/calculations', [
            'formula' => 'EOQ',
            'productId' => $product->code,
            'demandSource' => 'forecast',
            'inputs' => ['annualDemand' => $annualDemand, 'orderingCost' => 500, 'holdingCost' => 50],
            'forecast' => [
                'productId' => $product->code,
                'periodType' => 'month',
                'forecastPeriod' => $forecast['forecastPeriod'],
                'baseForecast' => $forecast['baseForecast'],
                'seasonalEnabled' => $forecast['seasonalEnabled'],
                'seasonalEvent' => implode(', ', array_column($forecast['seasonalEvents'], 'name')),
                'adjustmentPct' => $forecast['adjustmentPct'],
                'adjustedForecast' => $forecast['adjustedForecast'],
            ],
        ])->assertCreated()
            // sqrt(2 × 342 × 500 ÷ 50) = 82.7 → 83
            ->assertJsonPath('recommendedOrderQuantity', 83);

        // The old "adjusted forecast × 12" number is refused now.
        $this->postJson('/calculations', [
            'formula' => 'EOQ',
            'productId' => $product->code,
            'demandSource' => 'forecast',
            'inputs' => ['annualDemand' => 373, 'orderingCost' => 500, 'holdingCost' => 50],
            'forecast' => [
                'productId' => $product->code,
                'periodType' => 'month',
                'forecastPeriod' => $forecast['forecastPeriod'],
                'baseForecast' => $forecast['baseForecast'],
                'seasonalEnabled' => $forecast['seasonalEnabled'],
                'seasonalEvent' => implode(', ', array_column($forecast['seasonalEvents'], 'name')),
                'adjustmentPct' => $forecast['adjustmentPct'],
                'adjustedForecast' => $forecast['adjustedForecast'],
            ],
        ])->assertUnprocessable()->assertJsonValidationErrors('inputs.annualDemand');
    }

    public function test_forecast_eoq_rejects_stale_or_tampered_forecast_values(): void
    {
        $user = User::factory()->create([
            'role' => User::ROLE_ADMIN,
            'status' => User::STATUS_ACTIVE,
        ]);
        $this->travelTo(Carbon::parse('2026-05-15'));
        $product = $this->createProduct();
        foreach ([
            ['2026-02-10', 10],
            ['2026-03-10', 20],
            ['2026-04-10', 40],
        ] as [$date, $units]) {
            $this->stockOut($product, $date, $units);
        }

        $this->actingAs($user)->postJson('/calculations', [
            'formula' => 'EOQ',
            'productId' => $product->code,
            'demandSource' => 'forecast',
            'inputs' => [
                'annualDemand' => 1200,
                'orderingCost' => 500,
                'holdingCost' => 50,
            ],
            'forecast' => [
                'productId' => $product->code,
                'periodType' => 'month',
                'forecastPeriod' => '2026-05-01',
                'baseForecast' => 999,
                'seasonalEnabled' => false,
                'seasonalEvent' => null,
                'adjustmentPct' => 0,
                'adjustedForecast' => 999,
            ],
        ])->assertUnprocessable()
            ->assertJsonValidationErrors('forecast');

        $this->assertDatabaseCount('activity_logs', 0);
    }

    public function test_only_administrators_can_save_eoq_reports(): void
    {
        $user = User::factory()->create([
            'role' => User::ROLE_STAFF,
            'status' => User::STATUS_ACTIVE,
        ]);

        $this->actingAs($user)->postJson('/calculations', [
            'formula' => 'EOQ',
            'inputs' => [
                'annualDemand' => 100,
                'orderingCost' => 500,
                'holdingCost' => 50,
            ],
        ])->assertForbidden();
    }

    private function stockOut(Product $product, string $date, int $qty): void
    {
        StockMovement::create([
            'product_id' => $product->id,
            'product_name' => $product->name,
            'movement_type' => 'out',
            'is_adjustment' => false,
            'qty' => $qty,
            'remaining_stock' => 0,
            'movement_date' => $date,
        ]);
    }

    private function createProduct(): Product
    {
        return Product::create([
            'code' => 'PRD-EOQ-TEST',
            'name' => 'EOQ Forecast Test Item',
            'stock_on_hand' => 12,
        ]);
    }
}
