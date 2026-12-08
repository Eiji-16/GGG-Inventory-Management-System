<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** 2026-12-08 (IT experts): each variant gets its own stock, reorder point and status. */
class VariantPolicyTest extends TestCase
{
    use RefreshDatabase;

    private function superAdmin(): User
    {
        return User::factory()->create(['role' => User::ROLE_SUPER_ADMIN, 'status' => User::STATUS_ACTIVE]);
    }

    private function seedKeyboard(): Product
    {
        $product = Product::create(['code' => 'PRD-VK', 'name' => 'Aula Keyboard', 'variants' => ['Pink', 'Black'], 'stock_on_hand' => 0]);
        $day = now('Asia/Manila')->subDays(3)->toDateString();
        foreach ([['Pink', 'Stock In', 20], ['Black', 'Stock In', 10], ['Pink', 'Stock Out', 6], ['Black', 'Stock Out', 2]] as [$variant, $type, $qty]) {
            $this->postJson('/api/stock-movements', [
                'productId' => 'PRD-VK', 'variantName' => $variant, 'type' => $type, 'qty' => $qty, 'unitPrice' => 100, 'date' => $day,
            ])->assertCreated();
        }

        return $product;
    }

    public function test_each_variant_has_its_own_stock_share_and_status(): void
    {
        $this->actingAs($this->superAdmin());
        $this->seedKeyboard();

        $variants = collect($this->getJson('/api/variant-policies')->assertOk()->json('PRD-VK.variants'))->keyBy('name');
        $this->assertSame(14, $variants['Pink']['stock']);
        $this->assertSame(8, $variants['Black']['stock']);
        $this->assertEquals(75.0, $variants['Pink']['sharePct']);   // 6 of 8 sold
        $this->assertEquals(25.0, $variants['Black']['sharePct']);
        $this->assertSame('auto', $variants['Pink']['statusMode']);
        $this->assertNull($variants['Pink']['safetyTyped']);
    }

    public function test_typed_numbers_are_saved_and_change_the_status(): void
    {
        $this->actingAs($this->superAdmin());
        $this->seedKeyboard();

        $this->putJson('/api/variant-policies/PRD-VK', ['variants' => [
            'black' => ['safetyStock' => 2, 'lowPoint' => 9, 'criticalPoint' => 4],   // any capital letters
        ]])->assertOk();

        $black = collect($this->getJson('/api/variant-policies')->json('PRD-VK.variants'))->firstWhere('name', 'Black');
        $this->assertSame(2, $black['safetyTyped']);
        $this->assertSame('manual', $black['statusMode']);
        $this->assertSame(9, $black['lowPoint']);
        $this->assertSame('low', $black['status']);   // 8 in stock, Low at 9

        // Empty = follow the product again.
        $this->putJson('/api/variant-policies/PRD-VK', ['variants' => ['Black' => ['safetyStock' => null, 'lowPoint' => null, 'criticalPoint' => null]]])->assertOk();
        $black = collect($this->getJson('/api/variant-policies')->json('PRD-VK.variants'))->firstWhere('name', 'Black');
        $this->assertNull($black['safetyTyped']);
        $this->assertSame('auto', $black['statusMode']);
    }

    public function test_rules_and_roles(): void
    {
        $this->actingAs($this->superAdmin());
        $this->seedKeyboard();

        $this->putJson('/api/variant-policies/PRD-VK', ['variants' => ['Green' => ['safetyStock' => 1]]])->assertUnprocessable();
        $this->putJson('/api/variant-policies/PRD-VK', ['variants' => ['Pink' => ['lowPoint' => 5]]])->assertUnprocessable();
        $this->putJson('/api/variant-policies/PRD-VK', ['variants' => ['Pink' => ['lowPoint' => 3, 'criticalPoint' => 5]]])->assertUnprocessable();

        $staff = User::factory()->create(['role' => User::ROLE_STAFF, 'status' => User::STATUS_ACTIVE]);
        $this->actingAs($staff)->putJson('/api/variant-policies/PRD-VK', ['variants' => []])->assertForbidden();
        $this->actingAs($staff)->getJson('/api/variant-policies')->assertOk();
    }
}
