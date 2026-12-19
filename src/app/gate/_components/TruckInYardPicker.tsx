"use client";
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { PartyName } from '@/components/ui/PartyName';
import { apiGet } from '@/lib/api/client';
import { ApiError } from '@/lib/api/problem';
import type { Paged } from '@/lib/api/use-api';
import { formatDateTime } from '@/lib/format';
import { LONG_WAIT_MINUTES, formatWait } from '../truck-in-register/_components/truck-in';

/**
 * The trucks waiting to gate out — a gate-out's way in.
 *
 * A gate-out does not start with a container: it starts with a truck that is
 * already inside and wants to leave. Vector searches `TRUCKSINYARD`
 * (`btnSearchTruck_Click`, GateOut.cs line 371) and the clerk picks one, which
 * then fills the truck block and names the visit the move belongs to.
 *
 * `pickup=WAITING` is that list, the same one the Truck-IN register's Waiting
 * tab shows: still in, with a box to collect (owner 2026-12-19). It used to be
 * the newest 25 of `openOnly=true`, which is mostly drop-offs nobody checks
 * out, so all but a few of the waiting trucks were missing.
 *
 * Everything about the truck — plate, haulier, category — is read off the visit
 * from then on, because it was recorded when the truck came in and a clerk
 * retyping it at the exit is how one arrival becomes two trucks.
 */

/** The API's largest page. More trucks than this are read page by page. */
const PAGE_SIZE = 200;

/** What the server answered, and for which search. `at` is when, for the waiting times. */
interface WaitingList { q: string; rows: OpenVisit[]; total: number; at: number }

const minutesWaited = (v: OpenVisit, now: number): number | null => {
  const at = Date.parse(v.gateInAt ?? v.arrivedAt ?? '');
  return Number.isNaN(at) ? null : Math.max(0, Math.floor((now - at) / 60_000));
};

/**
 * A box this truck is here to COLLECT. PLANNED is the one that still stands —
 * the others were released or cancelled.
 */
export interface VisitPickup {
  visitPickupId: string;
  bookingContainerId: string | null;
  orderNo: string | null;
  containerNo: string | null;
  equipmentTypeCode: string | null;
  status: string;
}

export interface OpenVisit {
  truckVisitId: string;
  visitNo: string;
  truckPlate: string;
  trailerPlate: string | null;
  haulierCode: string | null;
  driverName: string | null;
  driverMobile: string | null;
  truckCategoryCode: string | null;
  status: string;
  pickupDropoffMode: string | null;
  arrivedAt: string | null;
  gateInAt: string | null;
  /** Always answered by /gate/visits; this screen simply never read it. */
  pickups?: VisitPickup[] | null;
}

