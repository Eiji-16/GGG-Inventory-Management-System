<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * 2026-12-05 (team, approved): the product's Selling price. New sales use it;
 * changing it never changes past sales (each sale keeps its own unit price).
 * Add-only; down() drops only this column.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('products', 'selling_price')) {
            Schema::table('products', function (Blueprint $table) {
                $table->decimal('selling_price', 12, 2)->nullable()->after('unit_cost');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('products', 'selling_price')) {
            Schema::table('products', function (Blueprint $table) {
                $table->dropColumn('selling_price');
            });
        }
    }
};
