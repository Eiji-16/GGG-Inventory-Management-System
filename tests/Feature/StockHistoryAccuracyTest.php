<?php

namespace Tests\Feature;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\StockMovement;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * 2026-12-04 (panel revisions 3.2 / 3.3 / 3.4, Sir Lester):
 *  - every entry keeps its own unit price (a new price is never merged into the old one),
 *  - an edit keeps the old values (activity log meta "changes") for the history labels,
 *  - the products list says when each product last arrived (latest Stock In).
 */
class StockHistoryAccuracyTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function product(): Product
    {
        return Product::create(['code' => 'PRD-X7', 'name' => 'Poco X7', 'stock_on_hand' => 0]);
    }

    private function move(array $fields)
    {
        return $this->postJson('/api/stock-movements', array_merge([
            'productId' => 'PRD-X7',
            'type' => 'Stock In',
            'qty' => 1,
            'unitPrice' => 10,
            'date' => '2026-11-03',
        ], $fields))->assertCreated();
    }

    public function test_each_day_keeps_its_own_price(): void
    {
        $this->product();
        $this->move(['qty' => 50, 'unitPrice' => 8, 'date' => '2026-11-02']);
        $this->move(['type' => 'Stock Out', 'qty' => 5, 'unitPrice' => 10, 'date' => '2026-11-03']);
        $this->move(['type' => 'Stock Out', 'qty' => 3, 'unitPrice' => 12, 'date' => '2026-11-04']);
        // Same day, new price: still its own row.
        $this->move(['type' => 'Stock Out', 'qty' => 2, 'unitPrice' => 15, 'date' => '2026-11-04']);

        $sales = StockMovement::where('movement_type', 'out')->orderBy('movement_date')->orderBy('id')->get();
        $this->assertSame([10.0, 12.0, 15.0], $sales->map(fn ($m) => (float) $m->unit_price)->all());
        $this->assertSame([5, 3, 2], $sales->map(fn ($m) => (int) $m->qty)->all());

        $rows = collect($this->getJson('/api/stock-movements')->assertOk()->json())->where('type', 'Stock Out');
        $this->assertEqualsCanonicalizing([10, 12, 15], $rows->pluck('unitPrice')->map(fn ($p) => (int) $p)->all());
    }

    public function test_editing_a_price_keeps_the_old_price_in_the_history(): void
    {
        $this->product();
        $this->move(['qty' => 20, 'date' => '2026-11-02']);
        $sale = $this->move(['type' => 'Stock Out', 'qty' => 4, 'unitPrice' => 10])->json();

        $this->putJson("/api/stock-movements/{$sale['id']}", [
            'detailsOnly' => true,
            'unitPrice' => 12,
            'notes' => 'Price corrected',
        ])->assertOk();
        $this->assertEquals(12, (float) StockMovement::find($sale['id'])->unit_price);

        $log = ActivityLog::where('action', 'stock.edit')->latest('id')->first();
        $this->assertNotNull($log);
        $this->assertSame($sale['id'], $log->meta['movementId']);
        $changes = collect($log->meta['changes'])->keyBy('field');
        $this->assertEquals(10, $changes['Unit price']['from']);
        $this->assertEquals(12, $changes['Unit price']['to']);
        $this->assertNull($changes['Notes']['from']);
        $this->assertSame('Price corrected', $changes['Notes']['to']);
        $this->assertStringContainsString('Unit price 10 → 12', $log->description);

        // The product's history reads it from the activity list.
        $activity = collect($this->getJson('/api/stock-activities?productId=PRD-X7')->assertOk()->json())
            ->firstWhere('action', 'stock.edit');
        $this->assertSame('Unit price', $activity['meta']['changes'][0]['field']);
    }

    public function test_full_edit_records_quantity_and_price_changes(): void
    {
        $this->product();
        $this->move(['qty' => 20, 'date' => '2026-11-02']);
        $sale = $this->move(['type' => 'Stock Out', 'qty' => 4, 'unitPrice' => 10])->json();

        $this->putJson("/api/stock-movements/{$sale['id']}", [
            'productId' => 'PRD-X7',
            'type' => 'Stock Out',
            'qty' => 6,
            'unitPrice' => 11.5,
            'date' => '2026-11-03',
        ])->assertOk();

        $changes = collect(ActivityLog::where('action', 'stock.edit')->latest('id')->first()->meta['changes'])->keyBy('field');
        $this->assertSame(4, $changes['Quantity']['from']);
        $this->assertSame(6, $changes['Quantity']['to']);
        $this->assertEquals(10, $changes['Unit price']['from']);
        $this->assertEquals(11.5, $changes['Unit price']['to']);
        $this->assertArrayNotHasKey('Date', $changes->all());
        $this->assertArrayNotHasKey('Type', $changes->all());
    }

    public function test_products_list_shows_the_last_arrival(): void
    {
        $this->product();
        $this->move(['qty' => 10, 'date' => '2026-11-10']);
        $this->move(['qty' => 5, 'date' => '2026-11-20']);
        $this->move(['type' => 'Stock Out', 'qty' => 2, 'date' => '2026-11-25']);
        $this->move(['type' => 'Adjustment', 'qty' => null, 'unitPrice' => null, 'countedStock' => 12, 'date' => '2026-11-28']);

        $product = collect($this->getJson('/api/products')->assertOk()->json())->firstWhere('id', 'PRD-X7');
        $this->assertSame('2026-11-20', $product['lastArrival']);
    }

    public function test_a_product_with_no_stock_in_has_no_last_arrival(): void
    {
        $this->product();

        $product = collect($this->getJson('/api/products')->assertOk()->json())->firstWhere('id', 'PRD-X7');
        $this->assertNull($product['lastArrival']);
    }
}
