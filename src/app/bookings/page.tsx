"use client";
import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { PartyName } from '@/components/ui/PartyName';
import { TablePagination } from '@/components/ui/TablePagination';
import { TableSkeleton } from '@/components/ui/TableSkeleton';
import { useApiList } from '@/lib/api/use-api';
import { formatDate } from '@/lib/format';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { EmptyState } from '@/components/ui/EmptyState';
import { AccessPending } from '@/components/ui/AccessPending';
import { useSession } from '@/lib/auth/session';
import { useFacility } from '@/lib/api/facility';
import { RIGHTS } from '@/lib/auth/rights';

/**
 * LIVE against gecko_tos (booking.booking + vw_booking_progress), batch B.
 *
 * Two columns the mock merged are now separate: STATUS is what a person decided
 * (OPEN / CANCELLED / CLOSED); PROGRESS is derived — NOT_STARTED, IN_PROGRESS,
 * COMPLETED, or EXPIRED (an open release past its valid-to, on the depot's own
 * calendar). A "DRAFT" does not exist: a booking is created whole or not at all.
 *
 * What the mock had and the API does not, so it is gone rather than faked:
 *  - vessel name, ETD and CY cut-off per row — the booking POINTS at the call
 *    and copies nothing (D-2); the call ref + voyage link there instead.
 *  - "Full in" / "Loaded" counters — steps are done by the gate (Phase 5);
 *    what exists now is boxes assigned / completed of the quantity asked for.
 *  - bulk transfer / bulk cancel buttons and an Export button that only raised
 *    toasts (there is no export endpoint).
 *  - customer NAMES and commodity text — the booking stores party codes.
 */

interface BookingRow {
  bookingId: string;
  orderNo: string;
  branchId: string;
  branchCode: string | null;
  carrierRef: string | null;
  orderTypeCode: string;
  directionCode: string;
  lineCode: string;
  customerCode: string | null;
  /**
   * ASKED FOR 2026-10-08 (docs/BOOKING_REGISTER_CUSTOMER_FOR_API.md).
   * `BookingSummaryResponse` carries the code only, and a clerk does not read
   * 20241267 as a customer. Optional and nullable so the column falls back to
   * the code until the API answers it.
   */
  customerName?: string | null;
  vesselCallId: string | null;
  callRef: string | null;
  voyage: string | null;
  status: string;
  progress: string;
  qtyRequired: number;
  qtyAssigned: number;
  qtyCompleted: number;
  validTo: string | null;
  source: string;
  createdAt: string;
}

interface Branch { branchId: string; branchCode: string; displayName: string }

const PROGRESS: Record<string, { label: string; color: string; bg: string; hint: string }> = {
  NOT_STARTED: { label: 'Not started', color: 'var(--gecko-info-700)',       bg: 'var(--gecko-info-50)',    hint: 'No box has passed the gate yet' },
  IN_PROGRESS: { label: 'In progress', color: 'var(--gecko-primary-700)',    bg: 'var(--gecko-primary-50)', hint: 'At least one gate step done' },
  COMPLETED:   { label: 'Completed',   color: 'var(--gecko-success-700)',    bg: 'var(--gecko-success-50)', hint: 'Every box on it finished every required step' },
  EXPIRED:     { label: 'Expired',     color: 'var(--gecko-warning-700)',    bg: 'var(--gecko-warning-50)', hint: 'Open, but the release validity ended — the gate will refuse it' },
  CANCELLED:   { label: 'Cancelled',   color: 'var(--gecko-error-700)',     bg: 'var(--gecko-error-50)',  hint: 'Cancelled before any box moved' },
  CLOSED:      { label: 'Closed',      color: 'var(--gecko-text-secondary)', bg: 'var(--gecko-bg-subtle)',  hint: 'Closed by hand; open boxes were released' },
};
const progressOf = (p: string) => PROGRESS[p] ?? { label: p, color: 'var(--gecko-text-secondary)', bg: 'var(--gecko-bg-subtle)', hint: '' };

const fmtDate = formatDate;   // dd-MM-yyyy, the one date format in this app

