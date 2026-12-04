<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Phase 10 (2026-12-04): faster loading. ADD-ONLY — indexes only, no data or
 * column changes. They help the queries the screens run all the time:
 *   stock_movements: sales of a product in a date window (forecast, annual
 *                    demand, reports) and all sales in a date window (reports)
 *   activity_logs:   one kind of log (e.g. stock edits, deliveries) by date
 *   products:        lists sorted / searched by name
 * Existing indexes kept: stock_movements.product_id, stock_movements.movement_date,
 * activity_logs (user_id, created_at), products.deleted_at, past_sales unique (product_id, period_date).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('stock_movements', function (Blueprint $table) {
            $table->index(['product_id', 'movement_type', 'movement_date'], 'sm_product_type_date');
            $table->index(['movement_type', 'movement_date'], 'sm_type_date');
        });
        Schema::table('activity_logs', function (Blueprint $table) {
            $table->index(['action', 'created_at'], 'al_action_created');
        });
        Schema::table('products', function (Blueprint $table) {
            $table->index('name', 'products_name_idx');
        });
    }

    public function down(): void
    {
        // Removes ONLY the indexes added above.
        Schema::table('stock_movements', function (Blueprint $table) {
            $table->dropIndex('sm_product_type_date');
            $table->dropIndex('sm_type_date');
        });
        Schema::table('activity_logs', function (Blueprint $table) {
            $table->dropIndex('al_action_created');
        });
        Schema::table('products', function (Blueprint $table) {
            $table->dropIndex('products_name_idx');
        });
    }
};
