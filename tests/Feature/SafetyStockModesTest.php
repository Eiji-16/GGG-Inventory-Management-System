<?php

namespace Tests\Feature;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\SafetyStock;
use App\Models\StockMovement;
use App\Services\ReorderPointService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * Phase 8 (2026-12-04): safety stock Typed / Calculated (professor's PDF
 * formula) / Days, one service level in Settings, and pack size rounding.
 */
class SafetyStockModesTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function row(string $code): array
    {
        return collect($this->getJson('/api/safety-stock')->assertOk()->json())->firstWhere('productId', $code);
    }

    /** Sep 30 units (1/day), Oct 62 (2/day), Nov 90 (3/day): average 2, spread 1. */
    private function productWithThreeMonths(string $code, array $policy = []): Product
    {
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
        $product = Product::create(['code' => $code, 'name' => "Product {$code}", 'stock_on_hand' => 50]);
        SafetyStock::create(['product_id' => $product->id, 'safety_stock' => 9, 'lead_time_days' => 4] + $policy);
        foreach (['2026-09-10' => 30, '2026-10-10' => 62, '2026-11-10' => 90] as $date => $qty) {
            StockMovement::create([
                'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
                'is_adjustment' => false, 'qty' => $qty, 'remaining_stock' => 50, 'movement_date' => $date,
            ]);
        }

        return $product;
    }

    public function test_typed_is_the_default_and_nothing_changes(): void
    {
        $this->productWithThreeMonths('PRD-TYPED');

        $row = $this->row('PRD-TYPED');
        $this->assertSame('typed', $row['safetyMode']);
        $this->assertSame(9, $row['safetyStock']);
        $this->assertSame(9, $row['effectiveSafetyStock']);
    }

    public function test_calculated_safety_stock_follows_the_pdf_formula_and_the_service_level(): void
    {
        $this->productWithThreeMonths('PRD-CALC', ['safety_mode' => 'calculated']);

        // 95% → Z 1.65 × √(4 days × 1²) = 3.3 → 4 units (no recorded deliveries: lead-time spread 0).
        $row = $this->row('PRD-CALC');
        $this->assertSame(4, $row['calculatedSafety']['units']);
        $this->assertSame(4, $row['effectiveSafetyStock']);
        $this->assertEquals(2, $row['calculatedSafety']['averageDaily']);
        $this->assertEquals(1, $row['calculatedSafety']['dailySpread']);
        $this->assertSame(4, $row['effectiveCriticalPoint']);   // Formula status: Critical at safety stock

        // 99% → Z 2.33 × 2 = 4.66 → 5.
        $this->putJson('/api/safety-stock', [
            'serviceLevel' => '99',
            'policies' => [['productId' => 'PRD-CALC', 'safetyStock' => 9, 'leadTimeDays' => 4]],
        ])->assertOk();
        $this->assertSame(5, $this->row('PRD-CALC')['calculatedSafety']['units']);
        $this->assertSame('99', $this->row('PRD-CALC')['serviceLevel']);
    }

    public function test_real_deliveries_add_the_lead_time_spread(): void
    {
        $product = $this->productWithThreeMonths('PRD-REAL', ['safety_mode' => 'calculated']);
        foreach ([4, 6] as $days) {
            ActivityLog::create(['action' => 'restock.arrived', 'description' => 'arrived', 'icon' => 'boxes',
                'meta' => ['productId' => $product->code, 'leadTimeDays' => $days]]);
        }

        // Lead time 5 ± 1.41: 1.65 × √(5 × 1² + 2² × 2) = 1.65 × √13 = 5.95 → 6.
        $calc = $this->row('PRD-REAL')['calculatedSafety'];
        $this->assertSame(6, $calc['units']);
        $this->assertSame(2, $calc['deliveries']);
        $this->assertEquals(5, $calc['averageLeadTime']);
    }

    public function test_not_enough_months_falls_back_to_the_typed_number(): void
    {
        $product = Product::create(['code' => 'PRD-NEW', 'name' => 'New', 'stock_on_hand' => 5]);
        SafetyStock::create(['product_id' => $product->id, 'safety_stock' => 7, 'lead_time_days' => 4, 'safety_mode' => 'calculated']);

        $row = $this->row('PRD-NEW');
        $this->assertNull($row['calculatedSafety']['units']);
        $this->assertNotNull($row['calculatedSafety']['reason']);
        $this->assertSame(7, $row['effectiveSafetyStock']);
    }

    public function test_days_of_stock_become_units_and_are_saved_from_the_policy(): void
    {
        // 365 sold in 12 months = 1 a day; 5 days → 5 units; reorder point 5 + 1 × 7 = 12.
        $product = Product::create(['code' => 'PRD-DAYS', 'name' => 'Days', 'stock_on_hand' => 30]);
        SafetyStock::create(['product_id' => $product->id, 'safety_stock' => 2, 'lead_time_days' => 7]);
        StockMovement::create([
            'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
            'is_adjustment' => false, 'qty' => 365, 'remaining_stock' => 30, 'movement_date' => now()->toDateString(),
        ]);

        $this->putJson('/api/safety-stock', ['policies' => [[
            'productId' => 'PRD-DAYS', 'safetyStock' => 2, 'leadTimeDays' => 7, 'statusMode' => 'auto',
            'safetyMode' => 'days', 'safetyDays' => 5,
        ]]])->assertOk();

        $row = $this->row('PRD-DAYS');
        $this->assertSame('days', $row['safetyMode']);
        $this->assertEquals(5, $row['safetyDays']);
        $this->assertSame(5, $row['effectiveSafetyStock']);
        $this->assertSame(12, $row['reorderPoint']);

        // Days mode needs the days.
        $this->putJson('/api/safety-stock', ['policies' => [[
            'productId' => 'PRD-DAYS', 'safetyStock' => 2, 'safetyMode' => 'days', 'safetyDays' => null,
        ]]])->assertUnprocessable();
    }

    public function test_pack_size_rounding_and_product_fields(): void
    {
        $this->assertSame(192, ReorderPointService::roundToPack(179, 24, null));   // PDF example: cases of 24
        $this->assertSame(72, ReorderPointService::roundToPack(10, 24, 50));       // minimum 50 → 3 packs
        $this->assertSame(50, ReorderPointService::roundToPack(30, null, 50));
        $this->assertSame(30, ReorderPointService::roundToPack(30, null, null));

        $created = $this->postJson('/api/products', ['name' => 'Pack Product', 'packSize' => 24, 'minOrderQty' => 50])
            ->assertCreated()->json();
        $this->assertSame(24, $created['packSize']);
        $this->assertSame(50, $created['minOrderQty']);

        $this->putJson("/api/products/{$created['id']}", ['name' => 'Pack Product', 'packSize' => null])
            ->assertOk()
            ->assertJsonPath('packSize', null)
            ->assertJsonPath('minOrderQty', 50);
    }
}
