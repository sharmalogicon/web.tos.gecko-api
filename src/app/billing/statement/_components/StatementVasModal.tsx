"use client";
import React, { useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { Modal } from '@/components/ui/Modal';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ApiError } from '@/lib/api/problem';
import { amount } from '@/lib/api/charges';
import { formatContainerNo } from '@/lib/api/tos';
import {
  addStatementVas, canAddOutcome, removeStatementVas, statementVasAddedText,
  type StatementVasBox, type StatementVasMenu, type StatementVasOption,
} from '@/lib/api/statement-vas';

/**
 * ADD VAS — the order type's statement VAS, picked box by box (owner 2026-12-15).
 *
 * One card per VAS the order type offers on the statement, one row per box,
 * priced by the server on the term the line will be billed on. Every box that
 * can take it starts ticked — the owner's default is "every box", and a clerk
 * unticks the ones to skip. A box that already carries it says so and can have
 * it taken off; one that cannot take it is greyed with the server's reason.
 *
 * Adding never duplicates: the server skips a box already on the statement and
 * says so per box, and the toast is read off that answer.
 */

/** Said only when the server gives no reason of its own. */
const OUTCOME_NOTE: Record<string, string> = {
  ALREADY_CHARGED: 'collected with the move',
  NO_STEP: 'no step for it',
  NOT_THIS_TERM: 'not on this term',
  UNPRICED: 'no tariff prices it',
  NO_VARIANT: 'no rate for this box',
};

const boxKey = (o: StatementVasOption, b: StatementVasBox) => `${o.chargeCode}|${o.billTo}|${b.bookingContainerId}`;
const optionKey = (o: StatementVasOption) => `${o.chargeCode}|${o.billTo}`;

