<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\StockMovement;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * 2026-12-05 (team): the product's Selling price. The team's test: sell 1 at
 * ₱10, change the price to ₱12, sell 1, change back to ₱10, sell 1 → three
 * sales at 10, 12, 10 in that order; changing the price never changes a past sale.
 */
class SellingPriceTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    private function setPrice(string $code, ?float $price): void
    {
        $response = $this->putJson("/api/products/{$code}", ['sellingPrice' => $price])->assertOk();
        // JSON sends 10.0 as 10, so compare the value, not the exact type.
        $this->assertEquals($price, $response->json('sellingPrice'));
    }

    private function sell(string $code, float $price, int $sourceId): void
    {
        // Like Stock Control's quick − button: the screen sends the product's
        // Selling price as the sale's unit price, each sale its own row.
        $this->postJson('/api/stock-movements', [
            'productId' => $code, 'type' => 'Stock Out', 'qty' => 1, 'unitPrice' => $price,
            'date' => '2026-12-05', 'mergeSameDay' => false, 'sourceMovementId' => $sourceId,
        ])->assertSuccessful();
    }

    public function test_changing_the_selling_price_never_changes_past_sales(): void
    {
        $this->travelTo(Carbon::parse('2026-12-05 03:30:00'));
        $product = Product::create(['code' => 'PRD-F8', 'name' => 'Poco F8 Ultra', 'stock_on_hand' => 0]);
        $this->postJson('/api/stock-movements', [
            'productId' => 'PRD-F8', 'type' => 'Stock In', 'qty' => 50, 'unitPrice' => 8, 'date' => '2026-12-05',
        ])->assertSuccessful();
        $source = (int) StockMovement::where('product_id', $product->id)->value('id');

        $this->setPrice('PRD-F8', 10);
        $this->sell('PRD-F8', 10, $source);
        $this->setPrice('PRD-F8', 12);
        $this->sell('PRD-F8', 12, $source);
        $this->setPrice('PRD-F8', 10);
        $this->sell('PRD-F8', 10, $source);

        $prices = StockMovement::where('product_id', $product->id)->where('movement_type', 'out')
            ->orderBy('id')->pluck('unit_price')->map(fn ($p) => (float) $p)->all();
        $this->assertSame([10.0, 12.0, 10.0], $prices);
        $this->assertSame(47, $product->fresh()->stock_on_hand);
        $this->assertDatabaseHas('activity_logs', ['action' => 'product.selling_price']);
    }

    public function test_selling_price_is_saved_on_create_shown_in_the_list_and_can_be_cleared(): void
    {
        $this->postJson('/api/products', ['name' => 'Key Set', 'sellingPrice' => 25.5])
            ->assertCreated()
            ->assertJsonPath('sellingPrice', 25.5);
        $code = Product::where('name', 'Key Set')->value('code');

        $listed = collect($this->getJson('/api/products')->json())->firstWhere('id', $code);
        $this->assertEquals(25.5, $listed['sellingPrice']);

        $this->setPrice($code, null);
        // Left out = kept.
        $this->putJson("/api/products/{$code}", ['category' => 'Parts'])->assertOk()->assertJsonPath('sellingPrice', null);
    }

    public function test_use_for_new_sales_from_the_edit_window_keeps_the_past_sale(): void
    {
        // Stock Control "Edit this past entry" → price 10 → 12 → "Use for new sales":
        // the screen saves the Selling price and leaves the old sale at 10.
        $this->travelTo(Carbon::parse('2026-12-05 03:30:00'));
        $product = Product::create(['code' => 'PRD-E', 'name' => 'Edit Window Item', 'stock_on_hand' => 0]);
        $this->postJson('/api/stock-movements', [
            'productId' => 'PRD-E', 'type' => 'Stock In', 'qty' => 5, 'unitPrice' => 6, 'date' => '2026-12-05',
        ])->assertSuccessful();
        $source = (int) StockMovement::where('product_id', $product->id)->value('id');
        $this->sell('PRD-E', 10, $source);

        $this->putJson('/api/products/PRD-E/selling-price', ['sellingPrice' => 12])
            ->assertOk()
            ->assertJsonPath('sellingPrice', 12);
        $this->sell('PRD-E', 12, $source);

        $prices = StockMovement::where('product_id', $product->id)->where('movement_type', 'out')
            ->orderBy('id')->pluck('unit_price')->map(fn ($p) => (float) $p)->all();
        $this->assertSame([10.0, 12.0], $prices);
        $this->assertDatabaseHas('activity_logs', ['action' => 'product.selling_price']);
        $this->putJson('/api/products/PRD-E/selling-price', ['sellingPrice' => -1])->assertUnprocessable();
    }
}
