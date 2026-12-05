<?php

namespace App\Console\Commands;

use App\Models\Product;
use App\Services\SalesForecastService;
use Illuminate\Console\Command;
use Illuminate\Validation\ValidationException;

/**
 * 2026-12-05 (team): before switching to the automatic formula, compare the
 * old monthly forecast (Weighted Moving Average, or the product's hand choice)
 * with the new one (formula picked from the demand profile).
 *
 *   php artisan forecast:compare                 big changes only (30%+ and 5+ units)
 *   php artisan forecast:compare --all           every product
 *   php artisan forecast:compare --min-pct=20    another % for "big"
 *
 * READ-ONLY: it only works numbers out; nothing is saved. Also writes
 * storage/app/forecast-compare.csv (every product) for Excel.
 */
class CompareForecasts extends Command
{
    protected $signature = 'forecast:compare {--all : List every product, not only the big changes} {--min-pct=30 : A change this % or more counts as big} {--min-units=5 : ...and at least this many units}';

    protected $description = 'Compare old (Weighted Moving Average) and new (automatic demand profile) monthly forecasts — read-only';

    public function handle(SalesForecastService $forecaster): int
    {
        $minPct = (float) $this->option('min-pct');
        $minUnits = (float) $this->option('min-units');
        $original = config('forecast.auto_profile');
        $rows = [];
        $skipped = 0;

        Product::query()->withoutPhoto()->orderBy('name')->chunk(200, function ($products) use ($forecaster, &$rows, &$skipped): void {
            foreach ($products as $product) {
                try {
                    config(['forecast.auto_profile' => false]);
                    $old = $forecaster->forecast($product, 'month');
                    config(['forecast.auto_profile' => true]);
                    $new = $forecaster->forecast($product, 'month');
                } catch (ValidationException) {
                    $skipped++;   // no completed month of sales yet
                    continue;
                }
                $before = (float) $old['baseForecast'];
                $after = (float) $new['baseForecast'];
                $diff = $after - $before;
                $pct = $before > 0 ? $diff / $before * 100 : ($after > 0 ? 100.0 : 0.0);
                $rows[] = [
                    'code' => $product->code,
                    'name' => $product->name,
                    'profile' => $new['profile']['primary'] ?? '—',
                    'old' => $before,
                    'oldFormula' => $old['methodName'],
                    'new' => $after,
                    'newFormula' => $new['methodName'].($new['methodSource'] === 'manual' ? ' (by hand)' : ''),
                    'diff' => $diff,
                    'pct' => $pct,
                    'reason' => $new['profile']['reason'] ?? '',
                ];
            }
        });
        config(['forecast.auto_profile' => $original]);

        usort($rows, fn ($a, $b) => abs($b['pct']) <=> abs($a['pct']));
        $big = array_values(array_filter($rows, fn ($r) => abs($r['pct']) >= $minPct && abs($r['diff']) >= $minUnits));
        $shown = $this->option('all') ? $rows : $big;

        $this->table(
            ['Code', 'Product', 'Profile', 'Old', 'Old formula', 'New', 'New formula', 'Change', '%'],
            array_map(fn ($r) => [
                $r['code'], mb_strimwidth($r['name'], 0, 34, '…'), $r['profile'],
                number_format($r['old'], 1), $r['oldFormula'], number_format($r['new'], 1), $r['newFormula'],
                ($r['diff'] >= 0 ? '+' : '').number_format($r['diff'], 1), ($r['pct'] >= 0 ? '+' : '').number_format($r['pct'], 0).'%',
            ], $shown),
        );

        $byProfile = [];
        foreach ($rows as $r) {
            $byProfile[$r['profile']] = ($byProfile[$r['profile']] ?? 0) + 1;
        }
        $changed = count(array_filter($rows, fn ($r) => abs($r['diff']) >= 0.05));
        $this->info(sprintf(
            '%d products compared · %d changed · %d big changes (%s%%+ and %s+ units) · %d skipped (no completed month of sales)',
            count($rows), $changed, count($big), $minPct, $minUnits, $skipped,
        ));
        $this->line('Profiles: '.implode(' · ', array_map(fn ($k, $v) => "{$k} {$v}", array_keys($byProfile), $byProfile)));

        $path = storage_path('app/forecast-compare.csv');
        $file = fopen($path, 'w');
        fputcsv($file, ['Code', 'Product', 'Profile', 'Old forecast', 'Old formula', 'New forecast', 'New formula', 'Change', 'Change %', 'Why']);
        foreach ($rows as $r) {
            fputcsv($file, [$r['code'], $r['name'], $r['profile'], round($r['old'], 1), $r['oldFormula'], round($r['new'], 1), $r['newFormula'], round($r['diff'], 1), round($r['pct'], 1), $r['reason']]);
        }
        fclose($file);
        $this->line("Every product: {$path}");

        return self::SUCCESS;
    }
}
