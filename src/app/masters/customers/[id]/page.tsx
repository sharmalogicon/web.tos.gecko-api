"use client";
import React, { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { EmptyState } from '@/components/ui/EmptyState';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { useApi } from '@/lib/api/use-api';
import { useSession } from '@/lib/auth/session';
import { READ_ONLY_NOTE, RIGHTS } from '@/lib/auth/rights';
import { ApiError } from '@/lib/api/problem';
import { CREDIT_RULE_HINT, customerTermsOf, deleteParty, duplicateCodesOf, partyPath, updateParty, type PartyDetail } from '@/lib/api/parties';
import { amount } from '@/lib/api/charges';
import { DuplicateLinks, PartyForm, formFromParty, localErrors, requestFromForm, type PartyFormValue } from '../_components/PartyForm';
import { RoleBadge } from '../_components/RoleBadge';
import { ContactsSection } from '../_components/ContactsSection';
import { formatDateTime } from '@/lib/format';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { AuditLogSection } from '@/components/audit/AuditLogSection';

function Info({ label, value, mono, lang }: { label: string; value: React.ReactNode; mono?: boolean; lang?: string }) {
  return (
    <div>
      <div className="gecko-cell-meta" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
      <div className={mono ? 'gecko-text-mono' : undefined} lang={lang} style={{ fontSize: 14, marginTop: 2, whiteSpace: 'pre-line' }}>
        {value === null || value === undefined || value === '' ? <span style={{ color: 'var(--gecko-text-disabled)' }}>—</span> : value}
      </div>
    </div>
  );
}

const fmt = formatDateTime;   // dd-MM-yyyy HH:mm

export default function CustomerDetailPage() {
  // useParams hands back the decoded segment; a code with '/' is re-encoded by partyPath.
  const params = useParams<{ id: string }>();
  const code = (() => {
    try { return decodeURIComponent(params.id); } catch { return params.id; }
  })();
  const { data: party, error, loading, reload } = useApi<PartyDetail>(partyPath(code));
  const { can } = useSession();
  const { toast } = useToast();
  const router = useRouter();

  // One right per button: Edit opens on .edit, its Save needs .save; Delete is
  // .delete; contacts are mdm.customer.contact; billing terms mdm.customer.credit.
  const canEdit = can(RIGHTS.customer.edit);
  const canSave = can(RIGHTS.customer.save);
  const canDelete = can(RIGHTS.customer.delete);
  const canCredit = can(RIGHTS.customer.credit);
  const canContact = can(RIGHTS.customer.contact);

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<PartyFormValue | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /**
   * THE SERVER'S REFUSAL, shown in its own words.
   *
   * A 409 means the delete did not happen and the customer still has business
   * open. Only the API knows what — "1 open booking (BK...); 2 active
   * quotations" — so this holds the ApiError and the dialog renders its title
   * and detail verbatim. Anything this screen invented here would be a guess
   * about somebody's money.
   */
  const [refusal, setRefusal] = useState<ApiError | null>(null);
  /** A delete that failed for any other reason: 412, 403, a network drop. */
  const [deleteError, setDeleteError] = useState<ApiError | null>(null);

  /** `isActive` overrides the stored value — how "Set inactive instead" opens Edit. */
  const startEdit = (isActive?: boolean) => {
    if (!party) return;
    const base = formFromParty(party);
    setForm(isActive === undefined ? base : { ...base, isActive });
    setSubmitted(false);
    setSaveError(null);
    setEditing(true);
  };

  const save = async () => {
    if (!party || !form) return;
    setSubmitted(true);
    if (Object.keys(localErrors(form, formFromParty(party))).length > 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await updateParty(party.partyCode, requestFromForm(form, party.rowVersion, { terms: canCredit }));
      toast({ variant: 'success', title: 'Customer saved', message: `${saved.partyCode} · ${saved.nameEn}` });
      setEditing(false);
      reload();
    } catch (e) {
      setSaveError(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!party) return;
    setConfirmDelete(false);
    setDeleting(true);
    setRefusal(null);
    setDeleteError(null);
    try {
      await deleteParty(party.partyCode, party.rowVersion);
      toast({ variant: 'success', title: 'Customer deleted', message: `${party.partyCode} · ${party.nameEn}` });
      router.push('/masters/customers');
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      // 409 is the refusal: nothing was deleted and the customer stays on
      // screen, so the clerk can act on what it names without navigating back.
      if (err.status === 409) setRefusal(err);
      else setDeleteError(err);
    } finally {
      setDeleting(false);
    }
  };

  /**
   * 409 on edit is either a stale rowVersion or a duplicate name / address
   * (DUPLICATE_NAME / DUPLICATE_ADDRESS, KORAKIT 2026-12-16). Only the first is
   * "someone else saved it": the second names the customer it duplicates.
   */
  const duplicateOf = duplicateCodesOf(saveError);
  const isStale = saveError?.status === 409 && duplicateOf === null;
  /** A delete loses the race the same way an edit does: reload and try again. */
  const deleteStale = deleteError?.status === 412;

  if (error) {
    return (
      <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 960, margin: '0 auto' }}>
        <Link href="/masters/customers" className="gecko-btn gecko-btn-outline gecko-btn-sm" style={{ alignSelf: 'flex-start' }}>
          <Icon name="arrowLeft" size={16} /> Customers
        </Link>
        {error.status === 404
          ? <EmptyState icon="search" title={`No customer ${code}`} description="It may have been removed, or the code is mistyped." />
          : <ErrorBanner error={error} />}
      </div>
    );
  }

  if (!party) {
    return <div className="gecko-cell-meta" style={{ padding: 24 }}>{loading ? 'Loading customer…' : ''}</div>;
  }

  const terms = customerTermsOf(party);
  const isCustomer = party.roles.includes('CUSTOMER');

  const address = [party.address, party.address2, [party.city, party.state, party.postcode].filter(Boolean).join(' ')]
    .filter(Boolean).join('\n');

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto' }}>

      <nav className="gecko-breadcrumb" aria-label="Breadcrumb">
        <Link href="/masters/customers" className="gecko-breadcrumb-item">Master Data › Customers</Link>
        <span className="gecko-breadcrumb-sep" />
        <span className="gecko-breadcrumb-current">{party.partyCode}</span>
      </nav>

      <div className="gecko-row gecko-row-between gecko-row-start" style={{ paddingBottom: 20, borderBottom: '1px solid var(--gecko-border)' }}>
        <div>
          <div className="gecko-row gecko-row-wrap" style={{ gap: 10 }}>
            <h1 className="gecko-page-title-lg">{party.nameEn}</h1>
            <span className={`gecko-status-dot gecko-status-dot-${party.isActive ? 'active' : 'warning'}`}>
              {party.isActive ? 'Active' : 'Inactive'}
            </span>
          </div>
          {party.nameLocal && <div lang="th" style={{ fontSize: 16, marginTop: 4 }}>{party.nameLocal}</div>}
          <div className="gecko-row gecko-row-wrap gecko-mt-2" style={{ gap: 6 }}>
            <span className="gecko-text-mono gecko-cell-meta">{party.partyCode}</span>
            {party.roles.map(r => <RoleBadge key={r} role={r} />)}
          </div>
        </div>
        {!editing && (canEdit || canDelete) && (
          <div className="gecko-row gecko-gap-2">
            {canEdit && (
              <button className="gecko-btn gecko-btn-outline" onClick={() => startEdit()} disabled={deleting}>
                <Icon name="edit" size={16} /> Edit
              </button>
            )}
            {canDelete && (
              <button className="gecko-btn gecko-btn-outline gecko-btn-danger-text" onClick={() => setConfirmDelete(true)} disabled={deleting}>
                <Icon name="trash" size={16} /> {deleting ? 'Deleting…' : 'Delete'}
              </button>
            )}
          </div>
        )}
      </div>

      {deleteError && (
        <ErrorBanner
          error={deleteError}
          heading={deleteStale ? 'This customer changed while you were looking at it' : undefined}
          detail={deleteStale
            ? 'Someone else saved it since this page loaded, so the delete was refused. Reload to see their changes, then decide again.'
            : undefined}
          action={deleteStale ? (
            <button type="button" className="gecko-error-banner-link" onClick={() => { setDeleteError(null); reload(); }}>
              <Icon name="refresh" size={14} /> Reload
            </button>
          ) : undefined}
        />
      )}

      {(party.duplicates?.length ?? 0) > 0 && (
        <div role="note" className="gecko-alert gecko-alert-info gecko-row gecko-row-wrap">
          <Icon name="alertCircle" size={16} />
          <span>{party.duplicates!.length} other code{party.duplicates!.length === 1 ? '' : 's'} share this tax ID and branch — check you are billing the right one:</span>
          {party.duplicates!.map(d => (
            <Link key={d.partyCode} href={`/masters/customers/${encodeURIComponent(d.partyCode)}`} className="gecko-link gecko-text-mono">
              {d.partyCode}{d.isActive ? '' : ' (inactive)'}
            </Link>
          ))}
        </div>
      )}

      {editing && form ? (
        <>
          {saveError && (
            <ErrorBanner
              error={saveError}
              detail={isStale
                ? 'Someone else saved this customer while you were editing. Reload to see their changes, then make yours again.'
                : undefined}
              action={isStale ? (
                <button type="button" className="gecko-error-banner-link" onClick={() => { setEditing(false); reload(); }}>
                  <Icon name="refresh" size={14} /> Reload
                </button>
              ) : duplicateOf?.length ? <DuplicateLinks codes={duplicateOf} /> : undefined}
            />
          )}
          <div className="gecko-card" style={{ padding: 24 }}>
            <fieldset className="gecko-readonly-fieldset" disabled={!canSave}>
              <PartyForm value={form} original={formFromParty(party)} onChange={setForm} showErrors={submitted} apiError={saveError} mode="edit" canCredit={canCredit} />
            </fieldset>
          </div>
          <div className="gecko-row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            {!canSave && <span className="gecko-cell-meta">{READ_ONLY_NOTE}</span>}
            <button className="gecko-btn gecko-btn-outline" onClick={() => setEditing(false)} disabled={saving}>{canSave ? 'Cancel' : 'Close'}</button>
            {canSave && (
              <button className="gecko-btn gecko-btn-primary" onClick={save} disabled={saving}>
                <Icon name="save" size={16} /> {saving ? 'Saving…' : 'Save changes'}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="gecko-card" style={{ padding: 24 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 20 }}>
              <Info label="Tax ID" value={party.taxId} mono />
              <Info label="Tax branch" value={party.branchNo === '00000' ? '00000 (head office)' : party.branchNo} mono />
              <Info label="Short name" value={party.shortName} />
              <Info label="Country" value={party.countryCode} />
              <Info label="Currency" value={party.defaultCurrency} />
              <Info label="Phone" value={party.phone} />
              <Info label="E-mail" value={party.email} />
              <Info label="Website" value={party.website} />
              <div style={{ gridColumn: 'span 2' }}><Info label="Address" value={address} /></div>
              <div style={{ gridColumn: 'span 2' }}><Info label="Remarks" value={party.remarks} /></div>
              <Info label="Created" value={fmt(party.createdAt)} />
              <Info label="Last updated" value={fmt(party.updatedAt)} />
            </div>
          </div>

          {isCustomer && (
            <div className="gecko-card gecko-party-terms-card">
              <div className="gecko-party-terms-title">Billing terms</div>
              <div className="gecko-party-terms-view">
                <Info label="Payment term" value={terms?.defaultPaymentTerm ? (
                  <span className={`gecko-badge ${terms.defaultPaymentTerm === 'CREDIT' ? 'gecko-badge-primary' : 'gecko-badge-success'}`}>
                    {terms.defaultPaymentTerm === 'CREDIT' ? 'Credit customer'
                      : terms.defaultPaymentTerm === 'CASH' ? 'Cash customer' : terms.defaultPaymentTerm}
                  </span>
                ) : null} />
                <Info label="Credit days" value={terms?.creditTermDays == null ? null : `${terms.creditTermDays} days`} />
                <Info label="Credit limit" mono value={terms?.creditLimit == null ? null
                  : amount(terms.creditLimit, terms.creditLimitCurrency ?? party.defaultCurrency ?? 'THB')} />
                <Info label="Tier" value={terms?.tierCode} mono />
                <Info label="VAT registered" value={terms?.isVatRegistered == null ? null : terms.isVatRegistered ? 'Yes' : 'No'} />
                <Info label="Withholding tax" value={terms?.withholdingTaxCode} mono />
              </div>
              <div className="gecko-cell-meta gecko-party-terms-hint">{CREDIT_RULE_HINT}</div>
            </div>
          )}

          <ContactsSection partyCode={party.partyCode} contacts={party.contacts} canEdit={canContact} onChanged={reload} />

          <div className="gecko-table-card">
            <div style={{ padding: '14px 16px', fontWeight: 700 }}>Other codes (aliases)</div>
            <table className="gecko-table">
              <thead><tr><th>Type</th><th>Code</th><th>Label</th></tr></thead>
              <tbody>
                {party.aliases.length === 0 && (
                  <tr><td colSpan={3} className="gecko-cell-meta">No other codes.</td></tr>
                )}
                {party.aliases.map(a => (
                  <tr key={`${a.type}:${a.code}`}>
                    <td>{a.type}</td>
                    <td className="gecko-text-mono">{a.code}</td>
                    <td>{a.label ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Details, roles, customer terms and contacts — who changed what.
              The page re-reads the customer after a save or a contact change,
              and a new copy of it is the cue to re-read the trail. */}
          <AuditLogSection path={`${partyPath(party.partyCode)}/audit`} refreshKey={party} lineDiff />
        </>
      )}

      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={remove}
        variant="danger"
        title={`Delete customer ${party.partyCode}?`}
        message={`${party.partyCode} – ${party.nameEn}. It will be hidden from lists and pickers. Its bookings, invoices and receipts are kept.`}
        confirmLabel="Delete customer"
      />

      {/* THE REFUSAL. The heading and the body are the server's own words:
          it is the only party that knows what is still open, and it names it
          by number. The customer is untouched, so OK simply closes. */}
      <Modal
        isOpen={!!refusal}
        onClose={() => setRefusal(null)}
        title={refusal?.title ?? 'The customer cannot be deleted.'}
        size="md"
        footer={
          <>
            <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm"
              onClick={() => { setRefusal(null); startEdit(false); }}>
              <Icon name="eyeOff" size={14} /> Set inactive instead
            </button>
            <button type="button" className="gecko-btn gecko-btn-primary gecko-btn-sm" onClick={() => setRefusal(null)}>OK</button>
          </>
        }
      >
        <div>{refusal?.detail ?? 'It still has business open. Close or end that first, or set the customer inactive.'}</div>
      </Modal>
    </div>
  );
}
