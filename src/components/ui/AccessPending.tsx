"use client";
import React from 'react';
import { useSession } from '@/lib/auth/session';

/**
 * "NO PERMISSION" ONLY ONCE THE PERMISSIONS ARE KNOWN.
 *
 * After a reload the session has no user until /auth/refresh and /auth/me have
 * answered, and `can()` is false for that whole time — rightly, so nothing is
 * unlocked early. But a screen that said "you do not have the right" on
 * `!can(...)` said it to EVERYONE for that second or two, people who hold the
 * right included (KORAKIT 2026-12-24, Container Inquiry, the account chip
 * still on "Loading…").
 *
 * So a refusal waits for `permissionsReady`. These two are the pieces a screen
 * uses for it; `can()` itself is unchanged.
 */

/** Stands in for a screen's refusal while the permissions are still being read. */
export function AccessPending() {
  return (
    <div className="gecko-card gecko-card-padded gecko-dash-placeholder" role="status" aria-busy="true">
      <span className="gecko-spinner gecko-spinner-sm" /> Loading…
    </div>
  );
}

/** Shows a refusal only once the permissions are known; `fallback` (default nothing) until then. */
export function WhenDenied({ children, fallback = null }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const { permissionsReady } = useSession();
  return <>{permissionsReady ? children : fallback}</>;
}
