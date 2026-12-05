<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\TestCase;

/** 2026-12-05: per-user "new" entries in Stock Control → History. */
class StockReadTest extends TestCase
{
    use RefreshDatabase;

    public function test_read_state_is_per_user_and_can_mark_one_or_all(): void
    {
        $this->travelTo(Carbon::parse('2026-12-05 04:00:00'));
        $ana = User::factory()->create(['role' => User::ROLE_SUPER_ADMIN, 'status' => User::STATUS_ACTIVE]);
        $ben = User::factory()->create(['role' => User::ROLE_SUPER_ADMIN, 'status' => User::STATUS_ACTIVE]);

        // First visit: everything before now counts as read.
        $first = $this->actingAs($ana)->getJson('/api/stock-read')->assertOk()->json();
        $this->assertSame([], $first['readIds']);
        $this->assertNotEmpty($first['readAt']);

        $this->actingAs($ana)->putJson('/api/stock-read', ['id' => 7])->assertOk()->assertJsonPath('readIds', [7]);
        $this->actingAs($ana)->putJson('/api/stock-read', ['id' => 7])->assertJsonPath('readIds', [7]);   // no duplicates
        $this->actingAs($ben)->getJson('/api/stock-read')->assertJsonPath('readIds', []);              // Ben's own state

        $this->travelTo(Carbon::parse('2026-12-05 05:00:00'));
        $all = $this->actingAs($ana)->putJson('/api/stock-read', ['all' => true])->assertOk()->json();
        $this->assertSame([], $all['readIds']);
        $this->assertTrue(Carbon::parse($all['readAt'])->gt(Carbon::parse($first['readAt'])));

        $this->actingAs($ana)->putJson('/api/stock-read', [])->assertUnprocessable();
    }
}
