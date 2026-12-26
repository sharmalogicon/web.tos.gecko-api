"use client";
import React, { useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { openPdf } from '@/lib/api/open-pdf';
import { ApiError } from '@/lib/api/problem';
import { couponPdfPath, receiptPdfPath } from '@/lib/api/receipts';
import type { TruckReceipt } from './gate-out-receipts';

type Printing = 'truck-in' | `receipt:${string}` | `coupon:${string}` | null;

/**
 * The truck card's reprints: its truck-in form, and its receipt and coupon slip
 * when a box on it was paid in cash. They only print; the gate out is untouched.
 */
export function GateOutReprints({
  truckVisitId, visitNo, receipts, resolving, onRefresh, mayPrintTruckIn, mayPrintReceipts,
}: {
  truckVisitId: string;
  visitNo: string;
  receipts: TruckReceipt[];
  resolving: boolean;
  onRefresh: () => void;
  /** tos.gate.print: the truck-in form. */
  mayPrintTruckIn: boolean;
  /** revenue.receipt.print: the receipt and coupon slip. */
  mayPrintReceipts: boolean;
}) {
  const toast = useToast();
  const [printing, setPrinting] = useState<Printing>(null);
  const [open, setOpen] = useState(false);

  const print = async (what: Printing, url: string, fileName: string, failTitle: string) => {
    setOpen(false);
    setPrinting(what);
    try {
      await openPdf(url, fileName);
    } catch (e) {
      toast.toast({ variant: 'danger', title: failTitle,
        message: e instanceof ApiError ? e.title : 'Could not reach the Gecko API.' });
    } finally {
      setPrinting(null);
    }
  };

  const truckIn = () => void print('truck-in', `/api/tos/gate/visits/${truckVisitId}/truck-in.pdf`,
    `${visitNo}-truck-in.pdf`, 'Truck-in form not printed');
  const receipt = (r: TruckReceipt) => void print(`receipt:${r.receiptNo}`, receiptPdfPath(r.receiptId),
    `${r.receiptNo}.pdf`, 'Receipt not printed');
  const coupon = (r: TruckReceipt) => void print(`coupon:${r.receiptNo}`, couponPdfPath(r.receiptId),
    `${r.receiptNo}-coupon.pdf`, 'Coupon slip not printed');

  const busy = printing !== null;
  const spin = (on: boolean, icon: 'printer') =>
    on ? <span className="gecko-spinner gecko-spinner-sm" aria-hidden /> : <Icon name={icon} size={13} />;
  const receiptBusy = typeof printing === 'string' && printing !== 'truck-in';

  return (
    <div className="gecko-row gecko-gap-2 gecko-gateout-reprints">
      {mayPrintTruckIn && (
        <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy} onClick={truckIn}>
          {spin(printing === 'truck-in', 'printer')} Truck-in form
        </button>
      )}

      {/* Receipts print on their own right; without it none of this shows. */}
      {!mayPrintReceipts ? null : resolving ? (
        <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled aria-busy>
          <span className="gecko-spinner gecko-spinner-sm" aria-hidden /> Receipt
        </button>
      ) : receipts.length === 1 ? (
        // One receipt: a split button. The main part prints the receipt, the
        // chevron offers the coupon slip.
        <div className="gecko-dropdown gecko-gateout-split">
          <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy}
            title={`Receipt ${receipts[0].receiptNo}`} onClick={() => receipt(receipts[0])}>
            {spin(receiptBusy, 'printer')} Receipt
          </button>
          <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm gecko-gateout-split-chevron"
            disabled={busy} aria-haspopup="menu" aria-expanded={open} aria-label="More receipt documents"
            onClick={() => setOpen(o => !o)}>
            <Icon name="chevronDown" size={13} />
          </button>
          {open && <>
            <div className="gecko-dropdown-backdrop" onClick={() => setOpen(false)} />
            <div className="gecko-dropdown-menu gecko-dropdown-menu-right" role="menu">
              <button type="button" role="menuitem" className="gecko-dropdown-item" onClick={() => receipt(receipts[0])}>
                Receipt <span className="gecko-text-mono">{receipts[0].receiptNo}</span>
              </button>
              <button type="button" role="menuitem" className="gecko-dropdown-item" onClick={() => coupon(receipts[0])}>
                Coupon slip
              </button>
            </div>
          </>}
        </div>
      ) : receipts.length > 1 ? (
        <div className="gecko-dropdown">
          <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy}
            aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
            {spin(receiptBusy, 'printer')} Receipts ({receipts.length}) <Icon name="chevronDown" size={13} />
          </button>
          {open && <>
            <div className="gecko-dropdown-backdrop" onClick={() => setOpen(false)} />
            <div className="gecko-dropdown-menu gecko-dropdown-menu-right" role="menu">
              {receipts.map((r, i) => (
                <React.Fragment key={r.receiptNo}>
                  {i > 0 && <div className="gecko-dropdown-divider" />}
                  <div className="gecko-dropdown-label">{r.containers.join(', ') || r.receiptNo}</div>
                  <button type="button" role="menuitem" className="gecko-dropdown-item" onClick={() => receipt(r)}>
                    Receipt <span className="gecko-text-mono">{r.receiptNo}</span>
                  </button>
                  <button type="button" role="menuitem" className="gecko-dropdown-item" onClick={() => coupon(r)}>
                    Coupon slip
                  </button>
                </React.Fragment>
              ))}
            </div>
          </>}
        </div>
      ) : null}

      {mayPrintReceipts && <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon" disabled={resolving || busy}
        title="Look for the truck's receipts again" aria-label="Refresh receipts" onClick={onRefresh}>
        <Icon name="refresh" size={13} />
      </button>}
    </div>
  );
}

/** The coupon link on one pick-up row; prints that box's receipt's coupon slip. */
export function RowCouponLink({ receiptId, receiptNo }: { receiptId: string; receiptNo: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await openPdf(couponPdfPath(receiptId), `${receiptNo}-coupon.pdf`);
    } catch (e) {
      toast.toast({ variant: 'danger', title: 'Coupon slip not printed',
        message: e instanceof ApiError ? e.title : 'Could not reach the Gecko API.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="gecko-link gecko-link-button" disabled={busy}
      title={`Coupon slip for receipt ${receiptNo}`} onClick={() => void go()}>
      {busy ? 'preparing…' : 'Coupon'}
    </button>
  );
}