function QtyBar({ required, assigned, completed }: { required: number; assigned: number; completed: number }) {
  const pctDone = required > 0 ? Math.min(100, (completed / required) * 100) : 0;
  const pctAssigned = required > 0 ? Math.min(100 - pctDone, (assigned / required) * 100) : 0;
  return (
    <div style={{ minWidth: 96 }} title={`${completed} completed · ${assigned} on the booking · ${required} asked for`}>
      <div style={{ display: 'flex', height: 6, borderRadius: 3, overflow: 'hidden', background: 'var(--gecko-bg-subtle)', border: '1px solid var(--gecko-border)' }}>
        <div style={{ width: `${pctDone}%`, background: 'var(--gecko-success-500)' }} />
        <div style={{ width: `${pctAssigned}%`, background: 'var(--gecko-primary-400)' }} />
      </div>
      <div className="gecko-cell-meta" style={{ marginTop: 3, fontFamily: 'var(--gecko-font-mono)' }}>
        {assigned + completed}/{required}{completed > 0 ? ` · ${completed} done` : ''}
      </div>
    </div>
  );
}

function ProgressBadge({ progress }: { progress: string }) {
  const p = progressOf(progress);
  return (
    <span title={p.hint} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700, color: p.color, background: p.bg, whiteSpace: 'nowrap' }}>
      {progress === 'EXPIRED' && <Icon name="clock" size={11} />}
      {p.label}
    </span>
  );
}

const EMPTY_FILTERS = { search: '', status: '', progress: '', orderTypeCode: '', lineCode: '', branchId: '' };

