<?php

namespace App\Http\Controllers;

use App\Models\ActivityLog;
use App\Models\AppSetting;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * System rules (2026-11-11, Settings → "Security and defaults", Super Admin).
 *
 * GET /api/settings/system  every signed-in user: the default lead time and
 *                           whether the authenticator is required. The
 *                           Super Admin also gets the last backup time.
 * PUT /api/settings/system  Super Admin only (route): save either value.
 *
 * Saved in app_settings (no migration): "default_lead_time_days",
 * "require_authenticator" ("1" = on), and since 2026-12-05 maintenance mode:
 * "maintenance_mode" ("1" = on) + "maintenance_until" (optional ISO time).
 */
class SystemPreferencesController extends Controller
{
    /** A backup older than this many days shows the Dashboard reminder. */
    public const BACKUP_REMINDER_DAYS = 7;

    public function show(Request $request): JsonResponse
    {
        $body = [
            'defaultLeadTimeDays' => AppSetting::defaultLeadTimeDays(),
            'requireAuthenticator' => AppSetting::requireAuthenticator(),
            // Maintenance mode (2026-12-05): only the Super Admin can get here while it is on.
            'maintenanceMode' => AppSetting::maintenanceOn(),
            'maintenanceUntil' => AppSetting::maintenanceUntil()?->toIso8601String(),
        ];

        if ($request->user()?->role === User::ROLE_SUPER_ADMIN) {
            // Last full backup = the newest "Exported a full database backup" entry.
            $last = ActivityLog::query()->where('action', 'system.export')->latest()->value('created_at');
            $lastAt = $last ? \Illuminate\Support\Carbon::parse($last) : null;
            $body['lastBackupAt'] = $lastAt?->toIso8601String();
            $body['backupReminderDays'] = self::BACKUP_REMINDER_DAYS;
            $body['backupDue'] = $lastAt === null || $lastAt->lt(now()->subDays(self::BACKUP_REMINDER_DAYS));
            // 2026-11-12: accounts that chose email codes have two-step
            // sign-in too, so they are not counted as missing.
            $body['accountsWithoutAuthenticator'] = User::query()
                ->where('status', User::STATUS_ACTIVE)
                ->where(fn ($q) => $q->whereNull('two_factor_confirmed_at')->orWhereNull('two_factor_secret'))
                ->get()
                ->reject(fn (User $user) => $user->usesEmailTwoFactor())
                ->count();
        }

        return response()->json($body)->header('Cache-Control', 'no-store');
    }

    public function update(Request $request): JsonResponse
    {
        $data = $request->validate([
            'defaultLeadTimeDays' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:365'],
            'requireAuthenticator' => ['sometimes', 'boolean'],
            'maintenanceMode' => ['sometimes', 'boolean'],
            'maintenanceUntil' => ['sometimes', 'nullable', 'date', 'after:now'],
        ], [
            'maintenanceUntil.after' => 'The "until" time must be later than now.',
            'maintenanceUntil.date' => 'Choose a valid date and time.',
            'defaultLeadTimeDays.max' => 'The default lead time cannot exceed 365 days.',
            'defaultLeadTimeDays.integer' => 'Enter the default lead time as a whole number of days.',
        ]);

        if (array_key_exists('defaultLeadTimeDays', $data)) {
            $before = AppSetting::defaultLeadTimeDays();
            $after = $data['defaultLeadTimeDays'];
            AppSetting::put('default_lead_time_days', $after === null ? null : (string) $after);
            if ($before !== $after) {
                ActivityLog::record('settings.lead_time', $after === null
                    ? 'Cleared the default lead time'
                    : "Set the default lead time to {$after} ".($after === 1 ? 'day' : 'days'), 'settings', [
                        'from' => $before,
                        'to' => $after,
                    ]);
            }
        }

        if (array_key_exists('requireAuthenticator', $data)) {
            $before = AppSetting::requireAuthenticator();
            $after = (bool) $data['requireAuthenticator'];
            AppSetting::put('require_authenticator', $after ? '1' : '0');
            if ($before !== $after) {
                ActivityLog::record('settings.require_2fa', $after
                    ? 'Turned on: every account must use two-step sign-in (authenticator app or email codes)'
                    : 'Turned off: two-step sign-in is no longer required', 'shield');
            }
        }

        if (array_key_exists('maintenanceUntil', $data)) {
            $until = $data['maintenanceUntil'] ? \Illuminate\Support\Carbon::parse($data['maintenanceUntil']) : null;
            AppSetting::put('maintenance_until', $until?->toIso8601String());
        }

        if (array_key_exists('maintenanceMode', $data)) {
            $before = AppSetting::maintenanceOn();
            $after = (bool) $data['maintenanceMode'];
            AppSetting::put('maintenance_mode', $after ? '1' : '0');
            if (! $after) {
                AppSetting::put('maintenance_until', null);   // the next time starts clean
            }
            if ($before !== $after) {
                $until = AppSetting::maintenanceUntil();
                ActivityLog::record('settings.maintenance', $after
                    ? 'Turned on maintenance mode: everyone except the Super Admin was signed out'
                        .($until ? ' (expected back '.$until->copy()->setTimezone('Asia/Manila')->format('M j, Y g:i A').')' : '')
                    : 'Turned off maintenance mode: everyone can sign in again', 'shield');
            }
        }

        return $this->show($request);
    }
}
