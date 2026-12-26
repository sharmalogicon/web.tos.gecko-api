"use client";
import React, { useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { openPdf } from '@/lib/api/open-pdf';
import { ApiError } from '@/lib/api/problem';
import { couponPdfPath, receiptPdfPath } from '@/lib/api/receipts';
import { receiptsOf, type TruckInVisit } from './truck-in';

/** What the clerk may do with one truck-in, worked out once per user and depot. */
export interface TruckInRights {
  /** revenue.cash.collect: reading the truck's receipts (links, the delete dialog). */
  mayReadReceipts: boolean;
  /** revenue.receipt.print: reprint the receipt and coupon. */
  mayPrintReceipts: boolean;
  /** tos.gate.print: reprint the truck-in form. */
  mayPrintTruckIn: boolean;
  /** tos.gate.truckin.delete: Delete. */
  mayDelete: boolean;
}

/**
 * The reprints and Delete for one truck, as menu items (the row's ⋮) or as
 * buttons (the detail drawer). The same list in both, so they cannot disagree.
 */
export function TruckInActions({ visit, rights, waiting, layout, onView, onDelete, onDone }: {
  visit: TruckInVisit;
  rights: TruckInRights;
  waiting: boolean;
  layout: 'menu' | 'buttons';
  /** The row menu's "View details". The drawer is the details, so it passes none. */
  onView?: () => void;
  onDelete: () => void;
  /** Called after an item is chosen, so a menu can close. */
  onDone?: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const receipts = rights.mayPrintReceipts ? receiptsOf(visit) : [];

  const print = async (key: string, url: string, fileName: string, failTitle: string) => {
    onDone?.();
    setBusy(key);
    try {
      await openPdf(url, fileName);
    } catch (e) {
      toast.toast({ variant: 'danger', title: failTitle,
        message: e instanceof ApiError ? e.title : 'Could not reach the Gecko API.' });
    } finally {
      setBusy(null);
    }
  };

  const items: { key: string; label: React.ReactNode; run: () => void; danger?: boolean }[] = [
    ...(rights.mayPrintTruckIn
      ? [{ key: 'truck-in', label: 'Reprint truck-in form',
        run: () => void print('truck-in', `/api/tos/gate/visits/${visit.truckVisitId}/truck-in.pdf`,
          `${visit.visitNo}-truck-in.pdf`, 'Truck-in form not printed') }]
      : []),
    ...receipts.flatMap(r => {
      const which = receipts.length > 1 ? <> <span className="gecko-text-mono">{r.receiptNo}</span></> : null;
      return [
        { key: `receipt:${r.receiptId}`, label: <>Reprint receipt{which ?? <> <span className="gecko-text-mono">{r.receiptNo}</span></>}</>,
          run: () => void print(`receipt:${r.receiptId}`, receiptPdfPath(r.receiptId), `${r.receiptNo}.pdf`, 'Receipt not printed') },
        { key: `coupon:${r.receiptId}`, label: <>Reprint coupon{which}</>,
          run: () => void print(`coupon:${r.receiptId}`, couponPdfPath(r.receiptId), `${r.receiptNo}-coupon.pdf`, 'Coupon slip not printed') },
      ];
    }),
    ...(waiting && rights.mayDelete
      ? [{ key: 'delete', label: 'Delete truck-in', danger: true, run: () => { onDone?.(); onDelete(); } }]
      : []),
  ];

  if (layout === 'menu') {
    return <>
      {onView && (
        <button type="button" role="menuitem" className="gecko-dropdown-item"
          onClick={() => { onDone?.(); onView(); }}>
          <Icon name="eye" size={13} /> View details
        </button>
      )}
      {items.map(it => (
        <React.Fragment key={it.key}>
          {it.danger && <div className="gecko-dropdown-divider" />}
          <button type="button" role="menuitem" disabled={busy !== null}
            className={`gecko-dropdown-item${it.danger ? ' gecko-dropdown-item-danger' : ''}`} onClick={it.run}>
            <Icon name={it.danger ? 'trash' : 'printer'} size={13} /> {it.label}
          </button>
        </React.Fragment>
      ))}
    </>;
  }
  return (
    <div className="gecko-row gecko-gap-2 gecko-flex-wrap">
      {items.map(it => (
        <button key={it.key} type="button" disabled={busy !== null}
          className={`gecko-btn gecko-btn-sm ${it.danger ? 'gecko-btn-danger' : 'gecko-btn-outline'}`} onClick={it.run}>
          {busy === it.key
            ? <span className="gecko-spinner gecko-spinner-sm" aria-hidden />
            : <Icon name={it.danger ? 'trash' : 'printer'} size={13} />} {it.label}
        </button>
      ))}
    </div>
  );
}
