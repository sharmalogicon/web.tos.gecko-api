"use client";
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { Modal } from '@/components/ui/Modal';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ApiError } from '@/lib/api/problem';
import { receiptByNo } from '@/lib/api/cash-bills';
import { formatBaht } from '@/lib/api/window';
import {
  CANCEL_TRUCK_IN_REASON_MAX, CANCEL_TRUCK_IN_REASON_MIN, cancelTruckIn, type CancelTruckInResult,
} from '@/lib/api/gate-trips';
import { pickupsOf, receiptsOf, type TruckInVisit } from './truck-in';

/**
 * DELETE A TRUCK-IN — POST /api/tos/gate/visits/{id}/cancel-truck-in.
 *
 * The truck came in to pick up and will not. The server voids the cash
 * receipt(s), cancels the pick-ups, cancels the walk-in booking the gate raised,
 * and closes the visit, in that order. It refuses with a 409 when a receipt also
 * pays for boxes not on this truck; that receipt is split on its own page first,
 * so the refusal links there.
 */
export function CancelTruckInModal({ visit, mayReadReceipts, onClose, onCancelled }: {
  visit: TruckInVisit;
  mayReadReceipts: boolean;
  onClose: () => void;
  onCancelled: (result: CancelTruckInResult) => void;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [totals, setTotals] = useState<Record<string, number>>({});

  const boxes = pickupsOf(visit).filter(p => p.status === 'PLANNED');
  const receipts = receiptsOf(visit);

  // The amount going back, for the warning. Only asked of a cashier: anyone else gets a 403.
  useEffect(() => {
    if (!mayReadReceipts || receipts.length === 0) return;
    let live = true;
    void Promise.all(receipts.map(r => receiptByNo(r.receiptNo).then(x => [r.receiptNo, x.total] as const, () => null)))
      .then(found => {
        if (live) setTotals(Object.fromEntries(found.filter((x): x is readonly [string, number] => x !== null)));
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened visit
  }, [visit.truckVisitId, mayReadReceipts]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFailure(null);
    try {
      onCancelled(await cancelTruckIn(visit.truckVisitId, reason.trim()));
    } catch (err) {
      setFailure(err instanceof ApiError ? err : new ApiError(0, 'The truck-in could not be cancelled.'));
    } finally {
      setSaving(false);
    }
  }

  const reasonError = failure?.forField('reason');
  const trimmed = reason.trim().length;
  // A 409 naming a receipt that pays for other boxes: send the clerk to split it.
  const splitFirst = failure?.status === 409 && /also pays for/i.test(failure.title)
    ? receipts.find(r => failure.title.includes(r.receiptNo)) ?? null
    : null;

  return (
    <Modal isOpen onClose={onClose} title="Delete truck-in"
           subtitle={`${visit.truckPlate} · ${visit.visitNo}`}>
      <form onSubmit={submit} className="gecko-stack">
        <p className="gecko-truckin-confirm">
          Cancel the truck-in of <strong>{visit.truckPlate}</strong> (<span className="gecko-text-mono">{visit.visitNo}</span>)?
        </p>
        {boxes.length > 0 && (
          <div>
            <div className="gecko-form-label">Boxes it came for</div>
            <ul className="gecko-truckin-boxes">
              {boxes.map(p => (
                <li key={p.visitPickupId}>
                  <span className="gecko-text-mono">{p.containerNo ?? 'the yard chooses'}</span>
                  <span className="gecko-cell-meta"> · {p.equipmentTypeCode ?? '—'} · {p.orderNo}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {receipts.length > 0 && (
          <div className="gecko-alert gecko-alert-warning">
            <Icon name="alertCircle" size={18} />
            <div>
              {receipts.map(r => (
                <div key={r.receiptId}>
                  Receipt <span className="gecko-text-mono">{r.receiptNo}</span>
                  {totals[r.receiptNo] !== undefined && <> ({formatBaht(totals[r.receiptNo])})</>} will be <strong>voided</strong>.
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="gecko-alert gecko-alert-info">
          <Icon name="info" size={18} />
          <div>The boxes are freed for other trucks, a walk-in order the gate raised for this truck is cancelled, and the visit is closed.</div>
        </div>
        <div className="gecko-form-group">
          <label className="gecko-form-label" htmlFor="cancelTruckInReason">
            Reason <span className="gecko-required-mark">*</span>
          </label>
          <input id="cancelTruckInReason" className="gecko-input" autoFocus
                 maxLength={CANCEL_TRUCK_IN_REASON_MAX} value={reason}
                 placeholder="e.g. customer changed the pick-up date" onChange={e => setReason(e.target.value)} />
          {reasonError
            ? <div className="gecko-field-error">{reasonError}</div>
            : trimmed > 0 && trimmed < CANCEL_TRUCK_IN_REASON_MIN
              ? <div className="gecko-field-hint">At least {CANCEL_TRUCK_IN_REASON_MIN} characters.</div>
              : null}
        </div>
        {!reasonError && <ErrorBanner error={failure} fallback="The truck-in could not be cancelled." />}
        {splitFirst && (
          <Link href={`/billing/receipts/${splitFirst.receiptId}`} className="gecko-link">
            Open receipt {splitFirst.receiptNo} to split it (Split / change payer)
          </Link>
        )}
        <div className="gecko-row gecko-row-right gecko-gap-2">
          <button type="button" className="gecko-btn gecko-btn-outline" onClick={onClose}>Keep it</button>
          <button type="submit" className="gecko-btn gecko-btn-danger"
                  disabled={saving || trimmed < CANCEL_TRUCK_IN_REASON_MIN}>
            <Icon name="trash" size={14} /> {saving ? 'Cancelling…' : 'Delete truck-in'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
