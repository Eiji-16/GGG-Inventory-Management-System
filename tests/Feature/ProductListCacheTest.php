<?php

namespace Tests\Feature;

use App\Models\Product;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/** 2026-12-08 (IT experts "Faster Loading"): the product list is reused until the data changes. */
class ProductListCacheTest extends TestCase
{
    use RefreshDatabase;
    use AuthenticatesBusinessApi;

    public function test_the_list_is_reused_until_a_stock_entry_changes_the_data(): void
    {
        config([
            'performance.product_list_cache' => true,
            'performance.product_list_cache_store' => 'array',
        ]);
        Product::create(['code' => 'PRD-C1', 'name' => 'Cache Item', 'stock_on_hand' => 0]);

        $first = $this->getJson('/api/products')->assertOk();
        $this->assertNull($first->headers->get('X-Product-List'));
        $this->assertSame('Cache Item', $first->json('0.name'));

        $second = $this->getJson('/api/products')->assertOk();
        $this->assertSame('cached', $second->headers->get('X-Product-List'));
        $this->assertSame($first->json(), $second->json());

        // A stock entry changes the data fingerprint → the list is worked out again with the new stock.
        $this->postJson('/api/stock-movements', ['unitPrice' => 10, 'productId' => 'PRD-C1', 'type' => 'Stock In', 'qty' => 3])->assertCreated();
        $third = $this->getJson('/api/products')->assertOk();
        $this->assertNull($third->headers->get('X-Product-List'));
        $this->assertSame(3, (int) $third->json('0.stock'));
    }

    public function test_the_cache_can_be_turned_off(): void
    {
        config(['performance.product_list_cache' => false]);
        Product::create(['code' => 'PRD-C2', 'name' => 'No Cache Item', 'stock_on_hand' => 0]);

        $this->getJson('/api/products')->assertOk();
        $this->assertNull($this->getJson('/api/products')->headers->get('X-Product-List'));
    }
}
