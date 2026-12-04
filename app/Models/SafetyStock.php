<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * SafetyStock — per-product reorder policy (Super Admin owned).
 *
 * Table is `safety_stock` (singular), so it's set explicitly since Laravel would
 * otherwise expect `safety_stocks`.
 */
class SafetyStock extends Model
{
    protected $table = 'safety_stock';

    protected $fillable = [
        'product_id',
        'safety_stock',
        'annual_demand',
        'lead_time_days',
        'order_cycle_days',
        'ordering_cost',
        'holding_cost',
        'status_mode',
        'low_point',
        'critical_point',
        // Maximum stock level (2026-12-04): null = Formula, a number = Manual.
        'max_point',
        // Phase 8 (2026-12-04): 'typed' | 'calculated' | 'days', and the days of stock.
        'safety_mode',
        'safety_days',
    ];

    protected $casts = [
        'safety_stock'  => 'integer',
        'annual_demand' => 'integer',
        'lead_time_days' => 'integer',
        'order_cycle_days' => 'integer',
        'ordering_cost' => 'decimal:2',
        'holding_cost' => 'decimal:2',
        'low_point' => 'integer',
        'critical_point' => 'integer',
        'max_point' => 'integer',
        'safety_days' => 'decimal:1',
    ];

    /** The product this policy governs. */
    public function product(): BelongsTo
    {
        return $this->belongsTo(Product::class);
    }
}
