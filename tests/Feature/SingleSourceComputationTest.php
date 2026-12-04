<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\SafetyStock;
use App\Models\StockMovement;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * Phase 5 (2026-12-04, IT experts): one place for computations. The server
 * sends each product's reorder point and Low / Critical levels with
 * /api/safety-stock, and the screens show them as they are. These are the
 * same three rules the screens used to work out themselves.
 */
class SingleSourceComputationTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function row(string $code): array
    {
        return collect($this->getJson('/api/safety-stock')->assertOk()->json())->firstWhere('productId', $code);
    }

    private function sold(Product $product, int $qty): void
    {
        StockMovement::create([
            'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
            'is_adjustment' => false, 'qty' => $qty, 'remaining_stock' => 0, 'movement_date' => now()->toDateString(),
        ]);
    }

    public function test_no_policy_uses_the_default_low_ten_and_critical_five(): void
    {
        Product::create(['code' => 'PRD-NEW', 'name' => 'New Product', 'stock_on_hand' => 8]);

        $row = $this->row('PRD-NEW');
        $this->assertSame('manual', $row['effectiveStatusMode']);
        $this->assertSame(10, $row['effectiveLowPoint']);
        $this->assertSame(5, $row['effectiveCriticalPoint']);
    }

    public function test_formula_policy_uses_the_reorder_point_and_safety_stock(): void
    {
        // 730 sold in 12 months = 2 a day; safety 4 + 2 × 10 days = 24.
        $product = Product::create(['code' => 'PRD-AUTO', 'name' => 'Formula Product', 'stock_on_hand' => 30]);
        SafetyStock::create(['product_id' => $product->id, 'safety_stock' => 4, 'lead_time_days' => 10, 'status_mode' => 'auto']);
        $this->sold($product, 730);

        $row = $this->row('PRD-AUTO');
        $this->assertSame(24, $row['reorderPoint']);
        $this->assertSame('auto', $row['effectiveStatusMode']);
        $this->assertSame(24, $row['effectiveLowPoint']);
        $this->assertSame(4, $row['effectiveCriticalPoint']);
    }

    public function test_manual_policy_uses_the_typed_levels(): void
    {
        $product = Product::create(['code' => 'PRD-MAN', 'name' => 'Manual Product', 'stock_on_hand' => 30]);
        SafetyStock::create([
            'product_id' => $product->id, 'safety_stock' => 4, 'lead_time_days' => 10,
            'status_mode' => 'manual', 'low_point' => 15, 'critical_point' => 6,
        ]);

        $row = $this->row('PRD-MAN');
        $this->assertSame('manual', $row['effectiveStatusMode']);
        $this->assertSame(15, $row['effectiveLowPoint']);
        $this->assertSame(6, $row['effectiveCriticalPoint']);
    }
}
