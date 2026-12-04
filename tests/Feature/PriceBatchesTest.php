<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\StockMovement;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * 2026-12-04 (team): "If it was recorded at ₱12, keep that; when it changes to
 * ₱15, record it separately, even for the same product." Each Stock In price
 * is its own batch, sales take the oldest batch first, and the value is each
 * batch × its own price. Sales are also counted per selling price.
 */
class PriceBatchesTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function move(Product $p, string $type, int $qty, string $date, ?float $price, bool $adjustment = false): void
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

    private function poco(int $stock): Product
    {
        return Product::create(['code' => 'PRD-X7', 'name' => 'Poco X7', 'stock_on_hand' => $stock]);
    }

    public function test_each_price_is_its_own_batch_and_sales_take_the_oldest_first(): void
    {
        $this->travelTo(Carbon::parse('2026-11-30'));
        $p = $this->poco(10);
        $this->move($p, 'in', 5, '2026-11-02', 12);    // batch 1: 5 at 12
        $this->move($p, 'in', 8, '2026-11-10', 15);    // batch 2: 8 at 15
        $this->move($p, 'out', 3, '2026-11-12', 20);   // sold from batch 1 → 2 at 12 left

        $row = collect($this->getJson('/api/reports')->assertOk()->json('stockSummary.rows'))->firstWhere('productId', 'PRD-X7');

        $this->assertEquals(2 * 12 + 8 * 15, $row['value']);           // 144, not 10 × 15 = 150
        $this->assertSame([2, 8], array_column($row['lots'], 'qty'));
        $this->assertEquals([12, 15], array_column($row['lots'], 'price'));
    }

    public function test_the_same_price_again_joins_the_batch_and_a_correction_down_takes_the_oldest(): void
    {
        $this->travelTo(Carbon::parse('2026-11-30'));
        $p = $this->poco(9);
        $this->move($p, 'in', 4, '2026-11-02', 12);
        $this->move($p, 'in', 2, '2026-11-03', 12);    // same price → same batch (6 at 12)
        $this->move($p, 'in', 5, '2026-11-05', 15);
        $this->move($p, 'out', 2, '2026-11-06', null, true);   // counted 2 fewer → from the oldest

        $row = collect($this->getJson('/api/reports')->assertOk()->json('stockSummary.rows'))->firstWhere('productId', 'PRD-X7');

        $this->assertSame([4, 5], array_column($row['lots'], 'qty'));
        $this->assertEquals(4 * 12 + 5 * 15, $row['value']);
    }

    public function test_period_value_uses_the_batches_on_the_last_day(): void
    {
        $this->travelTo(Carbon::parse('2026-12-03'));
        $p = $this->poco(0);
        $this->move($p, 'in', 5, '2026-11-02', 12);
        $this->move($p, 'in', 8, '2026-11-10', 15);
        $this->move($p, 'out', 13, '2026-11-25', 20);  // all sold after the period

        $row = collect($this->getJson('/api/reports?from=2026-11-01&to=2026-11-15')->assertOk()->json('stockSummary.rows'))->firstWhere('productId', 'PRD-X7');

        $this->assertSame(13, $row['stock']);
        $this->assertEquals(5 * 12 + 8 * 15, $row['value']);
    }

    public function test_top_moving_counts_units_sold_at_each_price(): void
    {
        $this->travelTo(Carbon::parse('2026-11-30'));
        $p = $this->poco(20);
        $this->move($p, 'in', 34, '2026-11-01', 8);
        $this->move($p, 'out', 10, '2026-11-04', 12);
        $this->move($p, 'out', 4, '2026-11-05', 15);

        $row = collect($this->getJson('/api/reports')->assertOk()->json('topMoving.rows'))->firstWhere('productId', 'PRD-X7');

        $this->assertSame(14, $row['unitsSold']);
        $this->assertEquals([['price' => 12, 'units' => 10], ['price' => 15, 'units' => 4]], $row['soldAtPrices']);
    }
}
