<?php

namespace App\Http\Controllers;

use App\Models\AppSetting;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * "New" stock entries in Stock Control → History (2026-12-05, team; Sir Lester
 * "highlight the changes"). Each user has their own read state:
 *   readAt  = everything recorded before this time is read ("Mark all as read")
 *   readIds = entries recorded after readAt that the user clicked (read one by one)
 * Saved in app_settings "stock_read.user.{id}" (no migration).
 *
 * GET /api/stock-read                 → {readAt, readIds}  (first time: readAt = now, so old entries aren't "new")
 * PUT /api/stock-read {all: true}     → mark all as read
 * PUT /api/stock-read {id: 123}       → mark one entry as read
 */
class StockReadController extends Controller
{
    private const MAX_IDS = 500;

    public function show(Request $request): JsonResponse
    {
        return response()->json($this->state($request))->header('Cache-Control', 'no-store');
    }

    public function update(Request $request): JsonResponse
    {
        $data = $request->validate([
            'all' => ['sometimes', 'boolean'],
            'id' => ['required_without:all', 'nullable', 'integer', 'min:1'],
        ]);
        $state = $this->state($request);
        if (! empty($data['all'])) {
            $state = ['readAt' => now()->toIso8601String(), 'readIds' => []];
        } elseif (! empty($data['id'])) {
            $ids = array_values(array_unique(array_merge($state['readIds'], [(int) $data['id']])));
            $state['readIds'] = array_slice($ids, -self::MAX_IDS);
        }
        $this->save($request, $state);

        return response()->json($state);
    }

    private function key(Request $request): string
    {
        return 'stock_read.user.'.$request->user()->id;
    }

    /** @return array{readAt: string, readIds: int[]} */
    private function state(Request $request): array
    {
        $saved = json_decode((string) AppSetting::get($this->key($request), ''), true);
        if (! is_array($saved) || empty($saved['readAt'])) {
            $saved = ['readAt' => now()->toIso8601String(), 'readIds' => []];
            $this->save($request, $saved);
        }

        return [
            'readAt' => (string) $saved['readAt'],
            'readIds' => array_values(array_map('intval', (array) ($saved['readIds'] ?? []))),
        ];
    }

    private function save(Request $request, array $state): void
    {
        AppSetting::put($this->key($request), json_encode($state));
    }
}
