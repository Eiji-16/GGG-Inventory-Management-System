<?php

namespace App\Http\Controllers;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\StockMovement;
use App\Models\Supplier;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Overall product import (2026-12-05, Phase 13 — team default rules).
 *
 * POST /api/products/import {rows: [...], commit: bool}   (Super Admin only)
 *
 * The screen reads the Excel file in the browser (like Past Sales) and sends
 * the rows here. commit=false = preview only (nothing saved): every row is
 * checked and gets an issue when it can't be imported. commit=true = the
 * same checks, then the ready rows are saved in ONE transaction (all or
 * nothing). Rules:
 *  - Product name is required; every other column is optional.
 *  - Supplier: matched by name ignoring capital letters; an unknown supplier,
 *    or one in the Trash Bin / Archive, is a problem (team default: listed,
 *    not created automatically) — add or restore it first.
 *  - Duplicate = same name, category, brand, model, unit and supplier as a
 *    saved product (the Add Product rule) or as an earlier row of the file:
 *    skipped and listed.
 *  - Opening stock is saved as a dated Stock In ("Opening stock (product
 *    import)", today's shop date, at the unit cost), so Reports, price
 *    batches and Inventory Value stay correct.
 *  - One activity log entry: "Imported N products".
 * No new table or column.
 */
class ProductImportController extends Controller
{
    public const MAX_ROWS = 5000;

