"use client";
import React from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { AccessPending } from '@/components/ui/AccessPending';
import { useSession } from '@/lib/auth/session';

/**
 * A SCREEN'S OWN VIEW RIGHT (one right per button, 2026-12-26).
 *
 * The yard and dashboard screens have a `.view` right the API does not check
 * ("screen only"), so the screen asks it itself. Three answers, so a refusal is
 * never said while the sign-in is still loading:
 *   'yes'      the user holds it (at the depot, when one is given);
 *   'pending'  the permissions are not known yet — or the user holds it
 *              somewhere and the depot is not known yet;
 *   'no'       known not to hold it.
 *
 * `branchId` undefined asks tenant-wide (`can`); a string or null asks at that
 * depot (`canAt`).
 */
export type ScreenAccessState = 'yes' | 'pending' | 'no';

export function useScreenAccess(right: string, branchId?: string | null): ScreenAccessState {
  const { can, canAt, permissionsReady } = useSession();
  if (branchId === undefined ? can(right) : canAt(right, branchId)) return 'yes';
  if (!permissionsReady) return 'pending';
  if (!branchId && branchId !== undefined && can(right)) return 'pending';
  return 'no';
}

/** What a screen shows in place of itself when the answer is not 'yes'. */
export function ScreenAccessBlock({ state, screen }: { state: ScreenAccessState; screen: string }) {
  if (state === 'pending') return <AccessPending />;
  return (
    <EmptyState
      icon="lock"
      title={`You do not have access to ${screen}`}
      description="Ask for it at Configuration → Users & Roles."
    />
  );
}
