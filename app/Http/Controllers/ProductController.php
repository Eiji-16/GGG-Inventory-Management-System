<?php

namespace App\Http\Controllers;

use App\Models\Product;
use App\Models\Supplier;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * ProductController — /api/products
 */
class ProductController extends Controller
{
    /** GET /api/products */
    public function index()
    {
        /* ===== PRODUCT LIST CACHE (2026-12-08, IT experts "Faster Loading") =====
           Several pages ask for this same list; it is worked out once and reused
           until the data changes (data-version fingerprint), the day changes, or
           a minute passes. Separate copies for people who may / may not see
           costs. If the cache can't be used, the list is simply worked out. */
        if (config('performance.product_list_cache', false)) {
            try {
                $key = 'products.index.'.implode('.', [
                    DataVersionController::fingerprint(),
                    now()->toDateString(),
                    $this->canSeeCost() ? 'c1' : 'c0',
                    self::canSeeEoqCosts() ? 'e1' : 'e0',
                ]);
                $store = \Illuminate\Support\Facades\Cache::store(config('performance.product_list_cache_store', 'file'));
                $cached = $store->get($key);
                if (is_string($cached)) {
                    return response($cached, 200, ['Content-Type' => 'application/json', 'X-Product-List' => 'cached']);
                }
                $response = $this->buildIndex();
                $store->put($key, $response->getContent(), max(5, (int) config('performance.product_list_cache_seconds', 60)));

                return $response;
            } catch (\Throwable $error) {
                report($error);
            }
        }

        return $this->buildIndex();
    }

    /** The full product list (used by index(), with or without the cache). */
    private function buildIndex()
    {
        // Without the photos themselves: each product gets a short photo link.
        $products = Product::with(['supplier', 'safetyStock'])
            ->withoutPhoto()
            ->orderBy('name')
            ->get();

        // Annual demand from real history (last 12 months): Stock Out units
        // plus Past Sales from before Stock Control began — the same numbers
        // the server uses for reorder points (ReorderPointService).
        $reorderPoints = app(\App\Services\ReorderPointService::class)->preload($products);
        $demand = $products->mapWithKeys(fn ($p) => [$p->id => $reorderPoints->annualDemand($p)]);

        // Variants (e.g. colors) recorded for each product in Stock Movement.
        $variants = \App\Models\StockMovement::query()
            ->whereNotNull('variant_name')
            ->where('variant_name', '!=', '')
            ->select('product_id', 'variant_name')
            ->distinct()
            ->orderBy('variant_name')
            ->get()
            ->groupBy('product_id')
            ->map(fn ($rows) => $rows->pluck('variant_name')
                ->map(fn ($name) => trim($name))
                ->unique(fn ($name) => mb_strtolower($name))
                ->values()
                ->all());

        // Products with at least one stock entry ("tracked"). Only these can
        // be reorder alerts — the same rule as the Dashboard card and the bell.
        $tracked = array_flip(\App\Models\StockMovement::query()->distinct()->pluck('product_id')->filter()->all());

        // When each product last arrived (2026-12-04, panel revision 3.4):
        // the date of its latest Stock In (corrections don't count). The
        // Reorder List shows "Last arrival: Nov 12, 2026 (14 days ago)".
        $lastArrival = \App\Models\StockMovement::query()
            ->where('movement_type', 'in')
            ->where('is_adjustment', false)
            ->selectRaw('product_id, MAX(movement_date) as last_in')
            ->groupBy('product_id')
            ->pluck('last_in', 'product_id');

        // "Being replaced by" (2026-12-04): read from this same list, no extra query.
        $byId = $products->keyBy('id');
        $replaces = $products->filter(fn ($p) => $p->replaced_by_product_id !== null)->groupBy('replaced_by_product_id');

        return response()->json($products->map(fn ($p) => $this->format(
            $p,
            (int) ($demand[$p->id] ?? 0),
            $variants[$p->id] ?? [],
            isset($tracked[$p->id]),
            $reorderPoints,
            $byId
        ) + [
            'lastArrival' => isset($lastArrival[$p->id]) ? substr((string) $lastArrival[$p->id], 0, 10) : null,
            // Older products this one replaces (e.g. 12th gen replaces 11th gen).
            'replaces' => ($replaces[$p->id] ?? collect())
                ->map(fn ($old) => ['productId' => $old->code, 'productName' => $old->name])
                ->values()
                ->all(),
        ]));
    }

