<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;

/**
 * GET /api/data-version — a short fingerprint of the data the reports use.
 *
 * The main page asks for it every 5 seconds (while the tab is visible); when the fingerprint
 * changes, someone added, edited or deleted something, so the screen reloads.
 * It only counts rows and reads the latest update time — very cheap, and it
 * never returns the data itself.
 */
class DataVersionController extends Controller
{
    private const TABLES = [
        'products',
        'stock_movements',
        'safety_stock',
        'suppliers',
        'seasonal_events',
        'past_sales',
        'activity_logs',
        'restock_requests',   // Staff Notify
        'app_settings',       // currency, logo, Role Access
        'account_requests',   // 2026-11-12: new "Request Account Access" shows without a reload
    ];

    public function __invoke(): JsonResponse
    {
        return response()->json(['version' => self::fingerprint()])
            ->header('Cache-Control', 'no-store');
    }

    /**
     * The fingerprint itself (2026-12-08: also used by the product list cache,
     * ProductController::index, so a cached list is reused only while nothing changed).
     */
    public static function fingerprint(): string
    {
        // Phase 10 (2026-12-04): all tables in ONE query (UNION ALL) instead of
        // 10 — this runs every 5 seconds for every open browser. Same
        // fingerprint as before; the old one-by-one loop is the fallback
        // (e.g. a table not migrated yet).
        try {
            $query = null;
            foreach (self::TABLES as $table) {
                $part = DB::table($table)->selectRaw('? as t, COUNT(*) as c, MAX(updated_at) as u', [$table]);
                $query = $query === null ? $part : $query->unionAll($part);
            }
            $rows = $query->get()->keyBy('t');
            $parts = array_map(fn ($table) => $table.':'.($rows[$table]->c ?? 0).':'.($rows[$table]->u ?? ''), self::TABLES);

            return md5(implode('|', $parts));
        } catch (\Throwable) {
            // fall through to the one-by-one check below
        }

        $parts = [];
        foreach (self::TABLES as $table) {
            try {
                $row = DB::table($table)->selectRaw('COUNT(*) as c, MAX(updated_at) as u')->first();
                $parts[] = $table.':'.($row->c ?? 0).':'.($row->u ?? '');
            } catch (\Throwable) {
                $parts[] = $table.':missing';   // table not migrated yet
            }
        }

        return md5(implode('|', $parts));
    }
}
