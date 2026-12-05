<?php

namespace App\Support;

use Illuminate\Support\Facades\Cache;

/**
 * Why a signed-in person was thrown out (2026-11-03).
 *
 * When a Super Admin deactivates or deletes an account, that account's
 * sessions are removed right away, so its next request is "not signed in".
 * Before removing them we leave a short note (30 minutes) under each removed
 * session's id. The next "not signed in" answer for that browser then says
 * WHY (deactivated / deleted), so the screen can show the 5-second pop-up.
 * The note only explains; it never lets anyone back in.
 */
class AccountSignout
{
    public const DEACTIVATED = 'account_deactivated';
    public const DELETED = 'account_deleted';
    public const ENDED = 'account_session_ended';
    // 2026-11-16: the password was changed on another device / two-step sign-in was reset.
    public const PASSWORD_CHANGED = 'account_password_changed';
    public const TWO_FACTOR_RESET = 'account_two_factor_reset';
    // 2026-12-04 (panel revision 1.7): the account signed in on another
    // device, and only one device may be signed in at a time.
    public const SIGNED_IN_ELSEWHERE = 'account_signed_in_elsewhere';

    // 2026-12-05: the Super Admin turned on maintenance mode (Settings).
    public const MAINTENANCE = 'system_maintenance';

    private const PREFIX = 'account_signout:';

    public static function remember(string $sessionId, string $reason): void
    {
        if ($sessionId !== '') {
            Cache::put(self::PREFIX.$sessionId, $reason, now()->addMinutes(30));
        }
    }

    public static function reasonFor(?string $sessionId): ?string
    {
        if (! $sessionId) {
            return null;
        }
        $reason = Cache::get(self::PREFIX.$sessionId);

        return is_string($reason) ? $reason : null;
    }

    /** The JSON answer the screen understands (see src/layouts/App.jsx). */
    public static function payload(string $reason): array
    {
        if ($reason === self::MAINTENANCE) {
            return self::maintenancePayload();
        }

        $message = match ($reason) {
            self::DEACTIVATED => 'Your account has been deactivated by a Super Admin. You have been signed out. Please contact the Super Admin if you think this is a mistake.',
            self::DELETED => 'Your account has been deleted by a Super Admin. You have been signed out and can no longer use this account.',
            self::PASSWORD_CHANGED => 'The password of this account was changed on another device, so you have been signed out here. Sign in with the new password.',
            self::TWO_FACTOR_RESET => 'A Super Admin reset two-step sign-in for this account, so you have been signed out. Sign in again and connect your authenticator app.',
            self::SIGNED_IN_ELSEWHERE => 'You were signed out because your account signed in on another device. Only one device can be signed in at a time.',
            default => 'This account session is no longer active. Please sign in again.',
        };

        return ['code' => $reason, 'message' => $message];
    }

    /** Maintenance mode answer: fixed message + the optional "until" time. */
    public static function maintenancePayload(): array
    {
        $until = \App\Models\AppSetting::maintenanceUntil();
        $message = 'The system is under maintenance. Please come back later.';
        if ($until) {
            $message .= ' Expected back: '.$until->copy()->setTimezone('Asia/Manila')->format('M j, Y g:i A').'.';
        }

        return [
            'code' => self::MAINTENANCE,
            'message' => $message,
            'until' => $until?->toIso8601String(),
        ];
    }
}
