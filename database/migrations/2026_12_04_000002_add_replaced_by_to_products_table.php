<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * "Being replaced by <newer product>" (2026-12-04, panel revision 3.1 —
 * Sir Lester's 11th gen / 12th gen example). Set by the Super Admin.
 * Plain id column (no foreign key): a product in the Trash Bin or deleted
 * for good simply stops showing as the replacement. Add-only.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('products', function (Blueprint $table) {
            $table->unsignedBigInteger('replaced_by_product_id')->nullable()->index();
        });
    }

    public function down(): void
    {
        Schema::table('products', function (Blueprint $table) {
            $table->dropIndex(['replaced_by_product_id']);
            $table->dropColumn('replaced_by_product_id');
        });
    }
};
