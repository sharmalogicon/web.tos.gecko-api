"use client";
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { DateField } from '@/components/ui/DateField';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { useFacility } from '@/lib/api/facility';
import { GATE_API, dayRange } from '@/lib/api/gate-eir';
import type { CancelTruckInResult, VisitPickup } from '@/lib/api/gate-trips';
import { formatContainerNo, formatDateTime } from '@/lib/api/tos';
import { useApi, type Paged } from '@/lib/api/use-api';
import { useServerList } from '@/lib/api/use-server-list';
import { useSession } from '@/lib/auth/session';
import { RIGHTS } from '@/lib/auth/rights';
import { BookingLink } from './_components/BookingLink';
import { CancelTruckInModal } from './_components/CancelTruckInModal';
import { TruckInActions, type TruckInRights } from './_components/TruckInActions';
import {
  STATUS_BADGE, STATUS_LABEL, formatWait, gateOutPath, inAt, paymentOf, pickupsOf, truckInStatus, waitingMinutes, waitingTone,
  type TruckInTab, type TruckInVisit,
} from './_components/truck-in';

/** Waiting trucks are re-read this often, so the booth sees a truck leave without pressing Refresh. */
const REFRESH_MS = 30_000;

/**
 * TRUCK-IN REGISTER (UI_PROMPT_TRUCK_IN_REGISTER, owner 2026-12-11).
 *
 * The trucks that came in to PICK UP a box: `GET /gate/visits?pickup=WAITING|ANY`.
 * The booth reprints a truck's papers here and deletes a truck-in that will not
 * go ahead. Nothing else is edited: the box is still released at Gate Out.
 */
