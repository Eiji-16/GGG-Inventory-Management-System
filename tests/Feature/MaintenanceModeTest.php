<?php

namespace Tests\Feature;

use App\Models\AppSetting;
use App\Models\User;
use App\Support\AccountSignout;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * 2026-12-05: Maintenance mode (Settings, Super Admin). While it is on,
 * everyone except the Super Admin is signed out and cannot sign in; they get
 * a fixed message plus the optional "Expected back" time.
 */
class MaintenanceModeTest extends TestCase
{
    use RefreshDatabase;

    private function user(string $role): User
    {
        return User::factory()->create(['role' => $role, 'status' => User::STATUS_ACTIVE]);
    }

    public function test_staff_and_admin_cannot_sign_in_while_it_is_on(): void
    {
        AppSetting::put('maintenance_mode', '1');

        foreach ([User::ROLE_STAFF, User::ROLE_ADMIN] as $role) {
            $user = $this->user($role);
            $this->postJson('/auth/login', ['email' => $user->email, 'password' => 'password'])
                ->assertStatus(503)
                ->assertJsonPath('code', AccountSignout::MAINTENANCE)
                ->assertJsonPath('message', 'The system is under maintenance. Please come back later.');
            $this->assertGuest();
        }
    }

    public function test_the_super_admin_can_still_sign_in(): void
    {
        AppSetting::put('maintenance_mode', '1');
        $admin = $this->user(User::ROLE_SUPER_ADMIN);

        $this->postJson('/auth/login', ['email' => $admin->email, 'password' => 'password'])
            ->assertOk()
            ->assertJsonPath('user.id', $admin->id);
    }

    public function test_a_signed_in_staff_is_signed_out_with_the_reason(): void
    {
        $staff = $this->user(User::ROLE_STAFF);
        AppSetting::put('maintenance_mode', '1');
        AppSetting::put('maintenance_until', now()->addHours(2)->toIso8601String());

        $response = $this->actingAs($staff)->getJson('/auth/user')
            ->assertUnauthorized()
            ->assertJsonPath('code', AccountSignout::MAINTENANCE);
        $this->assertStringContainsString('Expected back:', $response->json('message'));
        $this->assertNotNull($response->json('until'));
    }

    public function test_only_the_super_admin_can_turn_it_on_and_it_is_logged(): void
    {
        $this->actingAs($this->user(User::ROLE_ADMIN))
            ->putJson('/api/settings/system', ['maintenanceMode' => true])
            ->assertForbidden();
        $this->assertFalse(AppSetting::maintenanceOn());

        $this->actingAs($this->user(User::ROLE_SUPER_ADMIN))
            ->putJson('/api/settings/system', [
                'maintenanceMode' => true,
                'maintenanceUntil' => now()->addHour()->toIso8601String(),
            ])
            ->assertOk()
            ->assertJsonPath('maintenanceMode', true);

        $this->assertTrue(AppSetting::maintenanceOn());
        $this->assertNotNull(AppSetting::maintenanceUntil());
        $this->assertDatabaseHas('activity_logs', ['action' => 'settings.maintenance']);
    }

    public function test_turning_it_off_clears_the_time_and_lets_everyone_in(): void
    {
        $admin = $this->user(User::ROLE_SUPER_ADMIN);
        AppSetting::put('maintenance_mode', '1');
        AppSetting::put('maintenance_until', now()->addHour()->toIso8601String());

        $this->actingAs($admin)
            ->putJson('/api/settings/system', ['maintenanceMode' => false])
            ->assertOk()
            ->assertJsonPath('maintenanceMode', false)
            ->assertJsonPath('maintenanceUntil', null);

        $staff = $this->user(User::ROLE_STAFF);
        $this->postJson('/auth/login', ['email' => $staff->email, 'password' => 'password'])->assertOk();
    }

    public function test_a_past_until_time_is_refused(): void
    {
        $this->actingAs($this->user(User::ROLE_SUPER_ADMIN))
            ->putJson('/api/settings/system', [
                'maintenanceMode' => true,
                'maintenanceUntil' => now()->subHour()->toIso8601String(),
            ])
            ->assertStatus(422);
        $this->assertFalse(AppSetting::maintenanceOn());
    }
}
