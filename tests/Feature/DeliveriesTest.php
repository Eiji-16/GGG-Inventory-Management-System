<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\SafetyStock;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * 2026-12-05: Reorder List → Deliveries table. Every arrival (Stock In) is
 * listed; one that counted toward a Restock Report shows its requested date,
 * and Undo takes it back out and puts the quantity back to Incoming.
 */
class DeliveriesTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function product(string $code, int $stock = 0): Product
    {
        $product = Product::create(['code' => $code, 'name' => "Product {$code}", 'stock_on_hand' => $stock]);
        SafetyStock::create([
            'product_id' => $product->id, 'safety_stock' => 3, 'lead_time_days' => 7,
            'status_mode' => 'manual', 'low_point' => 10, 'critical_point' => 5,
        ]);

        return $product;
    }

    private function stockIn(string $code, int $qty, float $price = 10): void
    {
        $this->postJson('/api/stock-movements', [
            'unitPrice' => $price, 'productId' => $code, 'type' => 'Stock In', 'qty' => $qty,
            'date' => now('Asia/Manila')->toDateString(),
        ])->assertCreated();
    }

    private function delivery(string $code): array
    {
        return collect($this->getJson('/api/deliveries')->assertOk()->json('received'))->firstWhere('productId', $code);
    }

    public function test_undo_a_partial_delivery_puts_it_back_to_incoming(): void
    {
        $product = $this->product('PRD-A');
        $this->postJson('/api/restock-report', ['items' => [['productId' => 'PRD-A', 'qty' => 10]]])->assertOk();
        $this->stockIn('PRD-A', 6);

        $row = $this->delivery('PRD-A');
        $this->assertSame(6, $row['qty']);
        $this->assertTrue($row['fromRestockReport']);
        $this->assertNotNull($row['requestedAt']);
        $this->assertTrue($row['canUndo']);

        $this->postJson("/api/deliveries/{$row['id']}/undo")->assertOk()->assertJsonPath('backToIncoming', true);

        $this->assertSame(0, $product->fresh()->stock_on_hand);
        $this->getJson('/api/restock-report')->assertJsonPath('PRD-A.received', 0)->assertJsonPath('PRD-A.incoming', 10);
        $this->assertNotNull($this->delivery('PRD-A')['undone']);   // stays listed as undone
        $this->assertDatabaseHas('activity_logs', ['action' => 'restock.undo']);
    }

    public function test_undo_a_delivery_that_closed_the_line_opens_it_again(): void
    {
        $this->product('PRD-B');
        $this->postJson('/api/restock-report', ['items' => [['productId' => 'PRD-B', 'qty' => 5]]])->assertOk();
        $this->stockIn('PRD-B', 5);
        $this->getJson('/api/restock-report')->assertJsonMissingPath('PRD-B');   // fully arrived

        $this->postJson('/api/deliveries/'.$this->delivery('PRD-B')['id'].'/undo')->assertOk();

        $this->getJson('/api/restock-report')->assertJsonPath('PRD-B.qty', 5)->assertJsonPath('PRD-B.incoming', 5);
    }

    public function test_undo_is_refused_when_the_units_were_already_sold(): void
    {
        $product = $this->product('PRD-C');
        $this->stockIn('PRD-C', 5);
        $this->postJson('/api/stock-movements', [
            'unitPrice' => 20, 'productId' => 'PRD-C', 'type' => 'Stock Out', 'qty' => 4,
            'date' => now('Asia/Manila')->toDateString(),
        ])->assertCreated();

        $row = $this->delivery('PRD-C');
        $this->assertFalse($row['canUndo']);
        $this->postJson("/api/deliveries/{$row['id']}/undo")->assertUnprocessable();
        $this->assertSame(1, $product->fresh()->stock_on_hand);
    }

    public function test_a_plain_stock_in_is_listed_and_undo_just_removes_it(): void
    {
        $product = $this->product('PRD-D');
        $this->stockIn('PRD-D', 3);

        $row = $this->delivery('PRD-D');
        $this->assertFalse($row['fromRestockReport']);
        $this->postJson("/api/deliveries/{$row['id']}/undo")->assertOk()->assertJsonPath('backToIncoming', false);
        $this->assertSame(0, $product->fresh()->stock_on_hand);
        $this->assertSoftDeleted('stock_movements', ['id' => $row['id']]);
    }
}
