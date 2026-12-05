<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\StockMovement;
use App\Services\SalesForecastService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\Concerns\AuthenticatesBusinessApi;
use Tests\TestCase;

/**
 * 2026-12-05 (client's PDF "What Demand Data to Use", team: automatic): a
 * product with no hand choice uses the formula its demand profile points to;
 * a hand choice always wins; New without a similar product → Weighted Moving Average.
 */
class ForecastProfilesTest extends TestCase
{
    use RefreshDatabase;
    // The trait signs in inside its own setUp(); keep it under another name
    // so this class's setUp() can run it first (it was skipped → 401).
    use AuthenticatesBusinessApi {
        setUp as signInSetUp;
    }

    protected function setUp(): void
    {
        $this->signInSetUp();
        config(['forecast.auto_profile' => true]);
        $this->travelTo(Carbon::parse('2026-12-15 04:00:00'));
    }

    private function product(string $code, array $sales = []): Product
    {
        $product = Product::create(['code' => $code, 'name' => "Product {$code}", 'stock_on_hand' => 40]);
        foreach ($sales as $date => $qty) {
            StockMovement::create([
                'product_id' => $product->id, 'product_name' => $product->name, 'movement_type' => 'out',
                'is_adjustment' => false, 'qty' => $qty, 'remaining_stock' => 40, 'movement_date' => $date,
            ]);
        }

        return $product;
    }

    private function forecast(string $code): array
    {
        return $this->postJson('/api/forecasts', ['productId' => $code, 'periodType' => 'month'])->assertOk()->json();
    }

    public function test_a_steady_product_uses_the_average_of_all_past_months(): void
    {
        $this->product('PRD-S', ['2026-06-10' => 10, '2026-07-10' => 11, '2026-08-10' => 9, '2026-09-10' => 10, '2026-10-10' => 12, '2026-11-10' => 10]);

        $result = $this->forecast('PRD-S');
        $this->assertSame('average', $result['method']);
        $this->assertSame('auto', $result['methodSource']);
        $this->assertSame('steady', $result['profile']['primary']);
        $this->assertStringStartsWith('Steady:', $result['profile']['reason']);
        $this->assertEquals(10.3, $result['baseForecast']);                     // 62 ÷ 6
    }

    public function test_a_trending_product_uses_the_trend_line_and_a_hand_choice_wins(): void
    {
        $this->product('PRD-T', ['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90]);

        $auto = $this->forecast('PRD-T');
        $this->assertSame('regression', $auto['method']);
        $this->assertSame('trending_up', $auto['profile']['primary']);
        $this->assertEquals(120, $auto['baseForecast']);                        // line 30, 60, 90 → 120

        $this->putJson('/api/forecasts/methods/PRD-T', ['method' => 'wma'])->assertOk()->assertJsonPath('chosen', 'wma');
        $hand = $this->forecast('PRD-T');
        $this->assertSame('manual', $hand['methodSource']);
        $this->assertEquals(70, $hand['baseForecast']);                         // (30 + 120 + 270) ÷ 6

        $this->putJson('/api/forecasts/methods/PRD-T', ['method' => 'auto'])->assertOk()->assertJsonPath('chosen', 'auto');
        $this->assertEquals(120, $this->forecast('PRD-T')['baseForecast']);
    }

    public function test_a_new_product_uses_the_similar_product_if_set_else_the_weighted_moving_average(): void
    {
        $this->product('PRD-11', ['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90]);   // trend → 120
        $new = $this->product('PRD-12', ['2026-11-10' => 20]);                                       // 1 month

        $plain = $this->forecast('PRD-12');
        $this->assertSame('new', $plain['profile']['primary']);
        $this->assertSame('wma', $plain['method']);
        $this->assertEquals(20, $plain['baseForecast']);

        $new->forceFill(['similar_product_id' => Product::where('code', 'PRD-11')->value('id'), 'similar_factor_pct' => 50])->save();
        $borrowed = $this->forecast('PRD-12');
        $this->assertSame('similar', $borrowed['method']);
        $this->assertSame('auto', $borrowed['methodSource']);
    }

    public function test_the_formula_list_shows_the_automatic_choice_and_the_rules(): void
    {
        $this->product('PRD-T', ['2026-09-10' => 30, '2026-10-10' => 60, '2026-11-10' => 90]);

        $data = $this->getJson('/api/forecasts/methods?product=PRD-T')->assertOk()->json();
        $this->assertSame('auto', $data['chosen']);
        $this->assertTrue($data['autoOn']);
        $this->assertSame('regression', $data['inUse']);
        $this->assertSame(['New', 'Seasonal', 'Trending up / down', 'Steady', 'Jumpy'], array_column($data['rules'], 'label'));
        $this->assertSame(SalesForecastService::PROFILE_RULES['steadyUnderPct'], 25);
    }
}
