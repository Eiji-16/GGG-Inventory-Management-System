<?php

namespace Tests\Feature;

use App\Models\ActivityLog;
use App\Models\User;
use App\Support\AccountSignout;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * 2026-12-04 (panel revision 1.7): one active sign-in per account. Signing in
 * on a new device signs the older device out, with the reason for its pop-up.
 * Other accounts and "Remember this device" are not affected.
 */
class SingleActiveSignInTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // The live site keeps sessions in the database (phpunit.xml uses "array").
        config(['session.driver' => 'database']);
    }

    /** A session row as if the account were signed in on another device. */
    private function sessionOnAnotherDevice(User $user, ?int $lastActivity = null): string
    {
        $id = str_repeat(substr(md5((string) mt_rand()), 0, 8), 5);   // 40 characters
        DB::table('sessions')->insert([
            'id' => $id,
            'user_id' => $user->id,
            'ip_address' => '10.0.0.7',
            'user_agent' => 'Phone browser',
            'payload' => base64_encode(serialize([])),
            'last_activity' => $lastActivity ?? now()->timestamp,
        ]);

        return $id;
    }

    private function signIn(User $user): void
    {
        $this->postJson('/auth/login', ['email' => $user->email, 'password' => 'password'])
            ->assertOk()
            ->assertJsonPath('user.id', $user->id);
    }

    public function test_signing_in_signs_out_the_other_device(): void
    {
        $user = User::factory()->create(['status' => User::STATUS_ACTIVE]);
        $deviceA = $this->sessionOnAnotherDevice($user);

        $this->signIn($user);   // device B

        $this->assertDatabaseMissing('sessions', ['id' => $deviceA]);
        $this->assertSame(AccountSignout::SIGNED_IN_ELSEWHERE, AccountSignout::reasonFor($deviceA));
        $this->assertDatabaseHas('activity_logs', [
            'user_id' => $user->id,
            'action' => 'login.other_device',
            'description' => 'Signed in on a new device; the other device was signed out',
        ]);
    }

    public function test_the_signed_out_device_is_told_why(): void
    {
        $sessionId = str_repeat('d', 40);
        AccountSignout::remember($sessionId, AccountSignout::SIGNED_IN_ELSEWHERE);

        $this->withCredentials()->withCookie(config('session.cookie'), $sessionId)
            ->getJson('/auth/user')
            ->assertUnauthorized()
            ->assertJsonPath('code', AccountSignout::SIGNED_IN_ELSEWHERE)
            ->assertJsonPath('message', 'You were signed out because your account signed in on another device. Only one device can be signed in at a time.');
    }

    public function test_only_the_new_device_stays_signed_in_and_other_accounts_are_untouched(): void
    {
        $user = User::factory()->create(['status' => User::STATUS_ACTIVE]);
        $other = User::factory()->create(['status' => User::STATUS_ACTIVE]);
        $this->sessionOnAnotherDevice($user);
        $this->sessionOnAnotherDevice($user);
        $othersSession = $this->sessionOnAnotherDevice($other);

        $this->signIn($user);

        // Only the new device's session is left for this account.
        $this->assertSame(1, DB::table('sessions')->where('user_id', $user->id)->count());
        $this->assertDatabaseHas('sessions', ['id' => $othersSession, 'user_id' => $other->id]);
        $this->assertDatabaseHas('activity_logs', [
            'user_id' => $user->id,
            'action' => 'login.other_device',
            'description' => 'Signed in on a new device; 2 other devices were signed out',
        ]);
    }

    public function test_super_admin_is_included(): void
    {
        $admin = User::factory()->create(['role' => User::ROLE_SUPER_ADMIN, 'status' => User::STATUS_ACTIVE]);
        $deviceA = $this->sessionOnAnotherDevice($admin);

        $this->signIn($admin);

        $this->assertDatabaseMissing('sessions', ['id' => $deviceA]);
    }

    public function test_old_expired_sessions_are_cleared_without_a_note_or_log(): void
    {
        $user = User::factory()->create(['status' => User::STATUS_ACTIVE]);
        $expired = $this->sessionOnAnotherDevice($user, now()->subDays(3)->timestamp);

        $this->signIn($user);

        $this->assertDatabaseMissing('sessions', ['id' => $expired]);
        $this->assertNull(AccountSignout::reasonFor($expired));
        $this->assertSame(0, ActivityLog::where('action', 'login.other_device')->count());
    }

    public function test_remembered_devices_keep_working(): void
    {
        // "Remember this device" is tied to auth_version: a new sign-in must not change it.
        $user = User::factory()->create(['status' => User::STATUS_ACTIVE]);
        $before = (int) $user->auth_version;
        $this->sessionOnAnotherDevice($user);

        $this->signIn($user);

        $this->assertSame($before, (int) $user->fresh()->auth_version);
    }
}
