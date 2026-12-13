"use client";

import React, { useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { Modal } from '@/components/ui/Modal';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { amount } from '@/lib/api/charges';
import { ApiError } from '@/lib/api/problem';
import {
  VOID_REASON_MAX, VOID_REASON_MIN, issuedInEarlierMonth, voidInvoice,
  type InvoiceSummary, type VoidInvoiceResult,
} from '@/lib/api/invoices';

/**
 * Delete a credit invoice raised by mistake: POST /api/revenue/invoices/{id}/void
 * (revenue.invoice.void). The button says Delete and the API says void, as on a
 * cash receipt. The invoice keeps its number; its charges are owed again.
 */
export function VoidInvoiceModal({ invoice, onClose, onVoided }: {
  invoice: InvoiceSummary;
  onClose: () => void;
  onVoided: (result: VoidInvoiceResult) => void;
}) {
  const [reason, setReason] = useState('');
  const [tooShort, setTooShort] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFailure(null);
    if (reason.trim().length < VOID_REASON_MIN) { setTooShort(true); return; }
    setSaving(true);
    try {
      onVoided(await voidInvoice(invoice.invoiceId, reason.trim()));
    } catch (err) {
      setFailure(err instanceof ApiError ? err : new ApiError(0, 'The invoice could not be deleted.'));
    } finally {
      setSaving(false);
    }
  }

  const serverError = failure?.forField('reason');
  const reasonError = tooShort ? `Say what was wrong, in at least ${VOID_REASON_MIN} characters.` : serverError;
  // Closing mid-save would lose the answer: the invoice could be deleted with nobody told.
  const close = () => { if (!saving) onClose(); };

  return (
    <Modal isOpen onClose={close} title={`Delete ${invoice.invoiceNo}`}
           subtitle={[amount(invoice.total, invoice.currencyCode), invoice.payerName ?? invoice.payerCode].filter(Boolean).join(' · ')}>
      <form onSubmit={submit} className="gecko-stack">
        <div className="gecko-alert gecko-alert-warning">
          <Icon name="alertCircle" size={18} />
          <div>
            The invoice keeps its number and is marked Deleted. Its {invoice.lines} charge{invoice.lines === 1 ? '' : 's'} can
            be invoiced again on a new invoice. This cannot be undone.
          </div>
        </div>
        {issuedInEarlierMonth(invoice.issuedAt) && (
          <div className="gecko-alert gecko-alert-warning">
            <Icon name="alertTriangle" size={18} />
            <div>This invoice is from a previous month. Check with Accounts that its VAT has not been filed.</div>
          </div>
        )}
        <div className="gecko-form-group">
          <label className="gecko-form-label gecko-form-label-required" htmlFor="voidInvoiceReason">Reason</label>
          <textarea id="voidInvoiceReason" className="gecko-input gecko-textarea" rows={3} autoFocus
                    maxLength={VOID_REASON_MAX} value={reason} placeholder="e.g. sent to the wrong customer"
                    aria-invalid={!!reasonError} aria-describedby={reasonError ? 'voidInvoiceReasonError' : undefined}
                    onChange={e => { setReason(e.target.value); setTooShort(false); }} />
          {reasonError && <div id="voidInvoiceReasonError" className="gecko-field-error">{reasonError}</div>}
        </div>
        {!serverError && <ErrorBanner error={failure} fallback="The invoice could not be deleted." />}
        <div className="gecko-row gecko-row-right gecko-gap-2">
          <button type="button" className="gecko-btn gecko-btn-outline" onClick={close} disabled={saving}>Keep it</button>
          <button type="submit" className="gecko-btn gecko-btn-danger" disabled={saving}>
            <Icon name="trash" size={14} /> {saving ? 'Deleting…' : 'Delete invoice'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