export function StatementVasModal({ menu, onClose, onChanged }: {
  menu: StatementVasMenu;
  onClose: () => void;
  /** Something was added or removed: re-read the menu and the statement. The message is the toast. */
  onChanged: (message: string, close: boolean) => void;
}) {
  /** Only what the clerk changed; every other box follows the default (ticked when it can be added). */
  const [choice, setChoice] = useState<Map<string, boolean>>(new Map());
  const [qty, setQty] = useState<Record<string, string>>({});
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  /** The ON_STATEMENT line being taken off, and why. */
  const [removing, setRemoving] = useState<{ chargeId: string; label: string } | null>(null);
  const [reason, setReason] = useState('');

  const locked = !menu.canChange || busy;
  const isTicked = (o: StatementVasOption, b: StatementVasBox) =>
    canAddOutcome(b.outcome) && (choice.get(boxKey(o, b)) ?? true);
  const toggle = (o: StatementVasOption, b: StatementVasBox) =>
    setChoice(prev => new Map(prev).set(boxKey(o, b), !isTicked(o, b)));

  /** The quantity keyed for this option, when it is a positive number. */
  const qtyOf = (o: StatementVasOption): number | null => {
    const t = (qty[optionKey(o)] ?? '').trim();
    return t && Number(t) > 0 ? Number(t) : null;
  };
  const qtyBad = menu.options.some(o => {
    const t = (qty[optionKey(o)] ?? '').trim();
    return t !== '' && !(Number(t) > 0);
  });
  /** A box's total incl. VAT at the quantity keyed (the server priced it at its default). */
  const boxTotal = (o: StatementVasOption, b: StatementVasBox) => {
    const q = qtyOf(o);
    if (b.total === null) return null;
    return q !== null && b.quantity ? (b.total / b.quantity) * q : b.total;
  };

  const picks = menu.options.map(o => ({ o, boxes: o.boxes.filter(b => isTicked(o, b)) }))
    .filter(p => p.boxes.length > 0);
  const count = picks.reduce((n, p) => n + p.boxes.length, 0);
  const total = picks.reduce((n, p) => n + p.boxes.reduce((m, b) => m + (boxTotal(p.o, b) ?? 0), 0), 0);
  const currency = menu.options.flatMap(o => o.boxes).find(b => b.currencyCode)?.currencyCode ?? 'THB';

  async function add() {
    if (locked || count === 0 || qtyBad) return;
    setBusy(true);
    setError(null);
    const said: string[] = [];
    try {
      // One POST per VAS: the request names one charge code. The boxes are
      // always named — an empty list would mean "every box", ticked or not.
      for (const { o, boxes } of picks) {
        const r = await addStatementVas({
          orderNo: menu.orderNo,
          chargeCode: o.chargeCode,
          bookingContainerIds: boxes.map(b => b.bookingContainerId),
          billTo: o.billTo,
          quantity: qtyOf(o) ?? undefined,
          remarks: remarks.trim() || undefined,
        });
        said.push(statementVasAddedText(o.chargeCode, r));
      }
      onChanged(said.join(' · '), true);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'The VAS could not be added.'));
      // What went through before the failure is on the statement: show it.
      if (said.length) onChanged(said.join(' · '), false);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!removing || reason.trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await removeStatementVas(removing.chargeId, reason.trim());
      onChanged(`${removing.label} taken off the statement`, false);
      setRemoving(null);
      setReason('');
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'The VAS could not be taken off.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal isOpen onClose={onClose} size="lg" closeOnBackdrop={false} title="Add VAS"
      subtitle={`The ${menu.orderTypeCode} order type's services offered on the statement, at the tariff's price on each box's term.`}
      footer={
        <>
          <span className="gecko-modal-footer-note gecko-flex-1">
            {!menu.canChange ? 'You can see these, but adding one needs the statement or cash-counter right.'
              : qtyBad ? 'A positive quantity, or leave it blank.'
              : count === 0 ? 'Tick the boxes to add it to.' : ''}
          </span>
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={onClose} disabled={busy}>Close</button>
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={locked || count === 0 || qtyBad} onClick={add}>
            <Icon name="plus" size={13} />
            {busy ? 'Adding…' : `Add to ${count} box${count === 1 ? '' : 'es'} · ${amount(total, currency)}`}
          </button>
        </>
      }>
      <div className="gecko-stack">
        <ErrorBanner error={error} fallback="The VAS could not be changed." />

        {menu.options.map(o => (
          <section key={optionKey(o)} className="gecko-svas-card">
            <div className="gecko-svas-head">
              <div>
                <div className="gecko-row gecko-gap-2">
                  <span className="gecko-mono-strong">{o.chargeCode}</span>
                  <span className={`gecko-badge gecko-badge-xs ${o.offeredAt === 'BOTH' ? 'gecko-badge-primary' : 'gecko-badge-success'}`}
                    title={o.offeredAt === 'BOTH'
                      ? 'The gate offers it too. It is charged once, wherever it is picked first.'
                      : 'Offered on the booking statement'}>
                    {o.offeredAt === 'BOTH' ? 'gate + statement' : 'on statement'}
                  </span>
                  <span className="gecko-cell-meta">bill to {o.billTo.toLowerCase()}</span>
                </div>
                <div>{o.chargeName}</div>
                {o.chargeNameLocal && o.chargeNameLocal !== o.chargeName && (
                  <div className="gecko-cell-meta" lang="th">{o.chargeNameLocal}</div>
                )}
              </div>
              <label className="gecko-svas-qty">
                <span className="gecko-cell-meta">Quantity</span>
                <input className="gecko-input gecko-input-sm" inputMode="decimal" disabled={locked}
                  placeholder={String(o.defaultQty ?? 1)} aria-label={`Quantity for ${o.chargeCode}`}
                  value={qty[optionKey(o)] ?? ''}
                  onChange={e => setQty(q => ({ ...q, [optionKey(o)]: e.target.value }))} />
              </label>
            </div>

            <div className="gecko-svas-boxes">
              {o.boxes.map(b => {
                const addable = canAddOutcome(b.outcome);
                const there = b.outcome === 'ON_STATEMENT';
                const t = boxTotal(o, b);
                return (
                  <div key={b.bookingContainerId} className={`gecko-svas-box${addable || there ? '' : ' gecko-svas-box-off'}`}>
                    <input type="checkbox" className="gecko-checkbox" disabled={!addable || locked}
                      checked={isTicked(o, b)} onChange={() => toggle(o, b)}
                      aria-label={`Add ${o.chargeCode} to ${b.containerNo ?? 'this box'}`} />
                    <span className="gecko-mono-strong">{b.containerNo ? formatContainerNo(b.containerNo) : 'not yet named'}</span>
                    <span className="gecko-cell-meta">
                      <span className="gecko-mono">{b.movementCode ?? '—'}</span>
                      {b.movementStatus === 'DONE' ? ' · after the move' : b.movementStatus ? ' · pending' : ''}
                    </span>
                    <span>
                      {b.paymentTermCode && (
                        <span className="gecko-badge gecko-badge-xs gecko-badge-gray" title={b.why}>{b.paymentTermCode}</span>
                      )}
                    </span>
                    <span className="gecko-num gecko-mono">
                      {there ? (
                        <span className="gecko-svas-there">
                          on the statement
                          {b.existingChargeId && menu.canChange && (
                            <button type="button" className="gecko-link gecko-link-button" disabled={busy}
                              onClick={() => { setRemoving({ chargeId: b.existingChargeId!, label: `${o.chargeCode} on ${b.containerNo ?? 'the box'}` }); setReason(''); }}>
                              Remove
                            </button>
                          )}
                        </span>
                      ) : addable && t !== null ? amount(t, b.currencyCode ?? currency) : ''}
                    </span>
                    {!addable && !there && (
                      <div className="gecko-svas-why">{b.why || OUTCOME_NOTE[b.outcome] || 'It cannot be added to this box.'}</div>
                    )}
                    {removing?.chargeId === b.existingChargeId && there && (
                      <div className="gecko-svas-remove">
                        <input className="gecko-input gecko-input-sm" autoFocus maxLength={500} value={reason}
                          placeholder="Why does it come off?" aria-label="Reason for removing"
                          onChange={e => setReason(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') void remove(); if (e.key === 'Escape') setRemoving(null); }} />
                        <button type="button" className="gecko-btn gecko-btn-danger gecko-btn-sm"
                          disabled={busy || reason.trim().length === 0} onClick={() => void remove()}>
                          {busy ? 'Removing…' : 'Take it off'}
                        </button>
                        <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={busy}
                          onClick={() => setRemoving(null)}>Cancel</button>
                      </div>
                    )}
                  </div>
                );
              })}
              {o.boxes.length === 0 && <div className="gecko-cell-meta">This booking has no boxes yet.</div>}
            </div>
          </section>
        ))}

        <div className="gecko-form-group">
          <label className="gecko-form-label">Remarks</label>
          <input className="gecko-input" maxLength={300} disabled={locked} value={remarks}
            placeholder="Optional — goes on every line added" onChange={e => setRemarks(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}
