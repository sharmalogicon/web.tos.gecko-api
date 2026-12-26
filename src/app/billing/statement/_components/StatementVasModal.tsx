"use client";
import React, { useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { Modal } from '@/components/ui/Modal';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ApiError } from '@/lib/api/problem';
import { amount } from '@/lib/api/charges';
import { lineMoney } from '@/lib/api/line-money';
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
 * AN OPEN-PRICE (AD-HOC) VAS is priced here, not by the tariff: the clerk keys
 * the price before VAT and says what the service was. Within the charge code's
 * limits anyone who may add a VAS may key it; outside them only a supervisor
 * (the server says which via `mayKeyOutsideLimits`, and refuses with 403 /
 * OUTSIDE_LIMITS otherwise). One not tied to a move can go on the booking
 * itself instead of on boxes.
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
const PRICE_SHAPE = /^\d+(\.\d{1,2})?$/;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** The price a keyed card starts with: the suggested price, else the first box's starting price, else nothing. */
const startPrice = (o: StatementVasOption) => {
  const n = o.suggestedRate ?? o.boxes.find(b => b.unitRate !== null)?.unitRate ?? null;
  return n === null ? '' : String(n);
};

export function StatementVasModal({ menu, onClose, onChanged, onlyBoxIds }: {
  menu: StatementVasMenu;
  /**
   * Start with ONLY these boxes ticked — the "Add VAS" beside a box with no
   * charges yet. The other boxes are shown unticked, so more can be added.
   * Without it every box that can take a VAS starts ticked, as before.
   */
  onlyBoxIds?: string[];
  onClose: () => void;
  /** Something was added or removed: re-read the menu and the statement. The message is the toast. */
  onChanged: (message: string, close: boolean) => void;
}) {
  /** Only what the clerk changed; every other box follows the default (ticked when it can be added). */
  const [choice, setChoice] = useState<Map<string, boolean>>(() => {
    if (!onlyBoxIds) return new Map();
    const only = new Set(onlyBoxIds);
    return new Map(menu.options.flatMap(o => o.boxes.map(b => [boxKey(o, b), only.has(b.bookingContainerId)] as const)));
  });
  const [qty, setQty] = useState<Record<string, string>>({});
  const [remarks, setRemarks] = useState('');
  /** Keyed options: the price typed (before VAT), what the service was, and where it goes. */
  const [price, setPrice] = useState<Record<string, string>>(
    () => Object.fromEntries(menu.options.filter(o => o.priceKeyed).map(o => [optionKey(o), startPrice(o)])));
  const [what, setWhat] = useState<Record<string, string>>({});
  // Opened for chosen boxes: an option that can also go on the booking starts on those boxes.
  const [target, setTarget] = useState<Record<string, 'BOOKING' | 'BOXES'>>(() => onlyBoxIds
    ? Object.fromEntries(menu.options.filter(o => o.priceKeyed && o.booking).map(o => [optionKey(o), 'BOXES' as const]))
    : {});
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
  const qtyBadOf = (o: StatementVasOption) => {
    const t = (qty[optionKey(o)] ?? '').trim();
    return t !== '' && !(Number(t) > 0);
  };

  /** "On the booking" applies only to a keyed option not tied to a move; it is the default there. */
  const onBookingOf = (o: StatementVasOption) =>
    !!o.priceKeyed && !!o.booking && (target[optionKey(o)] ?? 'BOOKING') === 'BOOKING';

  /** A keyed card's state: the price, whether it is usable, and whether it is inside the limits. */
  const keyedOf = (o: StatementVasOption) => {
    const t = (price[optionKey(o)] ?? '').trim();
    const shapeOk = PRICE_SHAPE.test(t) && Number(t) <= 9999999;
    const rate = shapeOk ? Number(t) : null;
    const outside = rate !== null
      && ((o.minRate !== null && o.minRate !== undefined && rate < o.minRate)
        || (o.maxRate !== null && o.maxRate !== undefined && rate > o.maxRate));
    const blocked = outside && !o.mayKeyOutsideLimits;
    const said = (what[optionKey(o)] ?? '').trim();
    return { rate, empty: t === '', shapeOk, outside, blocked, said };
  };

  /** A box's total incl. VAT. Keyed: quantity × price × (1 + VAT). Tariff: the server's, scaled to the quantity. */
  const boxTotal = (o: StatementVasOption, b: StatementVasBox | null): number | null => {
    const q = qtyOf(o);
    if (o.priceKeyed) {
      const { rate } = keyedOf(o);
      if (rate === null) return null;
      // The server's whole-baht rule, never VAT to the satang (2026-12-22).
      return lineMoney((q ?? b?.quantity ?? o.defaultQty ?? 1) * rate, o.taxRatePct ?? 0).total;
    }
    if (!b || b.total === null) return null;
    if (q === null || !b.quantity) return b.total;
    // A scaled estimate can land on satang; a line with VAT bills whole baht.
    const scaled = (b.total / b.quantity) * q;
    return (b.taxAmount ?? 0) !== 0 && scaled >= 1 ? Math.round(Number(scaled.toFixed(4))) : round2(scaled);
  };

  type Pick = { o: StatementVasOption; boxes: StatementVasBox[]; onBooking: boolean };
  const picks: Pick[] = menu.options.map(o => {
    if (onBookingOf(o)) {
      const ready = !!o.booking && canAddOutcome(o.booking.outcome);
      return { o, boxes: [], onBooking: ready };
    }
    return { o, boxes: o.boxes.filter(b => isTicked(o, b)), onBooking: false };
  }).filter(p => p.onBooking || p.boxes.length > 0);

  const boxCount = picks.reduce((n, p) => n + p.boxes.length, 0);
  const bookingCount = picks.filter(p => p.onBooking).length;
  const total = round2(picks.reduce((n, p) => n
    + (p.onBooking ? boxTotal(p.o, null) ?? 0 : p.boxes.reduce((m, b) => m + (boxTotal(p.o, b) ?? 0), 0)), 0));
  const currency = menu.options.flatMap(o => o.boxes).find(b => b.currencyCode)?.currencyCode ?? 'THB';

  /** Why Add is not available yet, in the clerk's words — or null. */
  const holdUp = (() => {
    if (!menu.canChange) return 'You can see these, but adding one needs the statement or cash-counter right.';
    if (picks.length === 0) return 'Tick the boxes to add it to.';
    for (const { o } of picks) {
      if (qtyBadOf(o)) return 'A positive quantity, or leave it blank.';
      if (!o.priceKeyed) continue;
      const k = keyedOf(o);
      if (k.empty) return `Key ${o.chargeCode}'s price (before VAT).`;
      if (!k.shapeOk) return `${o.chargeCode}: a price of 0 or more, with at most 2 decimals.`;
      if (k.blocked) return `${o.chargeCode}: outside the limits — a supervisor must add it.`;
      if (!k.said) return `${o.chargeCode}: say what the service was.`;
    }
    return null;
  })();

  const footerLabel = (() => {
    const parts = [
      bookingCount > 0 ? 'the booking' : null,
      boxCount > 0 ? `${boxCount} box${boxCount === 1 ? '' : 'es'}` : null,
    ].filter(Boolean);
    return `Add to ${parts.length ? parts.join(' and ') : '0 boxes'} · ${amount(total, currency)}`;
  })();

  async function add() {
    if (locked || holdUp) return;
    setBusy(true);
    setError(null);
    const said: string[] = [];
    try {
      // One POST per VAS: the request names one charge code. The boxes are
      // always named — an empty list would mean "every box", ticked or not.
      for (const { o, boxes, onBooking } of picks) {
        const k = o.priceKeyed ? keyedOf(o) : null;
        const r = await addStatementVas({
          orderNo: menu.orderNo,
          chargeCode: o.chargeCode,
          ...(onBooking ? { onBooking: true } : { bookingContainerIds: boxes.map(b => b.bookingContainerId) }),
          billTo: o.billTo,
          quantity: qtyOf(o) ?? undefined,
          ...(k ? { unitRate: k.rate ?? undefined, remarks: k.said } : { remarks: remarks.trim() || undefined }),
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

  /** "on the statement" + Remove, and the reason box once Remove is pressed. Shared by box and booking rows. */
  const onStatementCell = (chargeId: string | null, label: string) => (
    <span className="gecko-svas-there">
      on the statement
      {chargeId && menu.canChange && (
        <button type="button" className="gecko-link gecko-link-button" disabled={busy}
          onClick={() => { setRemoving({ chargeId, label }); setReason(''); }}>
          Remove
        </button>
      )}
    </span>
  );
  const removeRow = (chargeId: string | null) => removing && removing.chargeId === chargeId && (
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
  );

  const hasTariffOption = menu.options.some(o => !o.priceKeyed);

  return (
    <Modal isOpen onClose={onClose} size="lg" closeOnBackdrop={false} title="Add VAS"
      subtitle={`The ${menu.orderTypeCode} order type's services offered on the statement, on each box's term.`}
      footer={
        <>
          <span className="gecko-modal-footer-note gecko-flex-1">{holdUp ?? ''}</span>
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={onClose} disabled={busy}>Close</button>
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={locked || !!holdUp} onClick={add}>
            <Icon name="plus" size={13} />
            {busy ? 'Adding…' : footerLabel}
          </button>
        </>
      }>
      <div className="gecko-stack">
        <ErrorBanner error={error} fallback="The VAS could not be changed." />

        {menu.options.map(o => {
          const key = optionKey(o);
          const k = o.priceKeyed ? keyedOf(o) : null;
          const toBooking = onBookingOf(o);
          const hasLimits = (o.minRate ?? null) !== null || (o.maxRate ?? null) !== null;
          const cardTotal = k
            ? (toBooking ? boxTotal(o, null) ?? 0
              : o.boxes.filter(b => isTicked(o, b)).reduce((n, b) => n + (boxTotal(o, b) ?? 0), 0))
            : null;
          return (
            <section key={key} className="gecko-svas-card">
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
                    {o.priceKeyed && (
                      <span className="gecko-badge gecko-badge-xs gecko-badge-warning"
                        title="The price is keyed here, within the charge code's limits">ad-hoc price</span>
                    )}
                    <span className="gecko-cell-meta">bill to {o.billTo.toLowerCase()}</span>
                  </div>
                  <div>{o.chargeName}</div>
                  {o.chargeNameLocal && o.chargeNameLocal !== o.chargeName && (
                    <div className="gecko-cell-meta" lang="th">{o.chargeNameLocal}</div>
                  )}
                </div>
                <label className="gecko-svas-qty">
                  <span className="gecko-cell-meta">Quantity</span>
                  <input className={`gecko-input gecko-input-sm${qtyBadOf(o) ? ' gecko-input-error' : ''}`} inputMode="decimal"
                    disabled={locked} placeholder={String(o.defaultQty ?? 1)} aria-label={`Quantity for ${o.chargeCode}`}
                    value={qty[key] ?? ''}
                    onChange={e => setQty(q => ({ ...q, [key]: e.target.value }))} />
                </label>
              </div>

              {/* ── the keyed price, what it was for, and where it goes ── */}
              {k && (
                <div className="gecko-svas-keyed">
                  <div className="gecko-form-group">
                    <label className="gecko-form-label gecko-form-label-required">Price (before VAT)</label>
                    <input className={`gecko-input gecko-text-mono${(k.blocked || (!k.empty && !k.shapeOk)) ? ' gecko-input-error' : ''}`}
                      inputMode="decimal" disabled={locked} placeholder="0.00" aria-label={`Price for ${o.chargeCode}`}
                      value={price[key] ?? ''} onChange={e => setPrice(p => ({ ...p, [key]: e.target.value }))} />
                    {hasLimits && (
                      <div className="gecko-helper-text">
                        Limits: {o.minRate !== null && o.minRate !== undefined ? amount(o.minRate, currency) : 'none'}
                        {' – '}
                        {o.maxRate !== null && o.maxRate !== undefined ? amount(o.maxRate, currency) : 'none'} (before VAT)
                      </div>
                    )}
                    {!k.empty && !k.shapeOk && <div className="gecko-field-error">0 or more, with at most 2 decimals.</div>}
                    {k.outside && (k.blocked
                      ? <div className="gecko-field-error">Outside the limits — a supervisor must add it</div>
                      : <div className="gecko-svas-warn"><Icon name="alertCircle" size={12} /> Outside the limits — recorded as keyed by a supervisor</div>)}
                    {cardTotal !== null && k.rate !== null && (
                      <div className="gecko-cell-meta">
                        {amount(round2(cardTotal), currency)} incl. VAT{toBooking ? ' on the booking'
                          : ` for ${o.boxes.filter(b => isTicked(o, b)).length} box${o.boxes.filter(b => isTicked(o, b)).length === 1 ? '' : 'es'}`}
                      </div>
                    )}
                  </div>
                  <div className="gecko-form-group">
                    <label className="gecko-form-label gecko-form-label-required">What was the service?</label>
                    <input className="gecko-input" maxLength={300} disabled={locked} value={what[key] ?? ''}
                      placeholder="e.g. Washed inside, sticker removed" aria-label={`What was the service for ${o.chargeCode}`}
                      onChange={e => setWhat(w => ({ ...w, [key]: e.target.value }))} />
                  </div>
                </div>
              )}

              {k && o.booking && (
                <div className="gecko-svas-target" role="radiogroup" aria-label={`Where ${o.chargeCode} goes`}>
                  <label className="gecko-row gecko-gap-2">
                    <input type="radio" name={`target-${key}`} checked={toBooking} disabled={locked}
                      onChange={() => setTarget(t => ({ ...t, [key]: 'BOOKING' }))} />
                    <span>On the booking</span>
                  </label>
                  <label className="gecko-row gecko-gap-2">
                    <input type="radio" name={`target-${key}`} checked={!toBooking} disabled={locked}
                      onChange={() => setTarget(t => ({ ...t, [key]: 'BOXES' }))} />
                    <span>On boxes</span>
                  </label>
                </div>
              )}

              {toBooking && o.booking ? (
                <div className="gecko-svas-boxes">
                  <div className={`gecko-svas-box${canAddOutcome(o.booking.outcome) || o.booking.outcome === 'ON_STATEMENT' ? '' : ' gecko-svas-box-off'}`}>
                    <Icon name="fileText" size={13} />
                    <span className="gecko-mono-strong">{menu.orderNo}</span>
                    <span className="gecko-cell-meta">the booking · no move</span>
                    <span>
                      {o.booking.paymentTermCode && (
                        <span className="gecko-badge gecko-badge-xs gecko-badge-gray" title={o.booking.why}>{o.booking.paymentTermCode}</span>
                      )}
                    </span>
                    <span className="gecko-num gecko-mono">
                      {o.booking.outcome === 'ON_STATEMENT'
                        ? onStatementCell(o.booking.existingChargeId, `${o.chargeCode} on the booking`)
                        : canAddOutcome(o.booking.outcome) && boxTotal(o, null) !== null ? amount(boxTotal(o, null)!, currency) : ''}
                    </span>
                    {!canAddOutcome(o.booking.outcome) && o.booking.outcome !== 'ON_STATEMENT' && (
                      <div className="gecko-svas-why">{o.booking.why || OUTCOME_NOTE[o.booking.outcome] || 'It cannot be added to the booking.'}</div>
                    )}
                    {removeRow(o.booking.existingChargeId)}
                  </div>
                </div>
              ) : (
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
                          {b.movementCode === null ? 'no move' : (
                            <>
                              <span className="gecko-mono">{b.movementCode}</span>
                              {b.movementStatus === 'DONE' ? ' · after the move' : b.movementStatus ? ' · pending' : ''}
                            </>
                          )}
                        </span>
                        <span>
                          {b.paymentTermCode && (
                            <span className="gecko-badge gecko-badge-xs gecko-badge-gray" title={b.why}>{b.paymentTermCode}</span>
                          )}
                        </span>
                        <span className="gecko-num gecko-mono">
                          {there
                            ? onStatementCell(b.existingChargeId, `${o.chargeCode} on ${b.containerNo ?? 'the box'}`)
                            : addable && t !== null ? amount(t, b.currencyCode ?? currency) : ''}
                        </span>
                        {!addable && !there && (
                          <div className="gecko-svas-why">{b.why || OUTCOME_NOTE[b.outcome] || 'It cannot be added to this box.'}</div>
                        )}
                        {there && removeRow(b.existingChargeId)}
                      </div>
                    );
                  })}
                  {o.boxes.length === 0 && <div className="gecko-cell-meta">This booking has no boxes yet.</div>}
                </div>
              )}
            </section>
          );
        })}

        {/* A keyed card has its own "What was the service?"; this goes on the tariff-priced lines. */}
        {hasTariffOption && (
          <div className="gecko-form-group">
            <label className="gecko-form-label">Remarks</label>
            <input className="gecko-input" maxLength={300} disabled={locked} value={remarks}
              placeholder="Optional — goes on every tariff-priced line added" onChange={e => setRemarks(e.target.value)} />
          </div>
        )}
      </div>
    </Modal>
  );
}
