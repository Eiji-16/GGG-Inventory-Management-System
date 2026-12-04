<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Maximum stock level per product (2026-12-04, panel revision 3.1 — Overstock).
 *   max_point = null   → Formula: safety stock + daily sales × (lead time + days between purchases)
 *   max_point = number → Manual: the Super Admin's own maximum
 * Above the maximum = "Overstock". Add-only: no existing value changes.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('safety_stock', function (Blueprint $table) {
            $table->integer('max_point')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('safety_stock', function (Blueprint $table) {
            $table->dropColumn('max_point');
        });
    }
};
