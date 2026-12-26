"use client";
import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { ApiError } from '@/lib/api/problem';
import { createParty, duplicateCodesOf } from '@/lib/api/parties';
import { DuplicateLinks, EMPTY_PARTY, PartyForm, localErrors, requestFromForm, type PartyFormValue } from '../_components/PartyForm';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { AccessPending } from '@/components/ui/AccessPending';
import { RIGHTS } from '@/lib/auth/rights';
import { useSession } from '@/lib/auth/session';

export default function NewCustomerPage() {
  const router = useRouter();
  const { toast } = useToast();
  const { can, permissionsReady } = useSession();
  // New = .create AND .save. Without mdm.customer.credit the billing terms are never sent.
  const canCreate = can(RIGHTS.customer.create) && can(RIGHTS.customer.save);
  const canCredit = can(RIGHTS.customer.credit);
  const [form, setForm] = useState<PartyFormValue>({ ...EMPTY_PARTY });
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const save = async () => {
    setSubmitted(true);
    if (Object.keys(localErrors(form)).length > 0) return;
    setSaving(true);
    setError(null);
    try {
      const party = await createParty(requestFromForm(form, undefined, { terms: canCredit }));
      toast({ variant: 'success', title: 'Customer registered', message: `${party.partyCode} · ${party.nameEn}` });
      router.push(`/masters/customers/${encodeURIComponent(party.partyCode)}`);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
      setSaving(false);
    }
  };

  /** "Duplicate customer name." / "Duplicate address." — the customer(s) it already is. */
  const duplicateOf = duplicateCodesOf(error);

  if (!canCreate && !permissionsReady) return <AccessPending />;

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 960, margin: '0 auto' }}>
      <nav className="gecko-breadcrumb" aria-label="Breadcrumb">
        <Link href="/masters/customers" className="gecko-breadcrumb-item">Master Data › Customers</Link>
        <span className="gecko-breadcrumb-sep" />
        <span className="gecko-breadcrumb-current">New customer</span>
      </nav>

      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <h1 className="gecko-page-title">New customer</h1>
          <div className="gecko-page-subtitle">The customer code is assigned automatically when you save.</div>
        </div>
      </div>

      <ErrorBanner
        error={error}
        action={duplicateOf?.length ? <DuplicateLinks codes={duplicateOf} /> : undefined}
      />

      {!canCreate ? (
        <div role="alert" className="gecko-alert gecko-alert-warning">
          Registering a customer needs the rights to create and save customers (mdm.customer.create and .save).
        </div>
      ) : (
        <>
          <div className="gecko-card" style={{ padding: 24 }}>
            <PartyForm value={form} onChange={setForm} showErrors={submitted} apiError={error} mode="create" canCredit={canCredit} />
          </div>

          <div className="gecko-row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <Link href="/masters/customers" className="gecko-btn gecko-btn-outline">Cancel</Link>
            <button className="gecko-btn gecko-btn-primary" onClick={save} disabled={saving}>
              <Icon name="save" size={16} /> {saving ? 'Saving…' : 'Register customer'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
