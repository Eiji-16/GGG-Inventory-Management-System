<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\StockMovement;
use App\Models\Supplier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * 2026-12-05 (Phase 13): overall product import from Excel. Preview first
 * (nothing saved), unknown suppliers listed as problems, duplicates skipped,
 * opening stock saved as a Stock In, Super Admin only.
 */
class ProductImportTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi {
        setUp as signInAsSuperAdmin;
    }

    private function rows(): array
    {
        return [
            ['row' => 2, 'name' => 'Key Set A', 'category' => 'Parts', 'supplier' => 'acme music', 'unitCost' => '12.50', 'openingStock' => '20', 'packSize' => '6', 'variants' => 'White, Black, white'],
            ['row' => 3, 'name' => 'Hammer Felt', 'category' => 'Parts'],
            ['row' => 4, 'name' => 'String C4', 'supplier' => 'Nobody Supplies'],          // unknown supplier
            ['row' => 5, 'name' => '', 'category' => 'Parts'],                              // no name
            ['row' => 6, 'name' => 'Pedal', 'openingStock' => '2.5'],                       // not whole
            ['row' => 7, 'name' => 'Old Bench'],                                            // already saved
            ['row' => 8, 'name' => 'hammer felt ', 'category' => 'parts'],                   // same as row 3
        ];
    }

    protected function setUp(): void
    {
        $this->signInAsSuperAdmin();   // runs parent::setUp() too
        Supplier::create(['name' => 'Acme Music', 'company' => 'Acme Music']);
        Product::create(['code' => 'PRD-1000', 'name' => 'Old Bench', 'stock_on_hand' => 0]);
    }

    public function test_preview_checks_every_row_and_saves_nothing(): void
    {
        $response = $this->postJson('/api/products/import', ['rows' => $this->rows(), 'commit' => false])
            ->assertOk()
            ->assertJsonPath('summary.rows', 7)
            ->assertJsonPath('summary.ready', 2)
            ->assertJsonPath('summary.errors', 3)
            ->assertJsonPath('summary.skipped', 2)
            ->assertJsonPath('summary.openingStock', 20);

        $issues = collect($response->json('issues'))->keyBy('row');
        $this->assertStringContainsString('was not found', $issues[4]['message']);
        $this->assertStringContainsString('Product name is empty', $issues[5]['message']);
        $this->assertStringContainsString('whole number', $issues[6]['message']);
        $this->assertStringContainsString('PRD-1000', $issues[7]['message']);
        $this->assertStringContainsString('row 3', $issues[8]['message']);

        $this->assertSame(1, Product::count());   // nothing saved
    }

    public function test_commit_saves_the_ready_rows_with_opening_stock(): void
    {
        $this->postJson('/api/products/import', ['rows' => $this->rows(), 'commit' => true])
            ->assertOk()
            ->assertJsonPath('saved', 2);

        $keys = Product::where('name', 'Key Set A')->firstOrFail();
        $this->assertSame(20, $keys->stock_on_hand);
        $this->assertEquals(Supplier::where('name', 'Acme Music')->value('id'), $keys->supplier_id);
        $this->assertSame(['White', 'Black'], $keys->variants);
        $this->assertMatchesRegularExpression('/^PRD-\d{4,}$/', $keys->code);

        $entry = StockMovement::where('product_id', $keys->id)->firstOrFail();
        $this->assertSame('in', $entry->movement_type);
        $this->assertSame(20, (int) $entry->qty);
        $this->assertEquals(12.5, (float) $entry->unit_price);
        $this->assertSame('Opening stock (product import)', $entry->notes);

        // No opening stock = no Stock In entry.
        $felt = Product::where('name', 'Hammer Felt')->firstOrFail();
        $this->assertSame(0, StockMovement::where('product_id', $felt->id)->count());

        $this->assertDatabaseHas('activity_logs', ['action' => 'product.import']);
        // No supplier was created for the unknown name.
        $this->assertSame(0, Supplier::where('name', 'Nobody Supplies')->count());

        // Importing the same file again skips what is now saved.
        $this->postJson('/api/products/import', ['rows' => $this->rows(), 'commit' => false])
            ->assertJsonPath('summary.ready', 0);
    }

    public function test_only_the_super_admin_can_import(): void
    {
        $this->actingAs(User::factory()->make(['role' => User::ROLE_ADMIN, 'status' => User::STATUS_ACTIVE]));

        $this->postJson('/api/products/import', ['rows' => $this->rows(), 'commit' => true])->assertForbidden();
        $this->assertSame(1, Product::count());
    }
}
