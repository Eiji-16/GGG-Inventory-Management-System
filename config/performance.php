<?php

return [
    /*
    |--------------------------------------------------------------------------
    | Product list cache (2026-12-08, IT experts "Faster Loading")
    |--------------------------------------------------------------------------
    | GET /api/products is used by several pages (Products, Stock Control,
    | Reorder List, Forecasting, calculator) and works out reorder points,
    | maximums and forecasts for every product. The finished list is kept for
    | a short time and reused until the data changes (same fingerprint as
    | /api/data-version) or the day changes. Different lists are kept for
    | people who may / may not see costs.
    | To turn it off on a server: PRODUCT_LIST_CACHE=false in .env, then
    | php artisan config:clear. phpunit.xml turns it off (tests change data
    | many times within one second).
    */
    'product_list_cache' => env('PRODUCT_LIST_CACHE', true),
    'product_list_cache_seconds' => (int) env('PRODUCT_LIST_CACHE_SECONDS', 60),
    'product_list_cache_store' => env('PRODUCT_LIST_CACHE_STORE', 'file'),
];
