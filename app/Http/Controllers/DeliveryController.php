<?php

namespace App\Http\Controllers;

use App\Models\ActivityLog;
use App\Models\AppSetting;
use App\Models\Product;
use App\Models\StockMovement;
use App\Services\ReorderPointService;
use App\Services\StockMovementService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Validation\ValidationException;

/**
 * Reorder List → Deliveries (2026-12-05, Sir Lester "show when the product
 * arrived" + Purchase Order Tracking; team: a tabulated history with Undo).
 *
 * GET  /api/deliveries                     → the newest arrivals (non-correction Stock In)
 * POST /api/deliveries/{stockMovement}/undo → take a delivery back (mis-click)
 *
 * An arrival that counted toward a saved Restock Report line has a
 * "restock.delivery" activity log (StockMovementController::store): it gives
 * the requested date, expected date and how many days it took, and lets Undo
 * put the quantity back to Incoming. Undo has no time limit (team); it is
 * refused when the units were already sold or used (stock can't go below 0).
 * No new table: stock entries + activity logs + app_settings.
 */
class DeliveryController extends Controller
{
    public const LIMIT = 300;

    public function index(ReorderPointService $levels): JsonResponse
    {
        $undoLogs = ActivityLog::query()->where('action', 'restock.undo')->latest()->limit(500)->get()
            ->keyBy(fn (ActivityLog $log) => (int) ($log->meta['movementId'] ?? 0));

        $moves = StockMovement::withTrashed()
            ->with(['product' => fn ($q) => $q->withTrashed()->withoutPhoto()->with(['safetyStock', 'supplier'])])
            ->where('movement_type', 'in')
            ->where('is_adjustment', false)
            ->where(function ($q) use ($undoLogs) {
                $q->whereNull('deleted_at')->orWhereIn('id', $undoLogs->keys()->filter()->all() ?: [0]);
            })
            ->orderByDesc('movement_date')
            ->orderByDesc('id')
            ->limit(self::LIMIT)
            ->get();

        $deliveryLogs = ActivityLog::query()->where('action', 'restock.delivery')
            ->whereIn('meta->movementId', $moves->pluck('id')->all() ?: [0])
            ->get()
            ->keyBy(fn (ActivityLog $log) => (int) ($log->meta['movementId'] ?? 0));
        $proofs = $this->movementIdsWithProof();

        $rows = $moves->map(function (StockMovement $m) use ($deliveryLogs, $undoLogs, $proofs, $levels) {
            $product = $m->product;
            $log = $deliveryLogs->get($m->id);
            $line = is_array($log?->meta['line'] ?? null) ? $log->meta['line'] : null;
            $arrived = $m->movement_date?->toDateString();
            $requestedAt = $line['savedAt'] ?? null;
            $leadTime = $product && ! $product->trashed() ? $levels->leadTimeDays($product) : null;
            $expectedAt = $requestedAt && $leadTime !== null ? Carbon::parse($requestedAt)->addDays($leadTime)->toDateString() : null;
            $took = $requestedAt && $arrived ? (int) Carbon::parse($requestedAt)->diffInDays(Carbon::parse($arrived), true) : null;
            $undo = $undoLogs->get($m->id);
            $qty = (int) $m->qty;
            $blocked = null;
            if ($m->trashed()) {
                $blocked = 'Already undone';
            } elseif (! $product || $product->trashed()) {
                $blocked = 'The product is in the Trash Bin';
            } elseif ((int) $product->stock_on_hand < $qty) {
                $blocked = 'Some of these units were already sold or used, so it can\'t be undone';
            } elseif ($log && (int) ($log->meta['qty'] ?? $qty) < $qty) {
                $blocked = 'This delivery was added to another Stock In of the same day — change it in Stock Control';
            }

            return [
                'id' => $m->id,
                'productId' => $product?->code,
                'productName' => $product?->name ?? $m->product_name,
                'variantName' => $m->variant_name,
                'date' => $arrived,
                'createdAt' => $m->created_at?->toIso8601String(),
                'qty' => $qty,
                'unitPrice' => $m->unit_price !== null ? (float) $m->unit_price : null,
                'recordedBy' => $m->recorded_by,
                'hasProof' => isset($proofs[$m->id]),
                'fromRestockReport' => $log !== null,
                'requestedAt' => $requestedAt,
                'expectedAt' => $expectedAt,
                'tookDays' => $took,
                'late' => $expectedAt !== null && $arrived !== null && $arrived > $expectedAt,
                'undone' => $m->trashed() ? [
                    'at' => $undo?->created_at?->toIso8601String(),
                    'by' => $undo?->user?->name,
                ] : null,
                'canUndo' => $blocked === null,
                'undoBlockedReason' => $blocked,
            ];
        })->values();

        return response()->json(['received' => $rows, 'limit' => self::LIMIT])->header('Cache-Control', 'no-store');
    }