    public function import(Request $request): JsonResponse
    {
        $request->validate([
            'rows' => ['required', 'array', 'min:1', 'max:'.self::MAX_ROWS],
            'rows.*' => ['array'],
            'commit' => ['sometimes', 'boolean'],
        ], [
            'rows.required' => 'No product rows were found in the file.',
            'rows.max' => 'Import up to '.number_format(self::MAX_ROWS).' products at a time. Split the file into smaller files.',
        ]);
        $commit = $request->boolean('commit');

        // Suppliers by lower-case name (active ones can be linked).
        $active = [];
        foreach (Supplier::query()->get(['id', 'name']) as $supplier) {
            $active[mb_strtolower(trim($supplier->name))] = $supplier;
        }
        $trashed = [];
        foreach (Supplier::onlyTrashed()->get(['id', 'name', 'archived_at']) as $supplier) {
            $trashed[mb_strtolower(trim($supplier->name))] = $supplier->archived_at ? 'Archive' : 'Trash Bin';
        }

        // Every saved product's duplicate key, read once.
        $existing = [];
        Product::query()->withoutPhoto()->get(['code', 'name', 'category', 'brand', 'model', 'unit_measure', 'supplier_id'])
            ->each(function (Product $p) use (&$existing): void {
                $existing[$this->duplicateKey($p->name, $p->category, $p->brand, $p->model, $p->unit_measure, $p->supplier_id)] = $p->code;
            });

        $ready = [];
        $issues = [];
        $seenInFile = [];
        foreach ($request->input('rows') as $index => $raw) {
            $rowNumber = (int) ($raw['row'] ?? ($index + 2));
            $problems = [];

            $name = $this->text($raw['name'] ?? null);
            if ($name === null) {
                $problems[] = 'Product name is empty.';
            } elseif (mb_strlen($name) > 255) {
                $problems[] = 'Product name is longer than 255 characters.';
            }
            $category = $this->text($raw['category'] ?? null, 255, 'Category', $problems);
            $brand = $this->text($raw['brand'] ?? null, 255, 'Brand', $problems);
            $model = $this->text($raw['model'] ?? null, 255, 'Model', $problems);
            $unit = $this->text($raw['unitMeasure'] ?? null, 255, 'Unit', $problems);

            $supplierId = null;
            $supplierName = $this->text($raw['supplier'] ?? null);
            if ($supplierName !== null) {
                $key = mb_strtolower($supplierName);
                if (isset($active[$key])) {
                    $supplierId = (int) $active[$key]->id;
                } elseif (isset($trashed[$key])) {
                    $problems[] = "Supplier \"{$supplierName}\" is in the {$trashed[$key]}. Restore it first.";
                } else {
                    $problems[] = "Supplier \"{$supplierName}\" was not found. Add it in Products & Suppliers → Suppliers first.";
                }
            }

            $unitCost = $this->number($raw['unitCost'] ?? null, 'Unit cost', $problems, 0, 9999999999.99, false);
            $stock = $this->number($raw['openingStock'] ?? null, 'Opening stock', $problems, 0, 1000000000, true);
            $packSize = $this->number($raw['packSize'] ?? null, 'Pack size', $problems, 1, 9999, true);
            $minOrder = $this->number($raw['minOrderQty'] ?? null, 'Supplier minimum', $problems, 1, 9999, true);
            $variants = $this->variants($raw['variants'] ?? null);

            if ($problems) {
                $issues[] = ['row' => $rowNumber, 'type' => 'error', 'product' => $name, 'message' => implode(' ', $problems)];
                continue;
            }

            $key = $this->duplicateKey($name, $category, $brand, $model, $unit, $supplierId);
            if (isset($existing[$key])) {
                $issues[] = ['row' => $rowNumber, 'type' => 'skipped', 'product' => $name, 'message' => "Already saved as {$existing[$key]}."];
                continue;
            }
            if (isset($seenInFile[$key])) {
                $issues[] = ['row' => $rowNumber, 'type' => 'skipped', 'product' => $name, 'message' => "Same product as row {$seenInFile[$key]} of this file."];
                continue;
            }
            $seenInFile[$key] = $rowNumber;

            $ready[] = [
                'row' => $rowNumber,
                'name' => $name,
                'category' => $category,
                'brand' => $brand,
                'model' => $model,
                'unit_measure' => $unit,
                'supplier_id' => $supplierId,
                'unit_cost' => $unitCost,
                'stock' => (int) ($stock ?? 0),
                'pack_size' => $packSize,
                'min_order_qty' => $minOrder,
                'variants' => $variants,
            ];
        }

        $summary = [
            'rows' => count($request->input('rows')),
            'ready' => count($ready),
            'errors' => count(array_filter($issues, fn ($i) => $i['type'] === 'error')),
            'skipped' => count(array_filter($issues, fn ($i) => $i['type'] === 'skipped')),
            'openingStock' => array_sum(array_column($ready, 'stock')),
            'withSupplier' => count(array_filter($ready, fn ($r) => $r['supplier_id'] !== null)),
        ];
        usort($issues, fn ($a, $b) => $a['row'] <=> $b['row']);

        if (! $commit) {
            return response()->json([
                'summary' => $summary,
                'issues' => $issues,
                'sample' => array_slice(array_map(fn ($r) => [
                    'row' => $r['row'], 'name' => $r['name'], 'category' => $r['category'], 'stock' => $r['stock'], 'unitCost' => $r['unit_cost'],
                ], $ready), 0, 8),
            ]);
        }

        if ($ready === []) {
            return response()->json(['message' => 'There are no products ready to import. Fix the problems in the file and try again.'], 422);
        }

        $user = $request->user();
        $recorder = $user ? ($user->name ?: $user->email) : null;
        $today = now(config('app.business_timezone', 'Asia/Manila'))->toDateString();
        $packColumns = Product::hasPackColumns();
        $usedCodes = array_flip(Product::withTrashed()->pluck('code')->all());

        $created = DB::transaction(function () use ($ready, $recorder, $today, $packColumns, &$usedCodes) {
            $count = 0;
            foreach ($ready as $r) {
                $code = $this->newCode($usedCodes);
                $product = Product::create([
                    'code' => $code,
                    'name' => $r['name'],
                    'category' => $r['category'],
                    'brand' => $r['brand'],
                    'model' => $r['model'],
                    'unit_measure' => $r['unit_measure'],
                    'variants' => $r['variants'],
                    'supplier_id' => $r['supplier_id'],
                    'stock_on_hand' => $r['stock'],
                    'unit_cost' => $r['unit_cost'],
                ] + ($packColumns ? [
                    'pack_size' => $r['pack_size'],
                    'min_order_qty' => $r['min_order_qty'],
                ] : []));

                if ($r['stock'] > 0) {
                    StockMovement::create([
                        'product_id' => $product->id,
                        'product_name' => $product->name,
                        'product_category' => $product->category,
                        'movement_type' => 'in',
                        'is_adjustment' => false,
                        'qty' => $r['stock'],
                        'unit_price' => $r['unit_cost'],
                        'remaining_stock' => $r['stock'],
                        'notes' => 'Opening stock (product import)',
                        'recorded_by' => $recorder,
                        'movement_date' => $today,
                    ]);
                }
                $count++;
            }

            return $count;
        });

        ActivityLog::record('product.import', 'Imported '.number_format($created).' product'.($created === 1 ? '' : 's').' from Excel'
            .($summary['openingStock'] > 0 ? ' ('.number_format($summary['openingStock']).' units of opening stock)' : '')
            .(($summary['errors'] + $summary['skipped']) > 0 ? '; '.number_format($summary['errors'] + $summary['skipped']).' rows not imported' : ''),
            'boxes', [
                'created' => $created,
                'openingStock' => $summary['openingStock'],
                'errors' => $summary['errors'],
                'skipped' => $summary['skipped'],
            ]);

        return response()->json(['saved' => $created, 'summary' => $summary, 'issues' => $issues]);
    }