export default function TruckInRegisterPage() {
  const { canAt } = useSession();
  const { branch } = useFacility();
  const toast = useToast();
  const branchId = branch?.branchId ?? '';

  const [tab, setTab] = useState<TruckInTab>('WAITING');
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const range = tab === 'ANY' ? dayRange(fromDay, toDay) : {};
  const list = useServerList<TruckInVisit>(`${GATE_API}/visits`, {
    branchId, pickup: tab, from: range.from, to: range.to,
  }, 'trucks', !!branchId);
  const { reload } = list;
  // The tab's own count: every waiting truck, whatever is searched and whichever tab is open.
  const waitingCount = useApi<Paged<TruckInVisit>>(branchId
    ? `${GATE_API}/visits?${new URLSearchParams({ branchId, pickup: 'WAITING', page: '1', pageSize: '1' })}` : null);
  const { reload: reloadCount } = waitingCount;

  /** One right per button (owner 2026-12-26). */
  const rights: TruckInRights = {
    mayReadReceipts: !!branchId && canAt(RIGHTS.cash.collect, branchId),
    mayPrintReceipts: !!branchId && canAt(RIGHTS.receipt.print, branchId),
    mayPrintTruckIn: !!branchId && canAt(RIGHTS.gate.print, branchId),
    mayDelete: !!branchId && canAt(RIGHTS.gate.truckinDelete, branchId),
  };

  /** The right Gate Out's release asks for, at this depot. */
  const mayGateOut = !!branchId && canAt(RIGHTS.gate.outCreate, branchId);

  // The waiting clock, and the waiting list itself, move on their own.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState !== 'visible') return;
      reloadCount();
      if (tab === 'WAITING') reload();
    }, REFRESH_MS);
    return () => window.clearInterval(t);
  }, [tab, reload, reloadCount]);

  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TruckInVisit | null>(null);

  // An API older than the register ignores `pickup` and lists every visit, so
  // the rows are held to the same rule here too.
  const rows = (list.rows ?? []).filter(v => pickupsOf(v).length > 0
    && (tab === 'ANY' || truckInStatus(v) === 'WAITING'));
  const open = rows.find(v => v.truckVisitId === openId) ?? null;
  const filtered = !!(list.search || (tab === 'ANY' && (fromDay || toDay)));

  const cancelled = (r: CancelTruckInResult) => {
    setDeleting(null);
    setOpenId(null);
    const parts = ['Truck-in cancelled'];
    if (r.voidedReceiptNos.length) parts.push(`receipt ${r.voidedReceiptNos.join(', ')} voided`);
    if (r.cancelledOrderNos.length) parts.push(`walk-in order ${r.cancelledOrderNos.join(', ')} cancelled`);
    toast.toast({ variant: 'success', title: parts.join(' · '), message: r.visitNo });
    reload();
    reloadCount();
  };

  return (
    <div className="gecko-stack gecko-stack-xl gecko-truckin-page">
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <div className="gecko-row gecko-row-baseline gecko-gap-2">
            <h1 className="gecko-page-title">Truck-IN register</h1>
            <span className="gecko-count-badge">{list.data ? `${list.total} trucks` : '…'}</span>
          </div>
          <div className="gecko-page-subtitle gecko-mt-1">
            Trucks that came in to pick up a box. Reprint a truck&apos;s papers, or delete a truck-in that will not go ahead.
            The box itself is released at Gate Out.
          </div>
        </div>
        <div className="gecko-toolbar">
          <Link href="/gate/eir-out" className="gecko-btn gecko-btn-outline gecko-btn-sm">Gate Out</Link>
          <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm"
            onClick={() => { setNow(Date.now()); reload(); reloadCount(); }}>
            <Icon name="refresh" size={14} /> Refresh
          </button>
        </div>
      </div>

      <div className="gecko-tabs" role="tablist">
        {(['WAITING', 'ANY'] as const).map(t => (
          <button key={t} type="button" role="tab" aria-selected={tab === t}
            className={`gecko-tab${tab === t ? ' gecko-tab-active' : ''}`} onClick={() => setTab(t)}>
            {t === 'ANY' ? 'All pick-ups' : waitingCount.data ? `Waiting (${waitingCount.data.totalCount})` : 'Waiting'}
          </button>
        ))}
      </div>

      <ErrorBanner error={list.error} />

      <div className="gecko-card gecko-card-padded">
        <div className="gecko-row gecko-gap-3 gecko-flex-wrap gecko-truckin-filters">
          <div className="gecko-form-group gecko-truckin-search">
            <label className="gecko-form-label" htmlFor="truckInSearch">Truck, visit, container or booking</label>
            <input id="truckInSearch" className="gecko-input" value={list.search}
              placeholder="70-8855, TV-…, ABCU1234567 or BK-…" onChange={e => list.setSearch(e.target.value)} />
          </div>
          {tab === 'ANY' && <>
            <div className="gecko-form-group">
              <label className="gecko-form-label">Arrived from</label>
              <DateField value={fromDay} onChange={setFromDay} max={toDay || undefined} aria-label="Arrived from" />
            </div>
            <div className="gecko-form-group">
              <label className="gecko-form-label">To</label>
              <DateField value={toDay} onChange={setToDay} min={fromDay || undefined} aria-label="Arrived to" />
            </div>
          </>}
          {filtered && (
            <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm"
              onClick={() => { list.setSearch(''); setFromDay(''); setToDay(''); }}>Clear</button>
          )}
        </div>
      </div>

      {!branchId ? (
        <div className="gecko-card gecko-card-padded gecko-dash-placeholder">No depot is assigned to this account.</div>
      ) : !list.loading && rows.length === 0 && !list.error ? (
        <EmptyState icon="truck"
          title={filtered ? 'No truck matches' : tab === 'WAITING' ? 'No truck is waiting' : 'No pick-ups yet'}
          description={filtered
            ? 'Nothing matches this search at this depot.'
            : tab === 'WAITING'
              ? 'A truck that comes in to collect a box appears here until it goes out.'
              : 'Every truck that came in to collect a box appears here.'} />
      ) : (
        <div className="gecko-card gecko-truckin-table-card">
          <table className="gecko-table gecko-truckin-table">
            <thead>
              <tr>
                <th>Truck</th><th>Visit no.</th><th>Haulier / driver</th><th>Container(s)</th><th>Booking</th>
                <th>Payment</th><th>In at</th><th>Waiting</th><th>Status</th><th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map(v => {
                const status = truckInStatus(v);
                const ps = pickupsOf(v);
                const wait = waitingMinutes(v, now);
                const toGateOut = mayGateOut && status === 'WAITING' ? gateOutPath(v.truckVisitId) : null;
                const why = ps.map(p => p.cancelReason).filter(Boolean).join(' · ');
                return (
                  <tr key={v.truckVisitId}>
                    <td>
                      {toGateOut
                        ? <Link href={toGateOut} className="gecko-link gecko-text-mono gecko-truckin-plate">{v.truckPlate}</Link>
                        : <span className="gecko-text-mono gecko-truckin-plate">{v.truckPlate}</span>}
                      {v.trailerPlate && <div className="gecko-cell-meta gecko-text-mono">{v.trailerPlate}</div>}
                    </td>
                    <td>
                      {toGateOut
                        ? <Link href={toGateOut} className="gecko-link gecko-text-mono">{v.visitNo}</Link>
                        : <button type="button" className="gecko-link gecko-link-button gecko-text-mono"
                            onClick={() => setOpenId(v.truckVisitId)}>{v.visitNo}</button>}
                    </td>
                    <td>
                      <div>{v.haulierName || v.haulierCode || '—'}</div>
                      <div className="gecko-cell-meta">
                        {v.driverName || '—'}{v.driverMobile && <> · <span className="gecko-text-mono">{v.driverMobile}</span></>}
                      </div>
                    </td>
                    <td>
                      {ps.map(p => (
                        <div key={p.visitPickupId} className="gecko-truckin-line">
                          <span className="gecko-text-mono">{p.containerNo ? formatContainerNo(p.containerNo) : 'yard chooses'}</span>
                          <span className="gecko-cell-meta"> {p.equipmentTypeCode ?? ''}</span>
                        </div>
                      ))}
                    </td>
                    <td>
                      {ps.map(p => (
                        <div key={p.visitPickupId} className="gecko-truckin-line">
                          <BookingLink orderNo={p.orderNo} />
                        </div>
                      ))}
                    </td>
                    <td>
                      {ps.map(p => <div key={p.visitPickupId} className="gecko-truckin-line"><Payment pickup={p} linkReceipts={rights.mayReadReceipts} /></div>)}
                    </td>
                    <td className="gecko-truckin-nowrap">{formatDateTime(inAt(v))}</td>
                    <td className="gecko-truckin-nowrap">
                      {wait === null ? <span className="gecko-cell-meta">—</span>
                        : <span className={`gecko-truckin-wait gecko-truckin-wait-${waitingTone(wait)}`}>{formatWait(wait)}</span>}
                    </td>
                    <td>
                      <span className={`gecko-badge gecko-badge-xs ${STATUS_BADGE[status]}`} title={why || undefined}>
                        {STATUS_LABEL[status]}
                      </span>
                    </td>
                    <td className="gecko-truckin-actions">
                      {toGateOut && <Link href={toGateOut} className="gecko-btn gecko-btn-primary gecko-btn-sm">Gate Out</Link>}
                      <div className="gecko-dropdown">
                        <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon"
                          aria-label={`Actions for ${v.truckPlate}`} aria-haspopup="menu" aria-expanded={menuFor === v.truckVisitId}
                          onClick={() => setMenuFor(m => (m === v.truckVisitId ? null : v.truckVisitId))}>
                          <Icon name="moreHorizontal" size={15} />
                        </button>
                        {menuFor === v.truckVisitId && <>
                          <div className="gecko-dropdown-backdrop" onClick={() => setMenuFor(null)} />
                          <div className="gecko-dropdown-menu gecko-dropdown-menu-right gecko-truckin-menu" role="menu">
                            <TruckInActions visit={v} rights={rights} waiting={status === 'WAITING'} layout="menu"
                              onView={() => setOpenId(v.truckVisitId)}
                              onDelete={() => setDeleting(v)} onDone={() => setMenuFor(null)} />
                          </div>
                        </>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {list.footer}
        </div>
      )}

      {open && (
        <TruckInDrawer visit={open} rights={rights} mayGateOut={mayGateOut} now={now}
          onClose={() => setOpenId(null)} onDelete={() => setDeleting(open)} />
      )}
      {deleting && (
        <CancelTruckInModal visit={deleting} mayReadReceipts={rights.mayReadReceipts}
          onClose={() => setDeleting(null)} onCancelled={cancelled} />
      )}
    </div>
  );
}

/** One pick-up's payment: the receipt (a link for a cashier), Credit, Waived, or —. */
function Payment({ pickup, linkReceipts }: { pickup: VisitPickup; linkReceipts: boolean }) {
  const pay = paymentOf(pickup);
  switch (pay.kind) {
    case 'cash':
      return linkReceipts
        ? <Link href={`/billing/receipts/${pay.receiptId}`} className="gecko-link gecko-text-mono">{pay.receiptNo}</Link>
        : <span className="gecko-text-mono">{pay.receiptNo}</span>;
    case 'credit': return <span className="gecko-truckin-chip">Credit</span>;
    case 'waived': return <span className="gecko-truckin-chip">Waived</span>;
    case 'other': return <span className="gecko-cell-meta">{pay.label}</span>;
    default: return <span className="gecko-cell-meta">—</span>;
  }
}

/** A truck's detail: who, what it came for, and the same actions as its row menu. */
function TruckInDrawer({ visit, rights, mayGateOut, now, onClose, onDelete }: {
  visit: TruckInVisit; rights: TruckInRights; mayGateOut: boolean; now: number; onClose: () => void; onDelete: () => void;
}) {
  const status = truckInStatus(visit);
  const wait = waitingMinutes(visit, now);
  return (
    <>
      <div className="gecko-drawer-scrim" onClick={onClose} />
      <aside className="gecko-drawer gecko-drawer-lg" role="dialog" aria-modal="true" aria-label="Truck-in">
        <div className="gecko-drawer-header">
          <div className="gecko-flex-1">
            <div className="gecko-drawer-title">{visit.truckPlate}{visit.trailerPlate ? ` · ${visit.trailerPlate}` : ''}</div>
            <div className="gecko-drawer-subtitle gecko-text-mono">{visit.visitNo}</div>
          </div>
          <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon" onClick={onClose} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="gecko-drawer-body gecko-stack gecko-stack-lg">
          <dl className="gecko-truckin-facts">
            <dt>Status</dt><dd><span className={`gecko-badge gecko-badge-xs ${STATUS_BADGE[status]}`}>{STATUS_LABEL[status]}</span></dd>
            <dt>Haulier</dt><dd>{visit.haulierName || visit.haulierCode || '—'}</dd>
            <dt>Driver</dt><dd>{visit.driverName || '—'}{visit.driverMobile ? ` · ${visit.driverMobile}` : ''}</dd>
            <dt>In at</dt><dd>{formatDateTime(inAt(visit))}</dd>
            <dt>{visit.gateOutAt ? 'Out at' : 'Waiting'}</dt>
            <dd>{visit.gateOutAt ? formatDateTime(visit.gateOutAt) : wait === null ? '—'
              : <span className={`gecko-truckin-wait gecko-truckin-wait-${waitingTone(wait)}`}>{formatWait(wait)}</span>}</dd>
          </dl>
          <section className="gecko-stack-sm">
            <div className="gecko-card-title">Boxes it came for</div>
            <table className="gecko-table">
              <thead><tr><th>Container</th><th>Booking</th><th>Payment</th><th>Status</th></tr></thead>
              <tbody>
                {pickupsOf(visit).map(p => (
                  <tr key={p.visitPickupId}>
                    <td>
                      <span className="gecko-text-mono">{p.containerNo ? formatContainerNo(p.containerNo) : 'yard chooses'}</span>
                      <div className="gecko-cell-meta">{p.equipmentTypeCode ?? ''}</div>
                    </td>
                    <td><BookingLink orderNo={p.orderNo} /></td>
                    <td><Payment pickup={p} linkReceipts={rights.mayReadReceipts} /></td>
                    <td>
                      <span className="gecko-cell-meta">{p.status.toLowerCase()}</span>
                      {p.cancelReason && <div className="gecko-cell-meta">{p.cancelReason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
        <div className="gecko-drawer-footer">
          {mayGateOut && status === 'WAITING' && (
            <Link href={gateOutPath(visit.truckVisitId)} className="gecko-btn gecko-btn-primary gecko-btn-sm">Gate Out</Link>
          )}
          <TruckInActions visit={visit} rights={rights} waiting={status === 'WAITING'} layout="buttons" onDelete={onDelete} />
        </div>
      </aside>
    </>
  );
}
