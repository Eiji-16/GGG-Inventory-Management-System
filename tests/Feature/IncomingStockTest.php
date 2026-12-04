<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\SafetyStock;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * Phase 7 (2026-12-04): incoming stock. A saved Restock Report line is the
 * product's incoming stock (PDF: Balance = On hand + On order). Deliveries
 * count toward it, a partial delivery keeps the rest incoming, and it can be
 * cancelled. The shelf status never changes because of incoming stock.
 */
class IncomingStockTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function product(string $code, int $stock = 0, int $leadTime = 7): Product
    {
        $product = Product::create(['code' => $code, 'name' => "Product {$code}", 'stock_on_hand' => $stock]);
        SafetyStock::create([
            'product_id' => $product->id, 'safety_stock' => 3, 'lead_time_days' => $leadTime,
            'status_mode' => 'manual', 'low_point' => 10, 'critical_point' => 5,
        ]);

        return $product;
    }

    private function saveReport(string $code, int $qty): void
    {
        $this->postJson('/api/restock-report', ['items' => [['productId' => $code, 'qty' => $qty]]])->assertOk();
    }

    private function stockIn(string $code, int $qty): void
    {
        $this->postJson('/api/stock-movements', [
            'unitPrice' => 10, 'productId' => $code, 'type' => 'Stock In', 'qty' => $qty,
            'date' => now('Asia/Manila')->toDateString(),
        ])->assertCreated();
    }

    public function test_a_partial_delivery_keeps_the_rest_incoming(): void
    {
        $this->product('PRD-IN');
        $this->saveReport('PRD-IN', 10);

        $this->stockIn('PRD-IN', 6);
        $this->getJson('/api/restock-report')->assertOk()
            ->assertJsonPath('PRD-IN.qty', 10)
            ->assertJsonPath('PRD-IN.received', 6)
            ->assertJsonPath('PRD-IN.incoming', 4);

        $this->stockIn('PRD-IN', 4);
        $this->getJson('/api/restock-report')->assertOk()->assertJsonMissingPath('PRD-IN');
        $this->assertDatabaseHas('activity_logs', ['action' => 'restock.arrived']);
    }

    public function test_expected_delivery_is_the_saved_day_plus_lead_time_and_late_after_it(): void
    {
        $this->travelTo(Carbon::parse('2026-12-01 04:00:00'));
        $this->product('PRD-LATE', 0, 7);
        $this->saveReport('PRD-LATE', 5);

        $this->getJson('/api/restock-report')->assertOk()
            ->assertJsonPath('PRD-LATE.expectedAt', '2026-12-08')
            ->assertJsonPath('PRD-LATE.late', false);

        $this->travelTo(Carbon::parse('2026-12-10 04:00:00'));
        $this->getJson('/api/restock-report')->assertOk()->assertJsonPath('PRD-LATE.late', true);
    }

    public function test_incoming_stock_that_lifts_the_balance_above_the_low_point_covers_it(): void
    {
        // Low point 10. On hand 2 + incoming 10 = 12 → covered; 2 + 5 = 7 → not yet.
        $this->product('PRD-COVER', 2);
        $this->product('PRD-SHORT', 2);
        $this->saveReport('PRD-COVER', 10);
        $this->saveReport('PRD-SHORT', 5);

        $report = $this->getJson('/api/restock-report')->assertOk()->json();
        $this->assertTrue($report['PRD-COVER']['coversReorderPoint']);
        $this->assertSame(12, $report['PRD-COVER']['balance']);
        $this->assertFalse($report['PRD-SHORT']['coversReorderPoint']);

        // The shelf status stays Low (incoming stock is not on the shelf yet).
        $this->getJson('/api/dashboard/summary')->assertOk();
        $row = collect($this->getJson('/api/safety-stock')->json())->firstWhere('productId', 'PRD-COVER');
        $this->assertSame(10, $row['effectiveLowPoint']);
    }

    public function test_incoming_stock_can_be_cancelled(): void
    {
        $this->product('PRD-CANCEL');
        $this->saveReport('PRD-CANCEL', 8);

        $this->deleteJson('/api/restock-report/PRD-CANCEL')->assertOk()->assertJsonPath('cancelled', true);
        $this->getJson('/api/restock-report')->assertOk()->assertJsonMissingPath('PRD-CANCEL');
        $this->assertDatabaseHas('activity_logs', ['action' => 'restock.cancel']);
        $this->deleteJson('/api/restock-report/PRD-CANCEL')->assertNotFound();
    }
}