    /** Same comparison as ProductController::ensureNotDuplicate (case and end spaces ignored). */
    private function duplicateKey(?string $name, ?string $category, ?string $brand, ?string $model, ?string $unit, ?int $supplierId): string
    {
        $clean = fn ($v) => mb_strtolower(trim((string) ($v ?? '')));

        return implode("\x1F", [$clean($name), $clean($category), $clean($brand), $clean($model), $clean($unit), $supplierId === null ? '-' : (string) $supplierId]);
    }

    /** Trimmed text or null; adds a problem when it is too long. */
    private function text(mixed $value, ?int $max = null, ?string $label = null, ?array &$problems = null): ?string
    {
        if ($value === null || is_array($value)) {
            return null;
        }
        $text = trim(preg_replace('/\s+/u', ' ', (string) $value) ?? '');
        if ($text === '') {
            return null;
        }
        if ($max !== null && mb_strlen($text) > $max && $problems !== null) {
            $problems[] = "{$label} is longer than {$max} characters.";
        }

        return $text;
    }

    /** "1,250" / 1250 / "₱12.50" → number; blank → null; anything else = a problem. */
    private function number(mixed $value, string $label, array &$problems, float $min, float $max, bool $whole): int|float|null
    {
        if ($value === null || (is_string($value) && trim($value) === '')) {
            return null;
        }
        $text = is_string($value) ? preg_replace('/[\s,₱$]/u', '', $value) : $value;
        if (! is_numeric($text)) {
            $problems[] = "{$label} \"{$value}\" is not a number.";

            return null;
        }
        $number = (float) $text;
        if ($whole && floor($number) !== $number) {
            $problems[] = "{$label} must be a whole number.";

            return null;
        }
        if ($number < $min || $number > $max) {
            $problems[] = "{$label} must be between ".number_format($min).' and '.number_format($max).'.';

            return null;
        }

        return $whole ? (int) $number : round($number, 2);
    }

    /** "Red, Blue; Large" → ["Red", "Blue", "Large"] (blanks and repeats dropped, max 50). */
    private function variants(mixed $value): ?array
    {
        if ($value === null || is_array($value)) {
            return null;
        }
        $clean = [];
        $seen = [];
        foreach (preg_split('/[,;|]/', (string) $value) as $part) {
            $name = mb_substr(trim($part), 0, 100);
            $key = mb_strtolower($name);
            if ($name === '' || isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $clean[] = $name;
        }

        return $clean ? array_slice($clean, 0, 50) : null;
    }

    /** PRD-#### like Add Product; 5+ digits once the 4-digit codes run out. */
    private function newCode(array &$used): string
    {
        for ($try = 0; $try < 40; $try++) {
            $code = 'PRD-'.random_int(1000, 9999);
            if (! isset($used[$code])) {
                $used[$code] = true;

                return $code;
            }
        }
        $number = 10000;
        while (isset($used['PRD-'.$number])) {
            $number++;
        }
        $used['PRD-'.$number] = true;

        return 'PRD-'.$number;
    }
}