    /** GET /api/products/{code} */
    public function show(string $code)
    {
        $product = Product::with(['supplier', 'safetyStock'])
            ->withoutPhoto()
            ->where('code', $code)
            ->firstOrFail();

        return response()->json($this->format(
            $product,
            app(\App\Services\ReorderPointService::class)->annualDemand($product)
        ));
    }

    /** POST /api/products */
    public function store(Request $request)
    {
        $data = $request->validate([
            'name'            => ['required', 'string', 'max:255'],
            'category'        => ['nullable', 'string', 'max:255'],
            'brand'           => ['nullable', 'string', 'max:255'],
            'model'           => ['nullable', 'string', 'max:255'],
            'unitMeasure'     => ['nullable', 'string', 'max:255'],
            // Pack size / supplier minimum for rounding suggestions (Phase 8; empty = none).
            'packSize'        => ['nullable', 'integer', 'min:1', 'max:9999'],
            'minOrderQty'     => ['nullable', 'integer', 'min:1', 'max:9999'],
            'image'           => ['nullable', 'string', 'max:5000000'],  // data URL or http(s) URL
            'supplierName'    => ['nullable', 'string', 'max:255'],
            'supplierContact' => ['nullable', 'string', 'max:255'],
            'unitCost'        => ['nullable', 'numeric', 'min:0', 'max:9999999999.99'],
            // Selling price for new sales (2026-12-05; empty = use the last selling price).
            'sellingPrice'    => ['nullable', 'numeric', 'min:0', 'max:9999999999.99'],
            'stock'           => ['nullable', 'integer', 'min:0', 'max:2147483647'],   // ← ADDED
            'variants'        => ['nullable', 'array', 'max:10'],   // 2026-12-08 (team): up to 10 variants
            'variants.*'      => ['nullable', 'string', 'max:100'],
        ]);

        // Block an exact copy of an existing product (checked before a new
        // supplier could be created, so a refused save leaves nothing behind).
        $this->ensureNotDuplicate([
            'name'         => $data['name'],
            'category'     => $data['category'] ?? null,
            'brand'        => $data['brand'] ?? null,
            'model'        => $data['model'] ?? null,
            'unit_measure' => $data['unitMeasure'] ?? null,
            'supplier_id'  => $this->existingSupplierId($data['supplierName'] ?? null),
        ]);

        $supplier = $this->resolveSupplier($data);
        $code = $this->generateCode();

        $product = Product::create([
            'code'          => $code,
            'name'          => $data['name'],
            'category'      => $data['category'] ?? null,
            'brand'         => $data['brand'] ?? null,
            'model'         => $data['model'] ?? null,
            'unit_measure'  => $data['unitMeasure'] ?? null,
            'variants'      => $this->cleanVariants($data['variants'] ?? []),
            // A chosen picture is saved as an image file (see ProductPhotoService).
            'image'         => $this->photos()->prepare($data['image'] ?? null, $code, null),
            'supplier_id'   => $supplier?->id,
            'stock_on_hand' => $data['stock'] ?? 0,                  // ← ADDED
            'unit_cost'     => $data['unitCost'] ?? null,
        ] + (Product::hasPackColumns() ? [
            'pack_size'     => $data['packSize'] ?? null,
            'min_order_qty' => $data['minOrderQty'] ?? null,
        ] : []) + (Product::hasSellingPriceColumn() ? [
            'selling_price' => $data['sellingPrice'] ?? null,
        ] : []));

        \App\Models\ActivityLog::record('product.create', "Added product — {$product->name}", 'boxes', ['product' => $product->name]);

        return response()->json($this->format($product->load(['supplier', 'safetyStock'])), 201);
    }

