<?php

namespace Tests\Feature;

use App\Models\ActivityLog;
use App\Models\PastSale;
use App\Models\Product;
use App\Models\StockMovement;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * Reports export time period (2026-12-03, panel revision 1.3/1.4):
 * /api/reports?from=&to= only puts the chosen period in the file.
 */
class ReportExportPeriodTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function product(string $code, int $stock, array $extra = []): Product
    {
        return Product::create(array_merge(['code' => $code, 'name' => "Item {$code}", 'stock_on_hand' => $stock], $extra));
    }

    private function move(Product $p, string $type, int $qty, string $date, ?float $price = null, bool $adjustment = false): void
    {
        StockMovement::create([
            'product_id' => $p->id,
            'product_name' => $p->name,
            'movement_type' => $type,
            'is_adjustment' => $adjustment,
            'qty' => $qty,
            'unit_price' => $price,
            'remaining_stock' => 0,
            'movement_date' => $date,
        ]);
    }

    /** The team's example: Piano Key Set had 40 on Sep 30 and has 20 today. */
    private function pianoKeySet(): Product
    {
        $this->travelTo(Carbon::parse('2026-12-03'));
        $p = $this->product('PRD-PIANO', 20);
        $this->move($p, 'in', 50, '2026-09-05', 12);
        $this->move($p, 'out', 10, '2026-09-20', 20);
        $this->move($p, 'out', 15, '2026-10-10', 20);
        $this->move($p, 'out', 5, '2026-11-02', 20);

        return $p;
    }

    public function test_stock_summary_shows_start_in_out_and_end_of_the_period(): void
    {
        $this->pianoKeySet();

        $report = $this->getJson('/api/reports?from=2026-09-01&to=2026-09-30')->assertOk()->json();
        $row = collect($report['stockSummary']['rows'])->firstWhere('productId', 'PRD-PIANO');

        $this->assertSame(['from' => '2026-09-01', 'to' => '2026-09-30', 'allRecords' => false], $report['period']);
        $this->assertSame(0, $row['openingStock']);
        $this->assertSame(50, $row['stockIn']);
        $this->assertSame(10, $row['stockOut']);
        $this->assertSame(0, $row['corrections']);
        $this->assertSame(40, $row['stock']);              // stock on Sep 30, not today's 20
        $this->assertEquals(40 * 12, $row['value']);
        $this->assertSame(40, $report['stockSummary']['kpis']['totalStock']);

        // Second table: one row per date the product moved in September.
        $entries = collect($report['stockSummary']['entries'])->where('productId', 'PRD-PIANO')->values();
        $this->assertSame(['2026-09-05', '2026-09-20'], $entries->pluck('date')->all());
        $this->assertSame(['Stock In', 'Stock Out'], $entries->pluck('type')->all());
        $this->assertSame([50, -10], $entries->pluck('change')->all());
        $this->assertSame([50, 40], $entries->pluck('stockAfter')->all());

        // October: starts at 40, 15 sold, ends at 25.
        $october = collect($this->getJson('/api/reports?from=2026-10-01&to=2026-10-31')->json('stockSummary.rows'))->firstWhere('productId', 'PRD-PIANO');
        $this->assertSame([40, 0, 15, 25], [$october['openingStock'], $october['stockIn'], $october['stockOut'], $october['stock']]);
    }

    public function test_corrections_keep_start_plus_in_minus_out_equal_to_end(): void
    {
        $this->travelTo(Carbon::parse('2026-12-03'));
        $p = $this->product('PRD-FIX', 47);
        $this->move($p, 'in', 50, '2026-11-02');
        $this->move($p, 'out', 5, '2026-11-10');
        $this->move($p, 'in', 2, '2026-11-15', null, true);   // counted stock was 2 more

        $row = collect($this->getJson('/api/reports?from=2026-11-01&to=2026-11-30')->json('stockSummary.rows'))->firstWhere('productId', 'PRD-FIX');

        $this->assertSame(2, $row['corrections']);
        $this->assertSame($row['stock'], $row['openingStock'] + $row['stockIn'] - $row['stockOut'] + $row['corrections']);
        $this->assertSame(47, $row['stock']);
    }

    public function test_stock_movement_only_counts_the_period(): void
    {
        $this->pianoKeySet();

        $weeks = $this->getJson('/api/reports?from=2026-09-01&to=2026-09-30')->json('stockMovement');
        $this->assertSame('week', $weeks['grouping']);
        $this->assertSame(50, array_sum(array_column($weeks['rows'], 'in')));
        $this->assertSame(10, array_sum(array_column($weeks['rows'], 'out')));
        $this->assertSame('Sep 1, 2026', $weeks['rows'][0]['period']);   // first week cut at the period start

        // A long period is grouped by month.
        $months = $this->getJson('/api/reports?from=2026-01-01&to=2026-12-03')->json('stockMovement');
        $this->assertSame('month', $months['grouping']);
        $this->assertCount(12, $months['rows']);
        $this->assertSame(30, array_sum(array_column($months['rows'], 'out')));
    }

    public function test_top_moving_counts_only_sales_inside_the_period(): void
    {
        $p = $this->pianoKeySet();
        PastSale::create(['product_id' => $p->id, 'period_type' => 'month', 'period_date' => '2026-08-01', 'units_sold' => 31]);

        $sep = $this->getJson('/api/reports?from=2026-09-01&to=2026-09-30')->json('topMoving');
        $this->assertSame(10, $sep['rows'][0]['unitsSold']);
        $this->assertSame('2026-09-30', $sep['periodEnd']);

        // Aug 16–31 = 16 of August's 31 days of past sales + nothing in Stock Control.
        $august = $this->getJson('/api/reports?from=2026-08-16&to=2026-08-31')->json('topMoving.rows');
        $this->assertSame(16, $august[0]['unitsSold']);
    }

    public function test_calculator_history_uses_the_shop_days_of_the_period(): void
    {
        $log = fn () => ActivityLog::create(['action' => 'formula.compute', 'description' => 'EOQ', 'icon' => 'calculator', 'meta' => ['formula' => 'EOQ', 'result' => 10]]);
        $this->travelTo(Carbon::parse('2026-09-15 03:00:00', 'UTC'));
        $log();
        $this->travelTo(Carbon::parse('2026-09-30 17:00:00', 'UTC'));   // Oct 1, 1 AM in the shop
        $log();
        $this->travelTo(Carbon::parse('2026-12-03'));

        $calc = $this->getJson('/api/reports?from=2026-09-01&to=2026-09-30&sections=autoCalculator')->assertOk()->json();

        $this->assertSame(1, $calc['autoCalculator']['total']);
        $this->assertCount(1, $calc['autoCalculator']['rows']);
        $this->assertArrayNotHasKey('stockSummary', $calc);   // only the asked report is built
    }

    public function test_reorder_point_and_aging_use_the_stock_on_the_last_day(): void
    {
        $this->travelTo(Carbon::parse('2026-12-03'));
        $p = $this->product('PRD-LOWNOW', 50);
        $this->move($p, 'in', 4, '2026-09-01');     // 4 on Sep 30 = Critical (default points 10 / 5)
        $this->move($p, 'in', 46, '2026-11-01');    // 50 today = In Stock

        $report = $this->getJson('/api/reports?from=2026-09-01&to=2026-09-30')->json();

        $this->assertSame('Critical', collect($report['reorderPoint']['rows'])->firstWhere('productId', 'PRD-LOWNOW')['urgency']);
        $aging = collect($report['inventoryAging']['rows'])->firstWhere('productId', 'PRD-LOWNOW');
        $this->assertSame(29, $aging['daysInStock']);   // Sep 1 → Sep 30
        $this->assertSame(4, $aging['stock']);

        // Today's on-screen report is unchanged: 50 in stock, not in the reorder list.
        $this->assertEmpty($this->getJson('/api/reports')->json('reorderPoint.rows'));
    }

    public function test_forecast_export_adds_units_sold_in_the_period(): void
    {
        $p = $this->pianoKeySet();

        $rows = $this->getJson('/api/reports?from=2026-10-01&to=2026-11-30&sections=demandForecast')->json('demandForecast.rows');
        $row = collect($rows)->firstWhere('productId', 'PRD-PIANO');

        $this->assertNotNull($row);
        $this->assertSame(20, $row['unitsSoldInPeriod']);   // 15 in October + 5 in November
    }

    public function test_all_records_starts_at_the_oldest_entry(): void
    {
        $this->pianoKeySet();

        $period = $this->getJson('/api/reports?to=2026-12-03')->assertOk()->json('period');

        $this->assertSame(['from' => '2026-09-05', 'to' => '2026-12-03', 'allRecords' => true], $period);
    }

    public function test_period_rules(): void
    {
        $this->travelTo(Carbon::parse('2026-12-03'));

        $this->getJson('/api/reports?from=2026-12-01&to=2026-12-04')->assertStatus(422)->assertJsonValidationErrors('to');
        $this->getJson('/api/reports?from=2026-11-10&to=2026-11-01')->assertStatus(422)->assertJsonValidationErrors('from');
        $this->getJson('/api/reports?from=2026-11-01')->assertStatus(422)->assertJsonValidationErrors('to');
        $this->getJson('/api/reports?from=2026-11-01&to=2026-11-30')->assertOk();
    }
}
