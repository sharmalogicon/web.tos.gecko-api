"use client";
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { apiGet } from '@/lib/api/client';
import { ApiError } from '@/lib/api/problem';
import type { GateDirection } from '@/lib/api/tos';

/**
 * The Booking / B-L No — the first thing a gate clerk keys.
 *
 * On the desktop this is the centre of the screen: the clerk reads the B/L off
 * the driver's paperwork, types it, and the whole trip block fills from the
 * booking (`LoadBookingDetails`, GateIn.cs line 668). The container number is a
 * RESULT of choosing the booking's line, not the way in. Box first, booking
 * inferred, is how a clerk gates a box against the wrong order.
 *
 * It asks `/api/tos/gate/bookable-boxes`, which answers the clerk's actual
 * question — "what can go OUT today, matching this reference?" — as ONE ROW PER
 * BOX. That matters because one B/L carries many containers: on the desktop
 * search the same B/L appears once per box. A list of bookings would make the
 * clerk pick twice.
 *
 * `Search` takes SEVERAL WORDS, in any order (API 2026-12-23). Every word must
 * be found in part of the container no., B/L, sub B/L, order no., customer ref,
 * vessel, voyage, customer (English or Thai) or size — so "SG4400 2253" is that
 * box on that B/L, on a B/L of hundreds. Container matches come first. The text
 * goes as typed, spaces and all. The server filters by direction too, so a
 * pick-up never offers a box waiting to come in.
 */

export interface BookableBox {
  bookingContainerId: string;
  bookingId: string;
  orderNo: string;
  carrierRef: string | null;
  bookingTypeCode: string;
  orderTypeCode: string;
  lineCode: string;
  agentCode: string | null;
  customerCode: string | null;
  /** Each may be null: shown on the second line, left out when absent. */
  customerName?: string | null;
  vesselName?: string | null;
  voyage?: string | null;
  subBlNo?: string | null;
  customerRef?: string | null;
  containerNo: string | null;
  equipmentTypeCode: string | null;
  nextStep: {
    movementPlanId: string;
    sequenceNo: number;
    movementCode: string;
    direction: GateDirection;
    fullEmpty: 'FULL' | 'EMPTY';
  } | null;
}

/** The API counts at most this many matches; at the cap the true number is "more". */
const BOOKABLE_COUNT_CAP = 500;

export function BookingPicker({ branchId, value, direction, exclude, disabled, error, onPick, onClear }: {
  branchId: string;
  /** The chosen box's B/L, or the order number when it has none. */
  value: string;
  direction: GateDirection;
  /** Boxes already on this truck — the same box must not go on twice. */
  exclude: string[];
  disabled?: boolean;
  error?: string;
  onPick: (box: BookableBox) => void;
  onClear: () => void;
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<BookableBox[]>([]);
  /** How many matched in all; the API counts at most BOOKABLE_COUNT_CAP. */
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  // What matters to the search is the CONTENT of the exclusion list, not the
  // array identity — it is rebuilt on every render of the page above.
  const excluded = exclude.join(',');

  useEffect(() => {
    if (!open) return;
    const q = text.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setBusy(true);
      const params = new URLSearchParams({ branchId, direction, Search: q, pageSize: '25' });
      for (const id of excluded.split(',').filter(Boolean)) {
        params.append('excludeBookingContainerIds', id);
      }
      apiGet<{ items: BookableBox[]; totalCount?: number }>(`/api/tos/gate/bookable-boxes?${params}`)
        .then(page => {
          if (cancelled) return;
          setRows(page.items ?? []);
          setTotal(page.totalCount ?? page.items?.length ?? 0);
          setFailure(null);
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          setRows([]);
          setTotal(0);
          setFailure(e instanceof ApiError ? e.message : 'Could not search bookings.');
        })
        .finally(() => { if (!cancelled) setBusy(false); });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [text, open, branchId, direction, excluded]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  if (value && !open) {
    return (
      <div className="gecko-row gecko-gap-1">
        <span className="gecko-readonly-value gecko-flex-1 gecko-text-mono">{value}</span>
        {!disabled && (
          <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon"
            aria-label="Choose a different booking" onClick={() => { onClear(); setOpen(true); }}>
            <Icon name="x" size={13} />
          </button>
        )}
        {error && <div className="gecko-field-error">{error}</div>}
      </div>
    );
  }

  const tooShort = text.trim().length < 2;
  const words = text.trim().toUpperCase().split(/\s+/).filter(Boolean);
  /** A sub B/L or customer ref earns its place only when the clerk typed part of it. */
  const typedIn = (v: string | null | undefined) =>
    !!v && words.some(w => v.toUpperCase().includes(w));

  return (
    <div ref={wrap} className="gecko-booking-picker">
      <input
        className={`gecko-input gecko-text-mono${error ? ' gecko-input-error' : ''}`}
        value={text}
        disabled={disabled}
        placeholder="B/L, container, vessel, customer…"
        aria-label="Search by B/L, container, vessel or customer"
        onFocus={() => setOpen(true)}
        onChange={e => { setText(e.target.value.toUpperCase()); setOpen(true); }} />

      {open && !disabled && (
        <div className="gecko-card gecko-booking-drop" role="listbox">
          {tooShort && (
            <div className="gecko-cell-meta gecko-booking-drop-note">
              Type part of the container, B/L, vessel or customer. Several words narrow the list.
            </div>
          )}
          {busy && <div className="gecko-cell-meta gecko-booking-drop-note">Searching…</div>}
          {failure && <div className="gecko-field-error gecko-booking-drop-note">{failure}</div>}
          {!busy && !failure && !tooShort && rows.length === 0 && (
            <div className="gecko-cell-meta gecko-booking-drop-note">
              Nothing matching is waiting to go {direction === 'IN' ? 'in' : 'out'}.
            </div>
          )}
          {!tooShort && rows.map(r => {
            const ship = [r.vesselName, r.voyage].filter(Boolean).join(' ');
            const second = [
              r.carrierRef || r.orderNo,
              r.orderTypeCode,
              ship,
              r.customerName,
              typedIn(r.subBlNo) ? `Sub B/L ${r.subBlNo}` : null,
              typedIn(r.customerRef) ? `Ref ${r.customerRef}` : null,
            ].filter((s): s is string => !!s);
            return (
              <button key={r.bookingContainerId} type="button" role="option" aria-selected={false}
                className="gecko-booking-row gecko-booking-row-two"
                onClick={() => { onPick(r); setOpen(false); setText(''); }}>
                <span className="gecko-booking-line1">
                  <span className="gecko-text-mono gecko-booking-row-ref">{r.containerNo || '(no box yet)'}</span>
                  <span className="gecko-cell-meta">{r.equipmentTypeCode}</span>
                  <span className="gecko-cell-meta gecko-booking-row-step">
                    {r.nextStep?.movementCode} · {r.nextStep?.fullEmpty}
                  </span>
                </span>
                <span className="gecko-cell-meta gecko-booking-line2">{second.join(' · ')}</span>
              </button>
            );
          })}
          {!tooShort && !busy && !failure && total > rows.length && (
            <div className="gecko-cell-meta gecko-booking-drop-note gecko-booking-more" role="status">
              Showing {rows.length} of {total >= BOOKABLE_COUNT_CAP ? `${BOOKABLE_COUNT_CAP}+` : total}.
              {' '}Type part of the container no.
            </div>
          )}
        </div>
      )}
      {error && <div className="gecko-field-error">{error}</div>}
    </div>
  );
}