    /** PUT/PATCH /api/products/{code} */
    public function update(Request $request, string $code)
    {
        $product = Product::where('code', $code)->firstOrFail();

        $data = $request->validate([
            'name'            => ['sometimes', 'string', 'max:255'],
            'category'        => ['nullable', 'string', 'max:255'],
            'brand'           => ['nullable', 'string', 'max:255'],
            'model'           => ['nullable', 'string', 'max:255'],
            'unitMeasure'     => ['nullable', 'string', 'max:255'],
            // Pack size / supplier minimum for rounding suggestions (Phase 8; empty = none).
            'packSize'        => ['nullable', 'integer', 'min:1', 'max:9999'],
            'minOrderQty'     => ['nullable', 'integer', 'min:1', 'max:9999'],
            'image'           => ['nullable', 'string', 'max:5000000'],  // data URL or http(s) URL
            'supplierName'    => ['nullable', 'string', 'max:255'],
            'supplierContact' => ['nullable', 'string', 'max:255'],
            'unitCost'        => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:9999999999.99'],
            'sellingPrice'    => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:9999999999.99'],
            'stock'           => ['sometimes', 'integer', 'min:0', 'max:2147483647'],   // opening balance
            'variants'        => ['sometimes', 'nullable', 'array', 'max:10'],   // 2026-12-08 (team): up to 10 variants
            'variants.*'      => ['nullable', 'string', 'max:100'],
        ]);

        // The values the product will have after this save. A field LEFT OUT
        // keeps its current value; a field SENT EMPTY clears it (so the owner
        // can remove a category, brand, model, unit or supplier). The name
        // can't be cleared.
        $optionalText = [
            'category'     => 'category',
            'brand'        => 'brand',
            'model'        => 'model',
            'unitMeasure'  => 'unit_measure',
        ];
        $after = ['name' => ($data['name'] ?? null) ?: $product->name];
        foreach ($optionalText as $field => $column) {
            $after[$column] = array_key_exists($field, $data)
                ? (trim((string) $data[$field]) === '' ? null : $data[$field])
                : $product->{$column};
        }
        $supplierSent = array_key_exists('supplierName', $data);
        $supplierName = trim((string) ($data['supplierName'] ?? ''));
        $after['supplier_id'] = $supplierSent
            ? ($supplierName === '' ? null : $this->existingSupplierId($supplierName))
            : $product->supplier_id;
        $this->ensureNotDuplicate($after, $product->id);

        $supplier = $this->resolveSupplier($data);

        // Opening stock may only be set while the product has no movements yet.
        // Once a ledger exists, stock_on_hand is governed by StockMovementService
        // so the cached balance can never drift out of sync with the ledger.
        if (array_key_exists('stock', $data)) {
            if ($product->stockMovements()->exists()) {
                throw ValidationException::withMessages([
                    'stock' => 'Opening stock can only be set before the first stock movement is recorded.',
                ]);
            }
            $product->stock_on_hand = $data['stock'];
            $product->save();
        }

        $changes = [
            'name'         => $after['name'],
            'category'     => $after['category'],
            'brand'        => $after['brand'],
            'model'        => $after['model'],
            'unit_measure' => $after['unit_measure'],
        ];
        if ($supplierSent) {
            $changes['supplier_id'] = $supplier?->id;   // empty supplier = no supplier
        }
        if (array_key_exists('unitCost', $data)) {
            $changes['unit_cost'] = $data['unitCost'];
        }
        // Phase 8: left out = keep; sent empty = clear.
        if (Product::hasPackColumns()) {
            foreach (['packSize' => 'pack_size', 'minOrderQty' => 'min_order_qty'] as $field => $column) {
                if (array_key_exists($field, $data)) {
                    $changes[$column] = $data[$field] === '' ? null : $data[$field];
                }
            }
        }
        // Selling price (2026-12-05): left out = keep; sent empty = clear. Past sales keep their own prices.
        $sellingBefore = $product->selling_price !== null ? round((float) $product->selling_price, 2) : null;
        if (Product::hasSellingPriceColumn() && array_key_exists('sellingPrice', $data)) {
            $changes['selling_price'] = $data['sellingPrice'] === '' ? null : $data['sellingPrice'];
        }
        $product->update($changes);
        if (array_key_exists('selling_price', $changes)) {
            $this->logSellingPrice($product, $sellingBefore, $changes['selling_price']);
        }

        // Variants can be set or cleared (empty list), so handle them here too.
        if (array_key_exists('variants', $data)) {
            $product->variants = $this->cleanVariants($data['variants'] ?? []);
            $product->save();
        }

        // Image can be set OR cleared, so handle it outside array_filter (which
        // would drop an intentional empty string / null).
        // The form sends the photo link back unchanged when the photo wasn't touched.
        if (array_key_exists('image', $data)) {
            $previous = $product->image;
            $next = $this->photos()->prepare($data['image'], $product->code, $previous);
            if ($next !== $previous) {
                $product->image = $next;
                $product->save();
                $this->photos()->deleteIfStored($previous);
            }
        }

        return response()->json($this->format($product->fresh()->load(['supplier', 'safetyStock'])));
    }

