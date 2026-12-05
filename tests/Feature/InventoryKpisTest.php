<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\StockMovement;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * 2026-12-05 (Phase 12): KPIs from the last slide of the professor's PDF —
 * inventory turnover, sell-through rate, cost per unit, aging over 90 days
 * and the at-risk table. Worked from the price batches (First In, First Out).
 */
class InventoryKpisTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function move(Product $p, string $type, int $qty, string $date, ?float $price): void
    {
        StockMovement::create([
            'product_id' => $p->id,
            'product_name' => $p->name,
            'movement_type' => $type,
            'is_adjustment' => false,
            'qty' => $qty,
            'unit_price' => $price,
            'remaining_stock' => 0,
            'movement_date' => $date,
        ]);
    }

    private function kpis(): array
    {
        return $this->getJson('/api/reports?from=2026-11-01&to=2026-11-30&sections=inventoryKpis')
            ->assertOk()
            ->json('inventoryKpis');
    }

    public function test_turnover_sell_through_cost_per_unit_and_aging(): void
    {
        $this->travelTo(Carbon::parse('2026-11-30 12:00'));
        // Product A: 5 bought at 12 in August (old), 8 at 15 in November, 3 sold.
        $a = Product::create(['code' => 'PRD-A', 'name' => 'Alpha', 'stock_on_hand' => 10]);
        $this->move($a, 'in', 5, '2026-08-01', 12);
        $this->move($a, 'in', 8, '2026-11-10', 15);
        $this->move($a, 'out', 3, '2026-11-12', 20);
        // Product B: 10 bought at 5, 8 sold, all inside the period.
        $b = Product::create(['code' => 'PRD-B', 'name' => 'Bravo', 'stock_on_hand' => 2]);
        $this->move($b, 'in', 10, '2026-11-05', 5);
        $this->move($b, 'out', 8, '2026-11-20', 9);

        $data = $this->kpis();
        $k = $data['kpis'];

        // Start value 5 × 12 = 60; purchases 8 × 15 + 10 × 5 = 170; end 2 × 12 + 8 × 15 + 2 × 5 = 154.
        $this->assertEquals(60, $k['startValue']);
        $this->assertEquals(170, $k['purchaseCost']);
        $this->assertEquals(154, $k['endValue']);
        // Cost of goods sold = 60 + 170 − 154 = 76 (= 3 × 12 + 8 × 5, oldest batch first).
        $this->assertEquals(76, $k['costOfGoodsSold']);
        // Turnover = 76 ÷ ((60 + 154) ÷ 2) = 0.71.
        $this->assertEquals(0.71, $k['turnover']);
        // Sell-through = 11 sold ÷ (5 at the start + 18 received) = 47.8%.
        $this->assertSame(11, $k['unitsSold']);
        $this->assertEquals(47.8, $k['sellThrough']);
        // Cost per unit = 170 ÷ 18 = 9.44.
        $this->assertEquals(9.44, $k['costPerUnit']);
        // Aging over 90 days: the 2 units from August (24) of 154 = 15.6%.
        $this->assertEquals(24, $data['agingBuckets']['90+']);
        $this->assertEquals(15.6, $k['agingOver90Pct']);

        $rows = collect($data['rows'])->keyBy('productId');
        $this->assertSame('Aging stock', $rows['PRD-A']['status']);
        $this->assertSame(121, $rows['PRD-A']['ageDays']);
        $this->assertSame('Healthy', $rows['PRD-B']['status']);
        $this->assertSame(1, $k['atRisk']);
        // Aging stock is listed first.
        $this->assertSame('PRD-A', $data['rows'][0]['productId']);
    }

    public function test_slow_moving_and_empty_period(): void
    {
        $this->travelTo(Carbon::parse('2026-11-30 12:00'));
        $c = Product::create(['code' => 'PRD-C', 'name' => 'Charlie', 'stock_on_hand' => 9]);
        $this->move($c, 'in', 10, '2026-11-25', 4);
        $this->move($c, 'out', 1, '2026-11-26', 6);
        Product::create(['code' => 'PRD-D', 'name' => 'Delta', 'stock_on_hand' => 0]);

        $data = $this->kpis();
        $row = collect($data['rows'])->firstWhere('productId', 'PRD-C');

        $this->assertEquals(10.0, $row['sellThrough']);
        $this->assertSame('Slow moving', $row['status']);
        // A product with no stock is not in the at-risk table.
        $this->assertNull(collect($data['rows'])->firstWhere('productId', 'PRD-D'));
        // No stock at the start: average = (0 + 36) ÷ 2, turnover = 4 ÷ 18 = 0.22.
        $this->assertEquals(0.22, $data['kpis']['turnover']);
    }

    public function test_it_follows_the_stock_summary_role_access_box(): void
    {
        $this->travelTo(Carbon::parse('2026-11-30 12:00'));
        $this->getJson('/api/reports?from=2026-11-01&to=2026-11-30')
            ->assertOk()
            ->assertJsonStructure(['inventoryKpis' => ['kpis' => ['turnover', 'sellThrough', 'costPerUnit', 'agingOver90Pct', 'atRisk'], 'agingBuckets', 'byCategory', 'rows']]);
    }
}
