<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\SoftDeletes;

/**
 * Product — the catalogue item. Central model the whole system revolves around.
 *
 * `stock_on_hand` is the authoritative current balance. Stock movement writes
 * update it transactionally and reconcile ledger snapshots against it.
 */
class Product extends Model
{
    use SoftDeletes;

    protected $fillable = [
        'code',
        'name',
        'category',
        'brand',
        'model',
        'unit_measure',
        'variants',
        'image',
        'supplier_id',
        'stock_on_hand',
        'unit_cost',
        'deleted_by',
        'deleted_by_name',
        // "Being replaced by <newer product>" (2026-12-04, panel revision 3.1).
        'replaced_by_product_id',
        // Pack size / supplier minimum for rounding suggestions (2026-12-04, Phase 8).
        'pack_size',
        'min_order_qty',
        // Forecast method per product (2026-12-04, Phase 9; empty = Weighted Moving Average).
        'forecast_method',
        'similar_product_id',
        'similar_factor_pct',
        // Selling price for new sales (2026-12-05).
        'selling_price',
    ];

    protected $casts = [
        'stock_on_hand' => 'integer',
        'variants'      => 'array',
        'unit_cost'     => 'decimal:2',
        'selling_price' => 'decimal:2',
    ];

    /** Every column except the photo (see scopeWithoutPhoto). */
    private const LIST_COLUMNS = [
        'id', 'code', 'name', 'category', 'brand', 'model', 'unit_measure', 'variants',
        'supplier_id', 'stock_on_hand', 'unit_cost', 'created_at', 'updated_at', 'deleted_at',
    ];

    /**
     * Read products WITHOUT their photos, for screens that list many products.
     * An older photo saved inside the database can be large, so instead of
     * the photo this gives "image_ref": the pasted link or stored file name,
     * or "1" for an in-database photo. ProductPhotoService::url() turns it
     * into the photo link.
     */
    public function scopeWithoutPhoto($query)
    {
        $columns = self::LIST_COLUMNS;
        // Added 2026-12-04 by a migration: read it only once the column exists,
        // so the product lists keep working if the migration hasn't run yet.
        if (self::hasReplacedByColumn()) {
            $columns[] = 'replaced_by_product_id';
        }
        // Phase 8 columns (2026-12-04), same idea.
        if (self::hasPackColumns()) {
            $columns[] = 'pack_size';
            $columns[] = 'min_order_qty';
        }
        // Selling price (2026-12-05), same idea.
        if (self::hasSellingPriceColumn()) {
            $columns[] = 'selling_price';
        }
        // Phase 9 columns (2026-12-04): the forecast must see the chosen method on every page.
        if (self::hasForecastColumns()) {
            $columns[] = 'forecast_method';
            $columns[] = 'similar_product_id';
            $columns[] = 'similar_factor_pct';
        }

        return $query
            ->select(array_map(fn (string $column) => 'products.'.$column, $columns))
            ->selectRaw("CASE WHEN products.image IS NULL OR products.image = '' THEN NULL WHEN products.image LIKE 'data:%' THEN '1' ELSE products.image END AS image_ref");
    }

    private static ?bool $replacedByColumn = null;
    private static ?bool $packColumns = null;
    private static ?bool $forecastColumns = null;
    private static ?bool $sellingPriceColumn = null;

    /** Does products.selling_price exist yet? (checked once per request) */
    public static function hasSellingPriceColumn(): bool
    {
        return self::$sellingPriceColumn ??= \Illuminate\Support\Facades\Schema::hasColumn('products', 'selling_price');
    }

    /** Do products.forecast_method etc. exist yet? (checked once per request) */
    public static function hasForecastColumns(): bool
    {
        return self::$forecastColumns ??= \Illuminate\Support\Facades\Schema::hasColumn('products', 'forecast_method');
    }

    /** Do products.pack_size / min_order_qty exist yet? (checked once per request) */
    public static function hasPackColumns(): bool
    {
        return self::$packColumns ??= \Illuminate\Support\Facades\Schema::hasColumn('products', 'pack_size');
    }

    /** Does products.replaced_by_product_id exist yet? (checked once per request) */
    public static function hasReplacedByColumn(): bool
    {
        return self::$replacedByColumn ??= \Illuminate\Support\Facades\Schema::hasColumn('products', 'replaced_by_product_id');
    }

    /**
     * The newer product that replaces this one (2026-12-04, panel revision
     * 3.1). Null when not marked, or when that product is in the Trash Bin.
     */
    public function replacedBy(): BelongsTo
    {
        return $this->belongsTo(Product::class, 'replaced_by_product_id');
    }

    /** The supplier this product is sourced from (nullable). */
    public function supplier(): BelongsTo
    {
        return $this->belongsTo(Supplier::class);
    }

    /** Every stock in/out event for this product (append-only ledger). */
    public function stockMovements(): HasMany
    {
        return $this->hasMany(StockMovement::class);
    }

    /** The reorder policy row for this product (safety stock + annual demand). */
    public function safetyStock(): HasOne
    {
        return $this->hasOne(SafetyStock::class);
    }

    /** Monthly units-sold history feeding the forecast. */
    public function salesHistory(): HasMany
    {
        return $this->hasMany(SalesHistory::class);
    }

}
