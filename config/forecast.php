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
];
