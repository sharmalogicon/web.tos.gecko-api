"use client";
import React, { useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { Modal } from '@/components/ui/Modal';
import { Field } from '@/components/ui/FormGrid';
import { useToast } from '@/components/ui/Toast';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ApiError } from '@/lib/api/problem';
import { useBranches } from '@/lib/api/org';
import { useFacility } from '@/lib/api/facility';
import {
  PASSWORD_MAX, PASSWORD_MIN, createUser, type RoleSummary,
} from '@/lib/api/admin-users';

/** What the depot hands a new clerk; they change it themselves later. */
const DEFAULT_PASSWORD = 'P@ssw0rd';

/** The owner role works across the tenant, so it has no depot. */
const isTenantWide = (r: RoleSummary | undefined) => !!r && (r.roleCode === 'TENANT_OWNER' || r.isTenantAdmin);

/**
 * NEW USER, WITH A PASSWORD — NO INVITATION (owner 2026-12-18).
 *
 * Booth staff often have no work e-mail, and the invitation round trip was
 * "invite on some address, then Reset password, then hand it over". Here the
 * administrator sets it all at once: the account is ACTIVE on Save and the
 * person signs in straight away, then changes the password on the existing
 * change-password screen. Nothing is e-mailed and nothing waits under
 * Invitations. "Invite user" stays for people who should set their own.
 *
 * Cancel and Esc work while it saves. If the request is stopped the account may
 * still have been made; trying again cannot make two — the API answers
 * USER_EXISTS — so the clerk is told to look at the list first.
 */
export function NewUserDialog({ roles, onClose, onCreated }: {
  roles: RoleSummary[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const { branches } = useBranches();
  const facility = useFacility();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState(DEFAULT_PASSWORD);
  const [show, setShow] = useState(false);
  const [roleCode, setRoleCode] = useState('');
  const [branchId, setBranchId] = useState(facility.branch?.branchId ?? '');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const abort = useRef<AbortController | null>(null);

  const role = roles.find(r => r.roleCode === roleCode);
  const tenantWide = isTenantWide(role);
  const pwLength = password.length;
  const pwIssue = pwLength < PASSWORD_MIN || pwLength > PASSWORD_MAX
    ? `${PASSWORD_MIN}–${PASSWORD_MAX} characters (now ${pwLength}).` : null;

  const ready = fullName.trim().length > 0 && email.trim().includes('@') && !pwIssue
    && !!roleCode && (tenantWide || !!branchId);

  const exists = failure?.code === 'USER_EXISTS' || failure?.extension<string>('code') === 'USER_EXISTS';

  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setFailure(null);
    const ac = new AbortController();
    abort.current = ac;
    const login = userName.trim().toUpperCase() || null;
    try {
      await createUser({
        fullName: fullName.trim(),
        userName: login,
        email: email.trim(),
        password,
        roleCode,
        branchId: tenantWide ? null : branchId,
      }, ac.signal);
      toast({
        variant: 'success',
        title: `User ${login ?? email.trim()} created`,
        message: 'They can log in now with the password you set.',
      });
      onCreated();
      onClose();
    } catch (e) {
      if (ac.signal.aborted) {
        setFailure(new ApiError(0, 'Stopped. The user may still have been created: check the list before saving again '
          + '(saving twice cannot make two; it answers "already exists").', {}, 'SAVE_CANCELLED', 'Stopped waiting'));
      } else if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
        // An API without the endpoint: 404, or 405 because GET /api/users exists.
        setFailure(new ApiError(e.status, 'This server cannot create a user directly yet. Use “Invite user” for now.',
          {}, undefined, 'New user is not available yet'));
      } else {
        setFailure(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
      }
    } finally {
      abort.current = null;
      setBusy(false);
    }
  };

  /** Close, or — while saving — stop waiting and stay, so the clerk sees what happened. */
  const close = () => {
    if (busy) { abort.current?.abort(); return; }
    onClose();
  };

  return (
    <Modal isOpen onClose={close} size="sm" closeOnBackdrop={false} title="New user"
      subtitle="Active at once with the password you set. No e-mail is sent."
      footer={
        <>
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={close}>
            {busy ? 'Stop' : 'Cancel'}
          </button>
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={!ready || busy} onClick={() => void save()}>
            {busy
              ? <><span className="gecko-spinner gecko-spinner-sm gecko-spinner-white" /> Creating…</>
              : <><Icon name="check" size={13} /> Create user</>}
          </button>
        </>
      }>
      <div className="gecko-stack gecko-stack-md">
        {!exists && <ErrorBanner error={failure} />}

        <Field label="Full name" required error={failure?.forField('fullName')}>
          <input className="gecko-input" value={fullName} autoFocus maxLength={200} disabled={busy}
            onChange={e => setFullName(e.target.value)} />
        </Field>

        <Field label="E-mail" required
          error={exists ? (failure?.detail || failure?.title || 'A user with this e-mail or user name already exists.')
            : failure?.forField('email')}>
          <input className="gecko-input" type="email" value={email} autoComplete="off" disabled={busy}
            onChange={e => setEmail(e.target.value)} />
        </Field>

        <Field label="User name" helper="Optional. They can sign in with this or the e-mail."
          error={failure?.forField('userName')}>
          <input className="gecko-input gecko-text-mono" value={userName} maxLength={50} autoComplete="off" disabled={busy}
            onChange={e => setUserName(e.target.value.toUpperCase())} />
        </Field>

        <Field label="Password" required helper={pwIssue ? undefined : `${PASSWORD_MIN}–${PASSWORD_MAX} characters. Give it to them; they change it later.`}
          error={pwIssue ?? failure?.forField('password')}>
          <div className="gecko-pw-wrap">
            <input className="gecko-input gecko-text-mono" type={show ? 'text' : 'password'} value={password}
              autoComplete="new-password" disabled={busy} onChange={e => setPassword(e.target.value)} />
            <button type="button" className="gecko-pw-eye" tabIndex={-1}
              title={show ? 'Hide' : 'Show'} aria-label={show ? 'Hide password' : 'Show password'}
              onClick={() => setShow(v => !v)}>
              <Icon name={show ? 'eyeOff' : 'eye'} size={12} />
            </button>
          </div>
        </Field>

        <Field label="Role" required error={failure?.forField('roleCode')}>
          <select className="gecko-select" value={roleCode} disabled={busy}
            onChange={e => setRoleCode(e.target.value)}>
            <option value="">— choose a role —</option>
            {roles.filter(r => r.isActive).map(r => (
              <option key={r.roleId} value={r.roleCode}>{r.displayName}</option>
            ))}
          </select>
        </Field>

        {!tenantWide && (
          <Field label="Depot" required error={failure?.forField('branchId')}>
            <select className="gecko-select" value={branchId} disabled={busy}
              onChange={e => setBranchId(e.target.value)}>
              <option value="">— choose a depot —</option>
              {branches.map(b => <option key={b.branchId} value={b.branchId}>{b.displayName}</option>)}
            </select>
          </Field>
        )}
        {tenantWide && (
          <div className="gecko-cell-meta">The owner role covers every depot, so no depot is asked for.</div>
        )}
      </div>
    </Modal>
  );
}