    /**
     * PUT /api/products/{code}/selling-price {sellingPrice} (2026-12-05).
     * From Stock Control's "Edit this past entry" window → "Use ₱N for new
     * sales": sets the price new sales use; past sales are never changed.
     * Open to roles that may edit stock entries or products (route).
     */
    public function setSellingPrice(Request $request, string $code)
    {
        $data = $request->validate([
            'sellingPrice' => ['present', 'nullable', 'numeric', 'min:0', 'max:9999999999.99'],
        ]);
        if (! Product::hasSellingPriceColumn()) {
            throw ValidationException::withMessages([
                'sellingPrice' => 'The database is not updated yet. Run php artisan migrate, then try again.',
            ]);
        }
        $product = Product::where('code', $code)->firstOrFail();
        $before = $product->selling_price !== null ? round((float) $product->selling_price, 2) : null;
        $product->update(['selling_price' => $data['sellingPrice']]);
        $this->logSellingPrice($product, $before, $data['sellingPrice']);

        return response()->json([
            'id' => $product->code,
            'sellingPrice' => $product->selling_price !== null ? round((float) $product->selling_price, 2) : null,
        ]);
    }

    private function logSellingPrice(Product $product, ?float $before, mixed $afterValue): void
    {
        $after = $afterValue !== null && $afterValue !== '' ? round((float) $afterValue, 2) : null;
        if ($after === $before) {
            return;
        }
        $show = fn (?float $v) => $v === null ? 'none' : number_format($v, 2);
        \App\Models\ActivityLog::record('product.selling_price',
            "Selling price of {$product->name}: {$show($before)} → {$show($after)} (past sales keep their own price)",
            'boxes', ['product' => $product->name, 'productId' => $product->code, 'from' => $before, 'to' => $after]);
    }

    /** GET /products/{code}/image — the product's photo (also for deleted products' history). */
    public function image(string $code)
    {
        $product = Product::withTrashed()->where('code', $code)->firstOrFail();

        return $this->photos()->response($product);
    }

    private function photos(): \App\Services\ProductPhotoService
    {
        return app(\App\Services\ProductPhotoService::class);
    }

    /** DELETE /api/products/{code} — moves the product (and its stock entries) to the Trash Bin. */
    public function destroy(Request $request, string $code)
    {
        $product = Product::where('code', $code)->firstOrFail();
        $productName = $product->name;
        $stockOnHand = $product->stock_on_hand;
        $entryCount = app(\App\Services\StockMovementService::class)->trashProduct($product, $request->user());

        \App\Models\ActivityLog::record(
            'product.delete',
            "Moved product to the Trash Bin — {$productName}",
            'boxes',
            ['productId' => $code, 'product' => $productName, 'stockOnHand' => $stockOnHand, 'trashedEntries' => $entryCount]
        );

        return response()->json(['deleted' => true, 'trashed' => true, 'trashedEntries' => $entryCount]);
    }