export function TruckInYardPicker({ branchId, value, disabled, error, onPick, onClear }: {
  branchId: string;
  /** The chosen truck's plate, or '' when none. */
  value: string;
  disabled?: boolean;
  error?: string;
  onPick: (visit: OpenVisit) => void;
  onClear: () => void;
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<WaitingList | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The row the arrow keys are on; -1 = none, so Enter picks nothing by accident. */
  const [active, setActive] = useState(-1);
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();
  const rows = list?.rows ?? [];

  /** Closing forgets the answer: the next opening must not flash a truck that has since left. */
  const close = useCallback(() => {
    setOpen(false);
    setList(null);
    setFailure(null);
    setActive(-1);
  }, []);

  // Lists on click with no typing: the clerk is often looking at the truck
  // rather than at a number they could type.
  //
  // THE SEARCH IS THE SERVER'S (API 2026-10-08): it matches the plate, the visit
  // number, and the container and order numbers of PLANNED pick-ups.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const q = text.trim();
    const load = async () => {
      setBusy(true);
      setFailure(null);
      const found = new Map<string, OpenVisit>();
      try {
        for (let page = 1; ; page++) {
          const params = new URLSearchParams({
            branchId, pickup: 'WAITING', page: String(page), pageSize: String(PAGE_SIZE),
          });
          if (q) params.set('search', q);
          const answer = await apiGet<Paged<OpenVisit>>(`/api/tos/gate/visits?${params}`);
          if (cancelled) return;
          const items = answer.items ?? [];
          // By id: a truck arriving between two pages pushes a row onto the next one.
          items.forEach(v => found.set(v.truckVisitId, v));
          if (page === 1) setActive(-1);
          setList({ q, rows: [...found.values()], total: answer.totalCount, at: Date.now() });
          if (items.length === 0 || page * PAGE_SIZE >= answer.totalCount) break;
        }
      } catch (e) {
        if (cancelled) return;
        // A later page failing keeps the trucks already listed.
        if (found.size === 0) setList(null);
        setFailure(found.size > 0 ? 'Not every waiting truck could be listed. Search for the one you need.'
          : e instanceof ApiError ? e.message : 'Could not list the waiting trucks.');
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    const timer = setTimeout(() => void load(), q ? 250 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [text, open, branchId]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [close, open]);

  const rowId = (i: number) => `${listId}-${i}`;
  useEffect(() => {
    if (active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);

  const choose = (v: OpenVisit) => { onPick(v); close(); setText(''); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      if (rows.length === 0) return;
      setActive(i => (e.key === 'ArrowDown' ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)));
    } else if (e.key === 'Enter' && open && rows[active]) {
      e.preventDefault();
      choose(rows[active]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab' && open) {
      close();
    }
  };

  if (value && !open) {
    return (
      <div className="gecko-row gecko-gap-1">
        <span className="gecko-readonly-value gecko-flex-1 gecko-text-mono">{value}</span>
        {!disabled && (
          <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon"
            aria-label="Choose a different truck" onClick={() => { onClear(); setOpen(true); }}>
            <Icon name="x" size={13} />
          </button>
        )}
        {error && <div className="gecko-field-error">{error}</div>}
      </div>
    );
  }

  return (
    <div ref={wrap} className="gecko-booking-picker">
      {/* Mounted already open = "choose a different truck": the keys go straight to the list. */}
      <input
        className={`gecko-input gecko-text-mono${error ? ' gecko-input-error' : ''}`}
        value={text}
        disabled={disabled}
        placeholder="Registration no."
        aria-label="Truck registration number"
        role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={open && rows[active] ? rowId(active) : undefined}
        autoComplete="off"
        autoFocus={open}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
        onChange={e => { setText(e.target.value.toUpperCase()); setOpen(true); }} />

      {open && !disabled && (
        <div className="gecko-card gecko-booking-drop gecko-truck-drop">
          {list && list.total > 0 ? (
            <div className="gecko-truck-drop-head">
              {list.q
                ? `${list.total} waiting truck${list.total === 1 ? '' : 's'} matching “${list.q}”`
                : `${list.total} truck${list.total === 1 ? '' : 's'} waiting to gate out`}
              {busy && <span className="gecko-cell-meta"> · Looking…</span>}
            </div>
          ) : busy || (!list && !failure) ? (
            <div className="gecko-cell-meta gecko-booking-drop-note">Looking…</div>
          ) : list && !failure ? (
            <div className="gecko-cell-meta gecko-booking-drop-note">
              {list.q ? `No waiting truck matches “${list.q}”.` : 'No truck is waiting to gate out.'}
            </div>
          ) : null}
          {failure && <div className="gecko-field-error gecko-booking-drop-note">{failure}</div>}
          {list && rows.length > 0 && (
            <div id={listId} role="listbox" aria-label="Trucks waiting to gate out" className="gecko-truck-drop-list">
              {rows.map((v, i) => {
                const waited = minutesWaited(v, list.at);
                return (
                  <button key={v.truckVisitId} id={rowId(i)} type="button" role="option" tabIndex={-1}
                    aria-selected={i === active}
                    className={`gecko-booking-row${i === active ? ' gecko-truck-row-active' : ''}`}
                    onClick={() => choose(v)}>
                    <span className="gecko-text-mono gecko-booking-row-ref">{v.truckPlate}</span>
                    <span className="gecko-text-mono gecko-truck-row-visit">{v.visitNo}</span>
                    <span className="gecko-cell-meta gecko-flex-1 gecko-min-w-0 gecko-booking-row-bl">
                      {v.haulierCode ? <PartyName code={v.haulierCode} resolve inline /> : null}
                    </span>
                    <span className="gecko-cell-meta gecko-truck-row-boxes">
                      {(v.pickups ?? []).filter(p => p.status === 'PLANNED')
                        .map(p => p.containerNo || p.equipmentTypeCode || '—').join(', ')}
                    </span>
                    <span className="gecko-cell-meta gecko-booking-row-step">
                      in {formatDateTime(v.gateInAt ?? v.arrivedAt)}
                    </span>
                    {waited !== null && (
                      <span className={`gecko-truck-row-wait gecko-truckin-wait gecko-truckin-wait-${waited >= LONG_WAIT_MINUTES ? 'long' : 'ok'}`}>
                        {formatWait(waited)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      {error && <div className="gecko-field-error">{error}</div>}
    </div>
  );
}
