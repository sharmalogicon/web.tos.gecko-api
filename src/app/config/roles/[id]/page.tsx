"use client";
import React, { useState } from 'react';
import { AccessPending } from '@/components/ui/AccessPending';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { Field } from '@/components/ui/FormGrid';
import { useToast } from '@/components/ui/Toast';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ApiError } from '@/lib/api/problem';
import { useApi } from '@/lib/api/use-api';
import {
  VIEW_ROLES, deleteRole, groupPermissions, resetRoleRights, rightsEditable, rolePath, saveRole, saveRolePermissions,
  useAdminRights, usePermissions, useRoles,
  type RoleDetail,
} from '@/lib/api/admin-users';
import { useSession } from '@/lib/auth/session';
import { READ_ONLY_NOTE, RIGHTS } from '@/lib/auth/rights';
import { CustomisedBadge } from '../_components/CustomisedBadge';
import { RightsPanel, applySection, diffRights } from '../_components/RightsPanel';

/** A rights save waiting on "are you sure": it takes rights away. */
interface PendingSave { payload: string[]; removed: string[]; what: string; said: string }

/** Writes whose refusal (409 Owner, 400 a right you do not hold) is told in a toast. */
const TOASTED = new Set(['rights', 'reset', 'grant']);

/**
 * ONE ROLE, AND THE RIGHTS IT CARRIES.
 *
 * Until 7 Nov 2026 this screen drew a matrix of modules against seven verbs —
 * view, create, edit, delete, approve, export, print — which no part of the
 * platform has ever used. The real model is a flat list of 99 permission
 * codes (`tos.gate.view`, `revenue.tariff.manage`), grouped by the module they
 * belong to, and a role simply holds some of them. Ticking a box that mapped
 * to nothing was the worst kind of wrong: it looked like the right had been
 * given.
 *
 * A BUILT-IN ROLE'S RIGHTS MAY BE CHANGED, EXCEPT OWNER'S (2026-12-09,
 * feat/editable-builtin-roles). The API says which with `rightsEditable`; the
 * Owner role keeps its list read only, checkboxes disabled rather than hidden,
 * because "Owner can manage roles" is what an administrator comes to check.
 * A built-in role changed since its last reset is "Customised", and "Reset to
 * default" gives back Gecko's standard set. Standard rights it lacks are
 * listed above the panel, each with a Grant.
 *
 * A built-in role still cannot be deleted or made inactive.
 */
export default function RoleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const rights = useAdminRights();
  if (!rights.roles && !rights.ready) return <AccessPending />;
  if (!rights.roles) {
    return (
      <div className="gecko-stack gecko-stack-lg">
        <EmptyState icon="lock" title="This is not yours to open"
          description="Opening roles needs the “Roles & Rights: View” right." />
      </div>
    );
  }
  return <RoleDetailView roleId={id} />;
}

