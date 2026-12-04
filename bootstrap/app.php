<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use App\Http\Middleware\EnsureActiveUser;
use App\Http\Middleware\EnsureFeatureAccess;
use App\Http\Middleware\EnsureUserHasRole;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->alias([
            'active' => EnsureActiveUser::class,
            'role' => EnsureUserHasRole::class,
            'feature' => EnsureFeatureAccess::class,
        ]);
        // No named "login" route here: the sign-in screen is the home page.
        // /api requests get no redirect at all (they answer 401 JSON below).
        $middleware->redirectGuestsTo(
            fn (\Illuminate\Http\Request $request) => $request->is('api/*') ? null : '/'
        );
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        // Every /api answer is JSON, even when a request forgot the
        // "Accept: application/json" header (2026-12-04): an unsigned request
        // gets 401 JSON instead of a redirect to a "login" route this app does
        // not have (server log: "Route [login] not defined").
        $exceptions->shouldRenderJsonWhen(
            fn (\Illuminate\Http\Request $request) => $request->is('api/*') || $request->expectsJson()
        );
        // A browser whose account was just deactivated or deleted gets the
        // reason with its "not signed in" answer, so the screen can show the
        // "You've been signed out" pop-up (see App\Support\AccountSignout).
        $exceptions->render(function (\Illuminate\Auth\AuthenticationException $exception, \Illuminate\Http\Request $request) {
            if (! $request->expectsJson() || ! $request->hasSession()) {
                return null;
            }
            $reason = \App\Support\AccountSignout::reasonFor($request->session()->getId());

            return $reason
                ? response()->json(\App\Support\AccountSignout::payload($reason), 401)
                : null;
        });
    })->create();