    /**
     * Trim, drop blanks and remove case-insensitive duplicates, keeping the
     * owner's order. Returns null when the list is empty.
     *
     * @param  array<int, mixed>  $variants
     */
    private function cleanVariants(array $variants): ?array
    {
        $clean = [];
        $seen = [];
        foreach ($variants as $variant) {
            $name = trim((string) $variant);
            $key = mb_strtolower($name);
            if ($name === '' || isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $clean[] = $name;
        }

        return $clean ?: null;
    }

    /**
     * Refuse the save when another product matches on ALL of: name, category,
     * brand, model, unit measure and supplier. Text is compared ignoring
     * upper/lower case and extra spaces at the ends; empty counts as blank.
     * If even one of these differs, the product is allowed.
     *
     * A supplier id of 0 means "a supplier that doesn't exist yet", which can
     * never match an existing product.
     *
     * @param  array{name: ?string, category: ?string, brand: ?string, model: ?string, unit_measure: ?string, supplier_id: ?int}  $values
     */
    public function ensureNotDuplicate(array $values, ?int $ignoreProductId = null): void
    {
        $query = Product::query();

        foreach (['name', 'category', 'brand', 'model', 'unit_measure'] as $column) {
            $value = mb_strtolower(trim((string) ($values[$column] ?? '')));
            $query->whereRaw("LOWER(TRIM(COALESCE({$column}, ''))) = ?", [$value]);
        }

        $supplierId = $values['supplier_id'] ?? null;
        $supplierId === null
            ? $query->whereNull('supplier_id')
            : $query->where('supplier_id', $supplierId);

        if ($ignoreProductId !== null) {
            $query->where('id', '!=', $ignoreProductId);
        }

        $existingCode = $query->value('code');
        if ($existingCode) {
            throw ValidationException::withMessages([
                'name' => "This product already exists ({$existingCode}).",
            ]);
        }
    }

    /** Id of the supplier with this name, 0 if it doesn't exist yet, null if no name. */
    private function existingSupplierId(?string $name): ?int
    {
        if (! $name) {
            return null;
        }

        return (int) (Supplier::withTrashed()->where('name', $name)->value('id') ?? 0);
    }

    private function resolveSupplier(array $data): ?Supplier
    {
        $name = $data['supplierName'] ?? null;
        if (! $name) {
            return null;
        }

        if (Supplier::onlyTrashed()->where('name', $name)->whereNotNull('archived_at')->exists()) {
            throw ValidationException::withMessages([
                'supplierName' => 'This supplier is in the Archive. Restore it from Settings before linking it to a product.',
            ]);
        }

        // Typing the name of a supplier that is in the Trash Bin brings it
        // back instead of failing on the duplicate name.
        $trashed = Supplier::onlyTrashed()->whereNull('archived_at')->where('name', $name)->first();
        if ($trashed) {
            $trashed->restore();
            $trashed->forceFill([
                'deleted_by' => null,
                'deleted_by_name' => null,
                'archived_at' => null,
                'archived_by_name' => null,
            ])->save();
            \App\Models\ActivityLog::record('trash.restore', "Restored supplier from the Trash Bin (used on a product) — {$name}", 'users', ['supplier' => $name]);

            return $trashed;
        }

        return Supplier::firstOrCreate(
            ['name' => $name],
            ['contact' => $data['supplierContact'] ?? null, 'company' => $name]
        );
    }

    private function generateCode(): string
    {
        do {
            $code = 'PRD-'.random_int(1000, 9999);
        } while (Product::withTrashed()->where('code', $code)->exists());

        return $code;
    }

    /** Read once per request (the product list formats many products). */
    private function canSeeCost(): bool
    {
        $attributes = request()->attributes;
        if (! $attributes->has('ggg.canSeeCost')) {
            $attributes->set('ggg.canSeeCost', \App\Services\RoleAccessService::allows(auth()->user(), 'products.view'));
        }

        return (bool) $attributes->get('ggg.canSeeCost');
    }

    private function format(
        Product $p,
        int $demandFromHistory = 0,
        ?array $variants = null,
        ?bool $inStockControl = null,
        ?\App\Services\ReorderPointService $levels = null,
        ?\Illuminate\Support\Collection $productsById = null
    ): array {
        $inStockControl ??= \App\Models\StockMovement::where('product_id', $p->id)->exists();
        // $variants here = names already typed on stock movements (older data).
        $variants ??= \App\Models\StockMovement::query()
            ->where('product_id', $p->id)
            ->whereNotNull('variant_name')
            ->where('variant_name', '!=', '')
            ->orderBy('variant_name')
            ->pluck('variant_name')
            ->map(fn ($name) => trim($name))
            ->unique(fn ($name) => mb_strtolower($name))
            ->values()
            ->all();
        $defined = array_values($p->variants ?? []);

        return [
            'id'              => $p->code,
            'sku'             => $p->code,
            'name'            => $p->name,
            'category'        => $p->category,
            'brand'           => $p->brand,
            'model'           => $p->model,
            'unitMeasure'     => $p->unit_measure,
            // Pack size / supplier minimum (Phase 8; null = none).
            'packSize'        => $p->pack_size !== null ? (int) $p->pack_size : null,
            'minOrderQty'     => $p->min_order_qty !== null ? (int) $p->min_order_qty : null,
            // Forecast formula chosen in Forecasting (Phase 9 follow-up, 2026-12-04).
            // 2026-12-05: no hand choice = "Automatic (demand profile)" (the profile picks it in Forecasting).
            'forecastMethod'  => in_array($p->forecast_method, \App\Services\SalesForecastService::HAND_METHODS, true)
                ? \App\Services\SalesForecastService::METHOD_NAMES[$p->forecast_method]
                : (\App\Services\SalesForecastService::autoProfileOn() ? \App\Services\SalesForecastService::METHOD_NAMES['auto'] : \App\Services\SalesForecastService::FORMULA),
            // Cost prices only for roles that may open Products (2026-11-07).
            'unitCost'        => $this->canSeeCost() ? $p->unit_cost : null,
            // Selling price for new sales (2026-12-05; null = the last selling price is used).
            'sellingPrice'    => $p->selling_price !== null ? round((float) $p->selling_price, 2) : null,
            'image'           => $this->photos()->url($p),   // a short link, not the photo itself
            // definedVariants: the product's own list (edited in the product modal;
            // Stock Control picks from it). recordedVariants: names found on
            // existing stock movements. variants: both, for the table/search.
            'definedVariants'  => $defined,
            'recordedVariants' => $variants,
            'variants'        => $this->mergeVariants($defined, $variants),
            'stock'           => $p->stock_on_hand,
            'supplierId'      => $p->supplier_id,
            'supplierName'    => $p->supplier?->name,
            'supplierContact' => $p->supplier?->contact,
            'company'         => $p->supplier?->company,
            'supplierInfo'    => $p->supplier?->name,
            'safetyStock'     => $p->safetyStock?->safety_stock ?? \App\Services\ReorderPointService::DEFAULT_SAFETY_STOCK,
            // Annual demand = real sales (trailing 12 months); the old typed
            // policy value is no longer used.
            'annualDemand'    => $demandFromHistory ?: null,
            // Product policy lead time first, then the supplier's lead time,
            // then the default lead time from Settings (2026-11-11).
            'leadTimeDays'    => $p->safetyStock?->lead_time_days ?? $p->supplier?->lead_time_days ?? $this->defaultLeadTime(),
            'supplierLeadTimeDays' => $p->supplier?->lead_time_days,
            'orderingCost'    => self::canSeeEoqCosts() ? $p->safetyStock?->ordering_cost : null,
            'holdingCost'     => self::canSeeEoqCosts() ? $p->safetyStock?->holding_cost : null,
            // Units sold (stock out) in the trailing 12 months — real demand.
            'demandFromHistory' => $demandFromHistory,
            // True once the product has a stock entry (see index()).
            'inStockControl'  => $inStockControl,
        ] + $this->overstockFields($p, $levels ?? app(\App\Services\ReorderPointService::class), $productsById);
    }

    /**
     * Overstock (2026-12-04, panel revision 3.1): maximum level, days of
     * stock, Overstock flag, "sales trending down" and "being replaced by".
     * All worked out on the server (ReorderPointService); screens only show it.
     */
    private function overstockFields(Product $p, \App\Services\ReorderPointService $levels, ?\Illuminate\Support\Collection $productsById = null): array
    {
        $replacement = null;
        if ($p->replaced_by_product_id !== null) {
            $replacement = $productsById !== null
                ? $productsById->get($p->replaced_by_product_id)
                : Product::query()->withoutPhoto()->find($p->replaced_by_product_id);
        }

        return $levels->stockLevels($p) + [
            // Typed maximum (null = Formula).
            'maxPoint'     => $p->safetyStock?->max_point,
            'trendingDown' => $levels->trendingDown($p),
            'replacedBy'   => $replacement ? ['productId' => $replacement->code, 'productName' => $replacement->name] : null,
        ];
    }

    /**
     * PUT /api/products/{code}/replaced-by — mark a product as being replaced
     * by a newer one, or clear the mark (Super Admin; 2026-12-04, panel
     * revision 3.1). Body: { replacedBy: "<product code>" | null }.
     */
    public function setReplacedBy(Request $request, string $code)
    {
        if (! Product::hasReplacedByColumn()) {
            abort(503, 'Run the latest database update first (php artisan migrate).');
        }
        $data = $request->validate([
            'replacedBy' => ['nullable', 'string', \Illuminate\Validation\Rule::exists('products', 'code')->whereNull('deleted_at')],
        ]);
        $product = Product::query()->withoutPhoto()->where('code', $code)->firstOrFail();
        $newer = isset($data['replacedBy']) && $data['replacedBy'] !== ''
            ? Product::query()->withoutPhoto()->where('code', $data['replacedBy'])->firstOrFail()
            : null;

        if ($newer !== null) {
            if ($newer->id === $product->id) {
                throw \Illuminate\Validation\ValidationException::withMessages(['replacedBy' => 'A product cannot replace itself.']);
            }
            if ((int) $newer->replaced_by_product_id === $product->id) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'replacedBy' => "{$newer->name} is already marked as being replaced by {$product->name}.",
                ]);
            }
        }

        $before = $product->replaced_by_product_id;
        $product->forceFill(['replaced_by_product_id' => $newer?->id])->save();

        if ((int) $before !== (int) $newer?->id) {
            $newer
                ? \App\Models\ActivityLog::record('product.replaced_by', "Marked {$product->name} as being replaced by {$newer->name}", 'boxes', ['product' => $product->name, 'replacedBy' => $newer->name])
                : \App\Models\ActivityLog::record('product.replaced_by', "Removed the \"being replaced\" mark from {$product->name}", 'boxes', ['product' => $product->name]);
        }

        return response()->json([
            'productId'  => $product->code,
            'replacedBy' => $newer ? ['productId' => $newer->code, 'productName' => $newer->name] : null,
        ]);
    }

    /** Defined variants first, then any recorded ones not already listed. */
    private function mergeVariants(array $defined, array $recorded): array
    {
        $seen = array_flip(array_map('mb_strtolower', $defined));
        foreach ($recorded as $name) {
            if (! isset($seen[mb_strtolower($name)])) {
                $defined[] = $name;
                $seen[mb_strtolower($name)] = true;
            }
        }

        return $defined;
    }

    /**
     * Saved ordering / holding costs: Admin and Super Admin, or anyone whose
     * role has the calculator (Role Access "Economic Order Quantity" box) —
     * before 2026-11-10 a Staff member with the calculator saw them empty.
     */
    private static function canSeeEoqCosts(): bool
    {
        $user = auth()->user();

        return (bool) ($user?->isAdminOrAbove() || \App\Services\RoleAccessService::allows($user, 'calculator.use'));
    }

    /** Default lead time from Settings, read once per request (2026-11-11). */
    private bool $defaultLeadTimeLoaded = false;
    private ?int $defaultLeadTimeValue = null;

    private function defaultLeadTime(): ?int
    {
        if (! $this->defaultLeadTimeLoaded) {
            $this->defaultLeadTimeValue = \App\Models\AppSetting::defaultLeadTimeDays();
            $this->defaultLeadTimeLoaded = true;
        }

        return $this->defaultLeadTimeValue;
    }
}