    public function undo(Request $request, StockMovement $stockMovement, StockMovementService $service): JsonResponse
    {
        if ($stockMovement->movement_type !== 'in' || $stockMovement->is_adjustment) {
            throw ValidationException::withMessages(['delivery' => 'Only a delivery (Stock In) can be undone here.']);
        }
        $product = Product::withTrashed()->find($stockMovement->product_id);
        if (! $product || $product->trashed()) {
            throw ValidationException::withMessages(['delivery' => 'The product is in the Trash Bin. Restore it first.']);
        }
        $qty = (int) $stockMovement->qty;
        $log = ActivityLog::query()->where('action', 'restock.delivery')
            ->where('meta->movementId', $stockMovement->id)->latest()->first();
        if ($log && (int) ($log->meta['qty'] ?? $qty) < $qty) {
            throw ValidationException::withMessages(['delivery' => 'This delivery was added to another Stock In of the same day. Change it in Stock Control instead.']);
        }

        // Same rules as deleting the entry in Stock Control (refused when the
        // units were already sold or used: stock can't go below 0).
        try {
            $service->delete($stockMovement, $request->user());
        } catch (ValidationException $exception) {
            throw ValidationException::withMessages([
                'delivery' => 'Some of these units were already sold or used, so this delivery can\'t be undone. '.collect($exception->errors())->flatten()->first(),
            ]);
        }

        // Put the quantity back to Incoming (the saved Restock Report line).
        $restored = false;
        $line = is_array($log?->meta['line'] ?? null) ? $log->meta['line'] : null;
        if ($line !== null) {
            $key = StockMovementController::restockReportKey($product->code);
            $current = json_decode((string) AppSetting::get($key, ''), true);
            if (is_array($current) && ($current['savedAt'] ?? null) === ($line['savedAt'] ?? null)) {
                $current['received'] = max(0, (int) ($current['received'] ?? 0) - $qty);
                AppSetting::put($key, json_encode($current));
                $restored = true;
            } elseif (! is_array($current)) {
                // The line had closed (fully arrived): open it again.
                $line['received'] = max(0, (int) ($log->meta['receivedAfter'] ?? $qty) - $qty);
                unset($line['lastDeliveryAt']);
                AppSetting::put($key, json_encode($line));
                $restored = true;
            }
        }

        ActivityLog::record('restock.undo', "Undid a delivery — {$product->name} (−{$qty})".($restored ? ', back to Incoming' : ''), 'boxes', [
            'productId' => $product->code,
            'product' => $product->name,
            'movementId' => $stockMovement->id,
            'qty' => $qty,
            'backToIncoming' => $restored,
        ]);

        return response()->json(['undone' => true, 'backToIncoming' => $restored]);
    }

    /** Movement ids that have a proof photo folder (same check as StockMovementController). */
    private function movementIdsWithProof(): array
    {
        try {
            $ids = [];
            foreach (\Illuminate\Support\Facades\Storage::disk('local')->directories('delivery-proofs') as $dir) {
                $ids[(int) basename($dir)] = true;
            }

            return $ids;
        } catch (\Throwable) {
            return [];
        }
    }
}