function RoleDetailView({ roleId }: { roleId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const role = useApi<RoleDetail>(rolePath(roleId));
  const { permissions, loading: loadingPerms } = usePermissions();
  const { reload: reloadRoles } = useRoles();
  const { user } = useSession();
  /** One right per button: Edit rights (.edit) opens, Save (.save) stores, Reset (.reset), Delete (.delete). */
  const { role: can } = useAdminRights();
  const canChange = can.edit && can.save;

  const [live, setLive] = useState<RoleDetail | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null);

  const shown = live ?? role.data;
  /** Built in: cannot be deleted or deactivated. */
  const locked = !!shown?.isSystem;
  /** Its rights cannot be changed: the Owner role (or any built-in one on an older API). */
  const rightsLocked = !!shown && !rightsEditable(shown);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [active, setActive] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  /** The rights the drafts were last filled from: what an unsaved edit is measured against. */
  const [filledRights, setFilledRights] = useState<string[]>([]);
  /** A reset replaces the whole set: unsaved edits go with it. */
  const [discardEdits, setDiscardEdits] = useState(false);

  /**
   * Fill the drafts from whichever version of the role is current — on open,
   * and after each save, since every write answers with the whole role.
   * Adjusted during render for the reason given in UserDrawer: an effect
   * paints the empty form for a frame first.
   *
   * Saving ONE section must not lose the edits waiting in the others, so a
   * refill re-applies them on top of the saved rights (an edit the save
   * just made is already in them). Only a reset starts clean.
   */
  // The rights are in the stamp too: a reset need not move `updatedAt`.
  const stamp = shown ? `${shown.roleId}|${shown.updatedAt}|${shown.permissions.join(',')}` : null;
  const [filledFrom, setFilledFrom] = useState<string | null>(null);
  if (shown && stamp !== filledFrom) {
    setFilledFrom(stamp);
    setName(shown.displayName);
    setDescription(shown.description ?? '');
    setActive(shown.isActive);
    if (filledFrom === null || discardEdits) {
      setPicked(shown.permissions);
    } else {
      const { added, removed } = diffRights(picked, filledRights);
      setPicked([...new Set([...shown.permissions.filter(c => !removed.includes(c)), ...added])]);
    }
    setFilledRights(shown.permissions);
    setDiscardEdits(false);
  }

  const run = async (what: string, call: () => Promise<RoleDetail>, said: string) => {
    setBusy(what);
    setFailure(null);
    try {
      setLive(await call());
      toast({ variant: 'success', title: said, message: shown?.displayName ?? '' });
      reloadRoles();
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      if (TOASTED.has(what)) {
        toast({ variant: 'danger', title: err.title, message: err.forField('permissions') ?? err.detail ?? '' });
      } else {
        setFailure(err);
      }
    } finally {
      setBusy(null);
    }
  };

  const removeDone = async () => {
    setConfirmDelete(false);
    setBusy('delete');
    setFailure(null);
    try {
      await deleteRole(roleId);
      toast({ variant: 'success', title: 'Role deleted', message: shown?.displayName ?? '' });
      reloadRoles();
      router.push('/config/roles');
    } catch (e) {
      setFailure(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
      setBusy(null);
    }
  };

  if (role.error) {
    return (
      <div className="gecko-stack gecko-stack-lg">
        <Back />
        <ErrorBanner error={role.error} heading="This role could not be read" />
      </div>
    );
  }
  if (!shown) {
    return (
      <div className="gecko-stack gecko-stack-lg">
        <Back />
        <div className="gecko-cell-meta">Reading the role…</div>
      </div>
    );
  }

  const missing = shown.missingStandardRights ?? [];
  const missingCount = shown.missingStandardRightsCount ?? missing.length;
  const defOf = (code: string) => permissions.find(p => p.permissionCode === code);
  const nameOf = (code: string) => defOf(code)?.displayName ?? code;
  /** The section a right is shown under, for the missing-rights list. */
  const sectionOf = (code: string) => {
    const p = defOf(code);
    return p ? groupPermissions([p])[0]?.name ?? null : null;
  };
  /** Built in and not Owner; worth pressing only when it would change something. */
  const resettable = locked && !rightsLocked;
  const resetUseful = !!shown.rightsCustomised || missingCount > 0;
  const detailsDirty = name !== shown.displayName
    || description !== (shown.description ?? '')
    || active !== shown.isActive;
  /**
   * Save rights: at once when nothing is taken away, after an "are you sure"
   * when something is. Taking "Create and assign roles" off a role you hold
   * yourself locks you out of this screen, and the question says so.
   */
  const saveRights = (payload: string[], what: string, said: string) => {
    const { removed } = diffRights(payload, shown.permissions);
    if (removed.length > 0) setPendingSave({ payload, removed, what, said });
    else void run(what, () => saveRolePermissions(roleId, payload), said);
  };
  // Without View the screen does not open; without Edit / Save its rights cannot be changed back.
  const locksMeOut = (removed: string[]) =>
    [VIEW_ROLES, RIGHTS.role.edit, RIGHTS.role.save].some(c => removed.includes(c)) && !!user?.roles.includes(shown.roleCode);

  return (
    <div className="gecko-stack gecko-stack-lg">
      <Back />

      <div className="gecko-page-header">
        <div className="gecko-page-header-left">
          <div className="gecko-row gecko-role-title-row">
            <h1 className="gecko-page-title">{shown.displayName}</h1>
            <span className="gecko-pill gecko-pill-neutral gecko-text-mono">{shown.roleCode}</span>
            {shown.isTenantAdmin && <span className="gecko-pill gecko-pill-warning">Tenant admin</span>}
            {locked && <span className="gecko-pill gecko-pill-neutral">Built in</span>}
            <CustomisedBadge customised={shown.rightsCustomised} at={shown.rightsCustomisedAt} />
            {!shown.isActive && <span className="gecko-pill gecko-pill-danger">Inactive</span>}
          </div>
          <p className="gecko-page-subtitle">
            {shown.description || 'No description.'}
          </p>
        </div>
      </div>

      <ErrorBanner error={failure} />

      {locked && !rightsLocked && (
        <div className="gecko-banner gecko-banner-info">
          <Icon name="info" size={15} className="gecko-banner-icon" />
          <div>
            <strong>This is one of Gecko&rsquo;s own roles.</strong> You can change its rights; &lsquo;Reset to
            default&rsquo; restores Gecko&rsquo;s standard set.
          </div>
        </div>
      )}
      {/* An API older than feat/editable-builtin-roles: a built-in role's rights are fixed there. */}
      {locked && rightsLocked && shown.rightsEditable === undefined && (
        <div className="gecko-banner gecko-banner-info">
          <Icon name="info" size={15} className="gecko-banner-icon" />
          <div>
            <strong>This is one of Gecko&rsquo;s own roles.</strong> Its rights are shown here but cannot be
            changed yet. You may rename it, or make your own role on
            the <Link href="/config/roles" className="gecko-link">Roles</Link> page.
          </div>
        </div>
      )}

      {/* ── What it is called ── */}
      <section className="gecko-card gecko-stack gecko-stack-sm gecko-role-card">
        <div className="gecko-eyebrow">Details</div>
        <div className="gecko-grid-2">
          <Field label="Name" required error={failure?.forField('displayName')}>
            <input className="gecko-input gecko-input-sm" value={name} maxLength={100}
              disabled={!canChange || busy === 'details'} onChange={e => setName(e.target.value)} />
          </Field>
          <Field label="Active"
            helper={locked ? 'A built-in role is always available.' : 'An inactive role cannot be given to anybody new.'}>
            <label className={`gecko-check-row${active ? ' gecko-check-row-on' : ''}`}>
              <input type="checkbox" checked={active} disabled={locked || !canChange || busy === 'details'}
                onChange={e => setActive(e.target.checked)} />
              <span className="gecko-check-label">{active ? 'Available to assign' : 'Not assignable'}</span>
            </label>
          </Field>
        </div>
        <Field label="Description">
          <input className="gecko-input gecko-input-sm" value={description} maxLength={400}
            disabled={!canChange || busy === 'details'} onChange={e => setDescription(e.target.value)} />
        </Field>
        {canChange && <div className="gecko-row gecko-row-right">
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm"
            disabled={!detailsDirty || !name.trim() || busy === 'details'}
            onClick={() => void run('details', () => saveRole(roleId, {
              displayName: name.trim(),
              isActive: active,
              description: description.trim() || null,
            }), 'Role saved')}>
            {busy === 'details' ? 'Saving…' : 'Save details'}
          </button>
        </div>}
      </section>

      {/* ── What it may do ── */}
      <section className="gecko-card gecko-stack gecko-stack-sm gecko-role-card">
        <div className="gecko-row gecko-row-between">
          <div className="gecko-eyebrow gecko-flex-1">Rights</div>
          <div className="gecko-cell-meta">{picked.length} of {permissions.length} given</div>
        </div>

        {!rightsLocked && can.edit && !can.save && (
          <div className="gecko-cell-meta gecko-row gecko-role-note">
            <Icon name="lock" size={12} /> {READ_ONLY_NOTE}
          </div>
        )}

        {rightsLocked && shown.rightsEditable === false && (
          <div className="gecko-cell-meta gecko-row gecko-role-note">
            <Icon name="lock" size={12} /> Owner always has all rights needed to manage users and roles.
          </div>
        )}

        {missingCount > 0 && (
          <div className="gecko-banner gecko-banner-warning gecko-role-missing">
            <Icon name="alertTriangle" size={15} className="gecko-banner-icon" />
            <div className="gecko-flex-1">
              <div className="gecko-row gecko-row-between">
                <strong>{missingCount} standard right{missingCount === 1 ? '' : 's'} not granted</strong>
                <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" aria-expanded={showMissing}
                  onClick={() => setShowMissing(v => !v)}>
                  {showMissing ? 'Hide' : 'Show'} <Icon name={showMissing ? 'chevronUp' : 'chevronDown'} size={12} />
                </button>
              </div>
              {showMissing && (
                <ul className="gecko-role-missing-list">
                  {missing.map(code => (
                    <li key={code} className="gecko-row gecko-row-between">
                      <span>
                        {nameOf(code)}
                        {sectionOf(code) && <span className="gecko-cell-meta"> · {sectionOf(code)}</span>}
                        {' '}<span className="gecko-cell-meta gecko-text-mono">{code}</span>
                      </span>
                      {!rightsLocked && canChange && (
                        <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm"
                          disabled={busy !== null}
                          onClick={() => void run('grant',
                            () => saveRolePermissions(roleId, [...new Set([...shown.permissions, code])]), 'Right granted')}>
                          {busy === 'grant' ? 'Granting…' : 'Grant'}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        <RightsPanel
          permissions={permissions}
          loading={loadingPerms}
          picked={picked}
          saved={shown.permissions}
          readOnly={rightsLocked || !canChange}
          busy={busy !== null}
          hiddenCount={shown.hiddenPermissionCount}
          onChange={setPicked}
          onSaveSection={(codes, section) =>
            saveRights(applySection(shown.permissions, picked, codes), 'rights', `${section} saved`)}
          onSaveAll={() => saveRights(picked, 'rights', 'Rights saved')}
        />

        {resettable && can.reset && (
          <div className="gecko-row">
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              disabled={!resetUseful || busy !== null}
              title={resetUseful ? undefined : 'This role already holds exactly Gecko’s standard rights.'}
              onClick={() => setConfirmReset(true)}>
              <Icon name="refresh" size={13} /> {busy === 'reset' ? 'Resetting…' : 'Reset to default'}
            </button>
          </div>
        )}
      </section>

      {/* A role somebody holds cannot be deleted — the API refuses it, and so
          does the button, which says which of the two it is waiting on. */}
      {!locked && can.delete && (
        <div className="gecko-row gecko-row-right">
          <button className="gecko-btn gecko-btn-danger gecko-btn-sm"
            disabled={busy === 'delete'}
            onClick={() => setConfirmDelete(true)}>
            <Icon name="trash" size={13} /> Delete role
          </button>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void removeDone()}
        variant="danger"
        title="Delete this role?"
        message={`${shown.displayName} will no longer exist.`}
        confirmLabel="Delete role"
        consequences={['A role somebody still holds cannot be deleted — take it off them first.']}
      />

      <ConfirmDialog
        isOpen={confirmReset}
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          setDiscardEdits(true);
          void run('reset', () => resetRoleRights(roleId), 'Reset to default');
        }}
        variant="warning"
        title="Reset to default?"
        message={`Reset ${shown.displayName} to Gecko’s standard rights? Any rights you added will be removed and removed standard rights will be given back.`}
        confirmLabel="Reset to default"
      />

      <ConfirmDialog
        isOpen={pendingSave !== null}
        onClose={() => setPendingSave(null)}
        onConfirm={() => {
          const p = pendingSave;
          setPendingSave(null);
          if (p) void run(p.what, () => saveRolePermissions(roleId, p.payload), p.said);
        }}
        variant={pendingSave && locksMeOut(pendingSave.removed) ? 'danger' : 'warning'}
        title={pendingSave?.removed.length === 1 ? 'Remove 1 right?' : `Remove ${pendingSave?.removed.length ?? 0} rights?`}
        message={`Everyone holding ${shown.displayName} loses ${pendingSave?.removed.length === 1 ? 'this right' : 'these rights'}: ${
          (pendingSave?.removed ?? []).map(nameOf).join(', ')}.`}
        confirmLabel="Remove and save"
        consequences={pendingSave && locksMeOut(pendingSave.removed)
          ? ['You hold this role yourself: without the Roles & Rights View, Edit or Save right you may not be able to open or change this screen again.']
          : undefined}
      />
    </div>
  );
}

function Back() {
  return (
    <Link href="/config/roles" className="gecko-link gecko-row gecko-back-link">
      <Icon name="arrowLeft" size={14} /> All roles
    </Link>
  );
}
