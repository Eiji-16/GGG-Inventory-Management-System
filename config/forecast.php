<?php

return [
    /*
    |--------------------------------------------------------------------------
    | Automatic forecast formula from the demand profile (2026-12-05)
    |--------------------------------------------------------------------------
    | Client's PDF "What Demand Data to Use": a product with no formula chosen
    | by hand uses the formula its demand profile points to (Steady / Jumpy →
    | Average of all past months, Trending → Trend line, Seasonal →
    | Seasonality Index, New → Similar product × %). A hand choice always wins.
    | On by default. phpunit.xml turns it off so the older tests keep checking
    | the Weighted Moving Average; ForecastProfilesTest turns it on.
    */
    'auto_profile' => env('FORECAST_AUTO_PROFILE', true),

    /*
    |--------------------------------------------------------------------------
    | Maximum level from the forecast (2026-12-08, Sir Lester's overstock case)
    |--------------------------------------------------------------------------
    | On: the maximum level and days of stock use next month's forecast ÷ days
    | in the month (ReorderPointService::maximumDemand). Off: the 12-month
    | average, as before. To turn it off on a server: FORECAST_MAXIMUM=false in
    | .env, then php artisan config:clear. phpunit.xml turns it off so the older
    | tests keep their numbers; OverstockTest turns it on for the new tests.
    */
    'maximum_from_forecast' => env('FORECAST_MAXIMUM', true),
];