export default function BookingRegisterPage() {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [searchDraft, setSearchDraft] = useState('');


  // The API pages, not the browser. It used to ask for 200 rows and slice them
  // here, which is slow on a depot with thousands of bookings and quietly wrong
  // past row 200 — the pager said "1–10 of 200" when there were 2,617.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const path = useMemo(() => {
    // Page and PageSize are PascalCase on this endpoint; the filters are not.
    // The wrong casing is ignored silently and the clerk gets an unfiltered list.
    const params = new URLSearchParams({ Page: String(page), PageSize: String(pageSize) });
    for (const [k, v] of Object.entries(filters)) {
      if (!v) continue;
      params.set(k === 'search' ? 'Search' : k, v);
    }
    return `/api/tos/bookings?${params.toString()}`;
  }, [filters, page, pageSize]);

  const { data, error, loading, reload, totalCount } = useApiList<BookingRow>(path);
  const { data: branches } = useApiList<Branch>('/api/branches?pageSize=100');
  const rows = useMemo(() => data ?? [], [data]);

  /**
   * The KPI figures are COUNTS, not sums of what is on screen.
   *
   * They were counted from the loaded rows, which is one page: on page 2 of a
   * filtered list "Open bookings" would have read 7. Each is its own call
   * asking for a single row and reading `totalCount` — the cheapest question
   * the API can answer — and they load AFTER the grid, so the table never waits
   * on them.
   */
  const countPath = (extra: Record<string, string>) => {
    const p = new URLSearchParams({ Page: '1', PageSize: '1' });
    if (filters.branchId) p.set('branchId', filters.branchId);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return `/api/tos/bookings?${p.toString()}`;
  };
  const openCount = useApiList<BookingRow>(countPath({ status: 'OPEN' }));
  const inProgressCount = useApiList<BookingRow>(countPath({ progress: 'IN_PROGRESS' }));
  const expiredCount = useApiList<BookingRow>(countPath({ progress: 'EXPIRED' }));

  // Filter lists come from MASTER DATA. Built from the loaded rows they only
  // ever offered what happened to be on the current page, so filtering by a
  // line you could see was possible and by one you could not was not.
  const { data: orderTypeRows } = useApiList<{ orderTypeCode: string }>('/api/master/order-types?pageSize=200');
  const { data: lineRows } = useApiList<{ partyCode: string }>('/api/master/shipping-lines?pageSize=200');
  const orderTypes = useMemo(
    () => [...new Set((orderTypeRows ?? []).map(o => o.orderTypeCode))].sort(), [orderTypeRows]);
  const lines = useMemo(
    () => [...new Set((lineRows ?? []).map(l => l.partyCode))].sort(), [lineRows]);

  // A filter change asks a different question; page 7 of the old answer is not
  // part of it, and staying there shows an empty table that reads as "none".
  const setAndReset = (patch: Partial<typeof EMPTY_FILTERS>) => { setFilters(f => ({ ...f, ...patch })); setPage(1); };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const startRow = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const endRow = Math.min(page * pageSize, totalCount);

  // One right per button: New needs .create AND .save at this depot.
  const { can, canAt, permissionsReady } = useSession();
  const { branch } = useFacility();
  const mayView = can(RIGHTS.booking.view);
  const mayNew = canAt(RIGHTS.booking.create, branch?.branchId) && canAt(RIGHTS.booking.save, branch?.branchId);

  if (!mayView && !permissionsReady) return <AccessPending />;
  if (!mayView) {
    return (
      <div className="gecko-card">
        <EmptyState icon="lock" title="Not your screen"
          description={`Reading bookings needs ${RIGHTS.booking.view}. Ask a supervisor.`} />
      </div>
    );
  }

  return (
    <div className="gecko-stack">

      <div className="gecko-page-header">
        <div className="gecko-page-header-left">
          <div className="gecko-row">
            <h1 className="gecko-page-title">Booking Register</h1>
            <span className="gecko-count-badge">{loading && !data ? '…' : `${totalCount.toLocaleString()} bookings`}</span>
          </div>
          <p className="gecko-page-subtitle">
            Every order the depot has been asked to carry out — status is what a person decided, progress is what the gate has done.
          </p>
        </div>
        <div className="gecko-page-header-actions gecko-row">
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={reload}><Icon name="refreshCcw" size={14} /> Refresh</button>
          {mayNew && (
            <Link href="/bookings/new" className="gecko-btn gecko-btn-primary gecko-btn-sm gecko-inline-row" style={{ textDecoration: 'none' }}>
              <Icon name="plus" size={14} /> New Booking
            </Link>
          )}
        </div>
      </div>

      <ErrorBanner
        error={error}
        tone="warning"
        action={error?.status === 401 ? <Link href="/login" className="gecko-link">Sign in</Link> : undefined}
      />

      <div className="gecko-grid-3" style={{ gap: 10 }}>
        {[
          // Each is its own count call. "Boxes still to name" is gone: it summed
          // the loaded page, so it answered a different question on every page,
          // and there is no endpoint that counts it across the register.
          { label: 'Open bookings', value: openCount.totalCount, busy: openCount.loading, icon: 'clipboardList', color: 'var(--gecko-primary-600)' },
          { label: 'In progress', value: inProgressCount.totalCount, busy: inProgressCount.loading, icon: 'activity', color: 'var(--gecko-info-600)' },
          { label: 'Expired releases', value: expiredCount.totalCount, busy: expiredCount.loading, icon: 'clock', color: 'var(--gecko-warning-600)' },
        ].map(k => (
          <div key={k.label} className="gecko-card gecko-card-tight gecko-row gecko-stack-md">
            <Icon name={k.icon} size={18} style={{ color: k.color }} />
            <div>
              <div className="gecko-page-title" style={{ fontFamily: 'var(--gecko-font-mono)', lineHeight: 1 }}>
                {k.busy ? <span className="gecko-skeleton gecko-skeleton-kpi" /> : k.value}
              </div>
              <div className="gecko-stat-block-sub" style={{ marginTop: 2 }}>{k.label}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="gecko-row gecko-row-wrap" style={{ gap: 8 }}>
        <form className="gecko-row" style={{ gap: 6 }} onSubmit={e => { e.preventDefault(); setAndReset({ search: searchDraft.trim() }); }}>
          <input className="gecko-input gecko-input-sm" aria-label="Search bookings" style={{ width: 300 }}
            placeholder="Order no, carrier ref, customer ref or container no…"
            value={searchDraft} onChange={e => setSearchDraft(e.target.value)} />
          <button type="submit" className="gecko-btn gecko-btn-outline gecko-btn-sm"><Icon name="search" size={13} /> Search</button>
        </form>
        <select className="gecko-input gecko-input-sm" aria-label="Progress" value={filters.progress} onChange={e => setAndReset({ progress: e.target.value })} style={{ width: 150 }}>
          <option value="">All progress</option>
          {Object.entries(PROGRESS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select className="gecko-input gecko-input-sm" aria-label="Status" value={filters.status} onChange={e => setAndReset({ status: e.target.value })} style={{ width: 130 }}>
          <option value="">All statuses</option>
          <option value="OPEN">Open</option>
          <option value="CANCELLED">Cancelled</option>
          <option value="CLOSED">Closed</option>
        </select>
        <select className="gecko-input gecko-input-sm" aria-label="Depot" value={filters.branchId} onChange={e => setAndReset({ branchId: e.target.value })} style={{ width: 150 }}>
          <option value="">All depots</option>
          {(branches ?? []).map(b => <option key={b.branchId} value={b.branchId}>{b.branchCode}</option>)}
        </select>
        <select className="gecko-input gecko-input-sm" aria-label="Order type" value={filters.orderTypeCode} onChange={e => setAndReset({ orderTypeCode: e.target.value })} style={{ width: 170 }}>
          <option value="">All order types</option>
          {(filters.orderTypeCode && !orderTypes.includes(filters.orderTypeCode) ? [filters.orderTypeCode, ...orderTypes] : orderTypes).map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        <select className="gecko-input gecko-input-sm" aria-label="Line" value={filters.lineCode} onChange={e => setAndReset({ lineCode: e.target.value })} style={{ width: 110 }}>
          <option value="">All lines</option>
          {(filters.lineCode && !lines.includes(filters.lineCode) ? [filters.lineCode, ...lines] : lines).map(l => <option key={l} value={l}>{l}</option>)}
        </select>
        {Object.values(filters).some(Boolean) && (
          <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={() => { setFilters(EMPTY_FILTERS); setSearchDraft(''); }}>
            <Icon name="x" size={13} /> Clear
          </button>
        )}
      </div>

      <div className="gecko-table-card">
        <table className="gecko-table">
          <thead>
            <tr>
              <th>Carrier Ref / Order No</th>
              <th>Order Type</th>
              <th>Line</th>
              <th>Customer</th>
              <th>Vessel call</th>
              <th>Boxes</th>
              <th>Valid to</th>
              <th>Progress</th>
              <th>Source</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {/* `loading` alone, not `loading && !data`: a SEARCH re-fetches with
                the old rows still in hand, and leaving them on screen made the
                register look like it had answered already. */}
            {loading ? (
              <TableSkeleton columns={10} />
            ) : rows.length === 0 ? (
              <tr><td colSpan={10} style={{ textAlign: 'center', padding: 28, color: 'var(--gecko-text-secondary)' }}>No bookings match these filters.</td></tr>
            ) : rows.map(b => (
              <tr key={b.bookingId} style={{ opacity: b.status === 'CANCELLED' ? 0.6 : 1 }}>
                {/* THE CARRIER REF LEADS (owner, 2026-10-08): it is the number
                    the agent and the driver quote. Gecko's order number is how
                    the booking is filed, so it sits underneath in small type.
                    A booking with no carrier ref puts the order number back on
                    top rather than leading with a dash. */}
                <td>
                  <Link href={`/bookings/${b.bookingId}`} className="gecko-id-link">
                    {b.carrierRef ?? b.orderNo}
                  </Link>
                  <div className="gecko-cell-meta">
                    {b.carrierRef ? b.orderNo : ''}{b.branchCode ? `${b.carrierRef ? ' · ' : ''}${b.branchCode}` : ''}
                  </div>
                </td>
                <td>
                  <div style={{ fontFamily: 'var(--gecko-font-mono)', fontWeight: 600 }}>{b.orderTypeCode}</div>
                  <div className="gecko-cell-meta">{b.directionCode}</div>
                </td>
                <td><PartyName code={b.lineCode} resolve /></td>
                {/* The name is what a clerk recognises; the code is filing. The
                    read sends the customer's name; the line's is looked up. */}
                <td><PartyName code={b.customerCode} name={b.customerName} resolve /></td>
                <td>
                  {b.vesselCallId
                    ? <Link href={`/masters/vessels/schedule/${b.vesselCallId}`} className="gecko-id-link">{b.callRef}</Link>
                    : <span className="gecko-cell-meta">—</span>}
                  {b.voyage && <div className="gecko-cell-meta">voyage {b.voyage}</div>}
                </td>
                <td><QtyBar required={b.qtyRequired} assigned={b.qtyAssigned} completed={b.qtyCompleted} /></td>
                <td style={{ whiteSpace: 'nowrap', color: b.progress === 'EXPIRED' ? 'var(--gecko-warning-700)' : undefined }}>{fmtDate(b.validTo)}</td>
                <td><ProgressBadge progress={b.progress} /></td>
                <td><span className="gecko-badge gecko-badge-xs gecko-badge-gray">{b.source}</span></td>
                <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(b.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {/* Each change here is a new API call, not a local slice. */}
        <TablePagination page={page} pageSize={pageSize} totalItems={totalCount} totalPages={totalPages}
          startRow={startRow} endRow={endRow}
          onPageChange={setPage}
          onPageSizeChange={n => { setPageSize(n); setPage(1); }}
          pageSizeOptions={[25, 50, 100]}
          noun="bookings" loading={loading} />
      </div>
      {totalCount > rows.length && (
        <div className="gecko-cell-meta">Showing the newest {rows.length} of {totalCount}; narrow the filters to see the rest.</div>
      )}
    </div>
  );
}
