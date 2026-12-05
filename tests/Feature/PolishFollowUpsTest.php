<?php

namespace Tests\Feature;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\SeasonalEvent;
use App\Models\StockMovement;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * Polishing round (2026-12-04, roadmap §10 + "Improvements"):
 *  - period Stock Summary: each entry's id / unit price / recorder, the edits
 *    (old → new) and each product's last price before the period;
 *  - GET /api/price-batches (Stock Control → Movement History);
 *  - Fast & Slow Moving: up to 10 products per side;
 *  - Demand Forecast rows and /api/products name the forecast formula;
 *  - annual demand for the Economic Order Quantity counts each seasonal event
 *    only for its own dates;
 *  - an unsigned /api request gets 401 JSON even without the JSON header.
 */
class PolishFollowUpsTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function move(Product $p, string $type, int $qty, string $date, ?float $price, ?string $by = null): StockMovement
    {
        return StockMovement::create([
            'product_id' => $p->id,
            'product_name' => $p->name,
            'movement_type' => $type,
            'is_adjustment' => false,
            'qty' => $qty,
            'unit_price' => $price,
            'remaining_stock' => 0,
            'movement_date' => $date,
            'recorded_by' => $by,
        ]);
    }

    public function test_period_entries_carry_price_recorder_edits_and_the_last_price_before_the_period(): void
    {
        $this->travelTo(Carbon::parse('2026-12-03 10:00:00'));
        $p = Product::create(['code' => 'PRD-X7', 'name' => 'Poco X7', 'stock_on_hand' => 7]);
        $this->move($p, 'in', 10, '2026-11-01', 12);           // before the period
        $this->move($p, 'out', 2, '2026-11-05', 20);           // before the period
        $sale = $this->move($p, 'out', 1, '2026-11-25', 22, 'Ana');
        ActivityLog::create([
            'user_id' => User::factory()->create()->id,
            'action' => 'stock.edit',
            'description' => 'Updated details of Poco X7 movement (Unit price 21 → 22)',
            'icon' => 'pencil',
            'meta' => [
                'movementId' => $sale->id,
                'productId' => 'PRD-X7',
                'product' => 'Poco X7',
                'changes' => [['field' => 'Unit price', 'from' => 21, 'to' => 22]],
            ],
        ]);

        $summary = $this->getJson('/api/reports?from=2026-11-20&to=2026-12-03')->assertOk()->json('stockSummary');

        $this->assertCount(1, $summary['entries']);
        $this->assertSame($sale->id, $summary['entries'][0]['id']);
        $this->assertEquals(22, $summary['entries'][0]['unitPrice']);
        $this->assertSame('Ana', $summary['entries'][0]['recordedBy']);
        // The first sale of the period can be compared with the last price before it.
        $this->assertEquals(['in' => 12, 'out' => 20], $summary['lastPrices']['PRD-X7']);
        $this->assertCount(1, $summary['edits']);
        $this->assertSame($sale->id, $summary['edits'][0]['movementId']);
        $this->assertSame('Unit price', $summary['edits'][0]['changes'][0]['field']);
    }

    public function test_price_batches_endpoint_shows_the_batches_left_oldest_sold_first(): void
    {
        $this->travelTo(Carbon::parse('2026-11-30'));
        $p = Product::create(['code' => 'PRD-X7', 'name' => 'Poco X7', 'stock_on_hand' => 10]);
        $this->move($p, 'in', 5, '2026-11-02', 12);
        $this->move($p, 'in', 8, '2026-11-10', 15);
        $this->move($p, 'out', 3, '2026-11-12', 20);

        $this->getJson('/api/price-batches?product=PRD-X7')
            ->assertOk()
            ->assertJsonPath('productId', 'PRD-X7')
            ->assertJsonPath('lots.0.qty', 2)
            ->assertJsonPath('lots.1.qty', 8)
            ->assertJsonPath('value', 144)          // 2 × 12 + 8 × 15 (same as Reports)
            ->assertJsonPath('ownCost', false);

        $this->getJson('/api/price-batches?product=NOPE')->assertNotFound();
    }

    public function test_fast_and_slow_moving_list_up_to_ten_products_each(): void
    {
        foreach (range(1, 30) as $i) {
            $p = Product::create(['code' => sprintf('PRD-%02d', $i), 'name' => sprintf('Item %02d', $i), 'stock_on_hand' => 5]);
            $this->move($p, 'out', $i, now()->subDays(5)->toDateString(), null);
        }

        $report = $this->getJson('/api/reports')->assertOk()->json('fastSlowMoving');

        $this->assertCount(10, $report['fast']);
        $this->assertCount(10, $report['slow']);
        $this->assertSame('Item 30', $report['fast'][0]['product']);
        $this->assertSame('Item 01', $report['slow'][0]['product']);
    }

    public function test_demand_forecast_and_products_name_the_forecast_formula(): void
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $p = Product::create(['code' => 'PRD-F', 'name' => 'Formula Item', 'stock_on_hand' => 40]);
        foreach (['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90] as $date => $qty) {
            $this->move($p, 'out', $qty, $date, null);
        }

        $row = collect($this->getJson('/api/reports')->json('demandForecast.rows'))->firstWhere('productId', 'PRD-F');
        $this->assertSame('Weighted Moving Average', $row['formula']);
        $this->assertFalse($row['fallback']);
        $product = collect($this->getJson('/api/products')->json())->firstWhere('id', 'PRD-F');
        $this->assertSame('Weighted Moving Average', $product['forecastMethod']);

        $this->putJson('/api/forecasts/methods/PRD-F', ['method' => 'regression'])->assertOk();
        $row = collect($this->getJson('/api/reports')->json('demandForecast.rows'))->firstWhere('productId', 'PRD-F');
        $this->assertSame('Trend (Linear Regression)', $row['formula']);
        $product = collect($this->getJson('/api/products')->json())->firstWhere('id', 'PRD-F');
        $this->assertSame('Trend (Linear Regression)', $product['forecastMethod']);
    }

    public function test_annual_demand_counts_each_seasonal_event_only_for_its_own_dates(): void
    {
        $this->travelTo(Carbon::parse('2026-05-15'));
        $p = Product::create(['code' => 'PRD-A', 'name' => 'Annual Item', 'stock_on_hand' => 40]);
        foreach (['2026-02-10' => 40, '2026-03-10' => 40, '2026-04-10' => 40] as $date => $qty) {
            $this->move($p, 'out', $qty, $date, null);
        }

        // No event: base × 12.
        $plain = $this->postJson('/api/forecasts', ['productId' => 'PRD-A', 'periodType' => 'month'])->assertOk()->json();
        $this->assertEquals(40, $plain['baseForecast']);
        $this->assertSame(480, $plain['annualDemand']);
        $this->assertEquals(0, $plain['annualDemandDetail']['yearlyAdjustmentPct']);

        // A December sale (+35% on Dec 1–25) does not touch May's forecast,
        // but it is in the next 12 months: 40 × 12 × (1 + 35 × 25 ÷ 365 %) = 492.
        SeasonalEvent::create([
            'name' => 'Christmas Sale', 'start_date' => '2026-12-01', 'end_date' => '2026-12-25',
            'adjustment_pct' => 35, 'scope' => 'all', 'is_active' => true,
        ]);
        $withEvent = $this->postJson('/api/forecasts', ['productId' => 'PRD-A', 'periodType' => 'month'])->assertOk()->json();
        $this->assertEquals(40, $withEvent['adjustedForecast']);           // May itself has no event
        $this->assertSame(492, $withEvent['annualDemand']);
        $this->assertEquals(2.4, $withEvent['annualDemandDetail']['yearlyAdjustmentPct']);
        $this->assertSame('Christmas Sale', $withEvent['annualDemandDetail']['events'][0]['name']);
        $this->assertSame('2026-05-01', $withEvent['annualDemandDetail']['from']);
        $this->assertSame('2027-04-30', $withEvent['annualDemandDetail']['to']);
    }

    public function test_an_unsigned_api_request_gets_401_json_without_the_json_header(): void
    {
        // Drop the signed-in user that AuthenticatesBusinessApi set up.
        $this->app['auth']->forgetGuards();

        $this->get('/api/dashboard/summary')
            ->assertUnauthorized()
            ->assertJsonStructure(['message']);
    }
}
