<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Phase 8 (2026-12-04): better safety stock + pack size rounding.
 * ADD-ONLY — no existing column is changed, renamed or removed.
 *
 *   safety_stock.safety_mode  'typed' (default = today's behaviour: the typed
 *                             safety stock), 'calculated' (PDF formula with the
 *                             service level from Settings) or 'days' (days of stock)
 *   safety_stock.safety_days  days of stock when safety_mode = 'days' (empty otherwise)
 *   products.pack_size        case / pack size for rounding suggestions (empty = no rounding)
 *   products.min_order_qty    supplier minimum quantity (empty = none)
 *
 * Nothing changes until someone picks Calculated / Days or types a pack size.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('safety_stock', function (Blueprint $table) {
            $table->string('safety_mode', 12)->default('typed');
            $table->decimal('safety_days', 6, 1)->nullable();
        });

        Schema::table('products', function (Blueprint $table) {
            $table->unsignedInteger('pack_size')->nullable();
            $table->unsignedInteger('min_order_qty')->nullable();
        });
    }

    public function down(): void
    {
        // Removes ONLY the columns added above.
        Schema::table('safety_stock', function (Blueprint $table) {
            $table->dropColumn(['safety_mode', 'safety_days']);
        });

        Schema::table('products', function (Blueprint $table) {
            $table->dropColumn(['pack_size', 'min_order_qty']);
        });
    }
};
