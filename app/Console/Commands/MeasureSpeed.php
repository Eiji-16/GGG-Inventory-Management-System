<?php

namespace App\Console\Commands;

use App\Http\Controllers\DashboardSummaryController;
use App\Http\Controllers\DataVersionController;
use App\Http\Controllers\ForecastController;
use App\Http\Controllers\ProductController;
use App\Http\Controllers\ReportController;
use App\Http\Controllers\SafetyStockController;
use App\Http\Controllers\StockMovementController;
use App\Http\Controllers\SupplierController;
use App\Http\Controllers\TrashBinController;
use App\Models\Product;
use App\Models\StockMovement;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;

/**
 * Phase 10 (2026-12-04): measure before making anything faster.
 *
 *   php artisan perf:measure
 *
 * READ-ONLY: it only reads, the same way the screens do (signed in as the
 * first active Super Admin, without going through the browser). For each
 * main API call it prints the time, the size of the answer and how many
 * database queries it made, slowest first, so the slowest one is fixed first.
 */
class MeasureSpeed extends Command
{
    protected $signature = 'perf:measure {--runs=1 : Run each call this many times and show the average}';

    protected $description = 'Time the main API calls (read-only) to find what is slow';

    public function handle(): int
    {
        $user = User::query()->where('role', 'super_admin')->where('status', 'active')->first();
        if ($user === null) {
            $this->error('No active Super Admin account found.');

            return self::FAILURE;
        }
        Auth::guard('web')->setUser($user);

        $today = now(config('app.business_timezone', 'Asia/Manila'))->toDateString();
        $eightWeeks = now(config('app.business_timezone', 'Asia/Manila'))->startOfWeek()->subWeeks(7)->toDateString();
        $soldProduct = StockMovement::query()->where('movement_type', 'out')->value('product_id');
        $forecastCode = $soldProduct ? Product::whereKey($soldProduct)->value('code') : Product::query()->value('code');

        $this->info(sprintf('Data: %s products, %s stock entries, %s activity log rows.',
            number_format(Product::count()), number_format(StockMovement::count()), number_format(DB::table('activity_logs')->count())));

        $calls = [
            'GET /api/products' => fn () => app()->call([app(ProductController::class), 'index']),
            'GET /api/stock-movements' => fn () => app()->call([app(StockMovementController::class), 'index']),
            'GET /api/dashboard/summary' => fn () => app()->call(app(DashboardSummaryController::class)),
            'GET /api/reports (last 8 weeks, screen)' => fn () => app()->call([app(ReportController::class), 'index'], ['request' => $this->request(['from' => $eightWeeks, 'to' => $today])]),
            'GET /api/reports (All records export)' => fn () => app()->call([app(ReportController::class), 'index'], ['request' => $this->request(['to' => $today])]),
            'GET /api/safety-stock' => fn () => app()->call([app(SafetyStockController::class), 'index']),
            'GET /api/data-version (auto-refresh check)' => fn () => app()->call(app(DataVersionController::class)),
            'GET /api/restock-report' => fn () => app()->call([app(StockMovementController::class), 'restockReport']),
            'GET /api/suppliers' => fn () => app()->call([app(SupplierController::class), 'index'], ['request' => $this->request([])]),
            'GET /api/trash' => fn () => app()->call([app(TrashBinController::class), 'index'], ['request' => $this->request([])]),
            'GET /api/forecasts/methods (one product)' => fn () => app()->call([app(ForecastController::class), 'methods'], ['request' => $this->request(['product' => $forecastCode])]),
        ];

        // Each Reports section on its own (8 weeks, like the screen), to see which part is slow.
        foreach (['stockSummary', 'stockMovement', 'topMoving', 'fastSlowMoving', 'demandForecast', 'autoCalculator', 'inventoryAging', 'reorderPoint'] as $section) {
            $calls["  reports section: {$section}"] = fn () => app()->call([app(ReportController::class), 'index'], ['request' => $this->request(['from' => $eightWeeks, 'to' => $today, 'sections' => $section])]);
        }

        $runs = max(1, (int) $this->option('runs'));
        $rows = [];
        foreach ($calls as $name => $call) {
            $times = [];
            $size = 0;
            $queries = 0;
            $status = 'ok';
            for ($i = 0; $i < $runs; $i++) {
                DB::flushQueryLog();
                DB::enableQueryLog();
                $start = microtime(true);
                try {
                    $response = $call();
                    $body = method_exists($response, 'getContent') ? (string) $response->getContent() : json_encode($response);
                    $size = strlen($body);
                } catch (\Throwable $e) {
                    $status = mb_substr(class_basename($e).': '.$e->getMessage(), 0, 60);
                }
                $times[] = (microtime(true) - $start) * 1000;
                $queries = count(DB::getQueryLog());
                DB::disableQueryLog();
            }
            $rows[] = [$name, round(array_sum($times) / count($times)), round($size / 1024, 1), $queries, $status];
        }

        usort($rows, fn ($a, $b) => $b[1] <=> $a[1]);
        $this->table(['API call', 'Time (ms)', 'Size (KB)', 'DB queries', 'Result'], $rows);
        $this->line('Slowest first. Copy this table into the chat.');

        return self::SUCCESS;
    }

    private function request(array $query): Request
    {
        $request = Request::create('/', 'GET', array_filter($query, fn ($value) => $value !== null));
        $request->headers->set('Accept', 'application/json');
        $user = Auth::guard('web')->user();
        $request->setUserResolver(fn () => $user);
        $this->laravel->instance('request', $request);

        return $request;
    }
}
