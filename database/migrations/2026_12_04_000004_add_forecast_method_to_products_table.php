<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Phase 9 (2026-12-04): forecast method per product. ADD-ONLY.
 *   forecast_method     empty = Weighted Moving Average (today's method);
 *                       'smoothing' | 'regression' | 'seasonal' | 'similar'
 *   similar_product_id  the similar product a new product borrows from (no foreign key)
 *   similar_factor_pct  e.g. 120.0 = the similar product's forecast × 120%
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('products', function (Blueprint $table) {
            $table->string('forecast_method', 24)->nullable();
            $table->unsignedBigInteger('similar_product_id')->nullable()->index();
            $table->decimal('similar_factor_pct', 6, 1)->nullable();
        });
    }

    public function down(): void
    {
        // Removes ONLY the columns added above.
        Schema::table('products', function (Blueprint $table) {
            $table->dropIndex(['similar_product_id']);
            $table->dropColumn(['forecast_method', 'similar_product_id', 'similar_factor_pct']);
        });
    }
};
