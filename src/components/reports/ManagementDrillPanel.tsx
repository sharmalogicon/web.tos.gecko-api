"use client";
import React, { useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { useApi } from '@/lib/api/use-api';
import {
  formatDate, formatMeasure, withBranch, type Criteria, type MgmtDrill, type MgmtDrillLink, type MgmtReport,
} from '@/lib/api/management-reports';
import { runProblem } from './ManagementCriteriaDrawer';

const PAGE_SIZE = 100;
/** The column a MOVE row's `bookingId` links from. */
const BOOKING_KEYS = new Set(['orderNo', 'bookingNo', 'booking', 'carrierRef']);

/** What to drill into: the row's key, or a span of days with no key. */
export interface DrillTarget {
  title: string;
  criteria: Criteria;
  groupKey?: string;
}

/**
 * THE MOVES, VISITS OR STAYS BEHIND ONE FIGURE.
 *
 * Same criteria as the report, plus the row's `groupKey` (sent as it is —
 * `__NONE__` is the API's "(not recorded)"), or a RANGE of one bucket's days
 * with nothing to compare. The columns are the API's, so a new report drills
 * here without a change.
 */
export function ManagementDrillPanel({ report, branchId, target, onClose }: {
  report: MgmtReport; branchId: string; target: DrillTarget; onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const path = report.links && branchId
    ? withBranch(report.links.rows, branchId, target.criteria, { groupKey: target.groupKey, page, pageSize: PAGE_SIZE })
    : null;
  const drill = useApi<MgmtDrill>(path);
  const d = drill.data;
  const pages = d ? Math.max(1, Math.ceil(d.total / (d.pageSize || PAGE_SIZE))) : 1;

  return (
    <>
      <div className="gecko-drawer-scrim" onClick={onClose} />
      <aside className="gecko-drawer gecko-mgmt-drill" aria-label={`Behind ${target.title}`}>
        <div className="gecko-drawer-header">
          <div>
            <div className="gecko-drawer-title">{target.title}</div>
            <div className="gecko-drawer-subtitle">
              {d ? `${d.total.toLocaleString('en-US')} ${noun(d.kind, d.total)}` : 'Loading…'}
              {target.criteria.dateFrom && ` · ${target.criteria.dateFrom} – ${target.criteria.dateTo}`}
            </div>
          </div>
          <button onClick={onClose} className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon" aria-label="Close">
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="gecko-drawer-body">
          {drill.error && <ErrorBanner error={runProblem(drill.error)} />}
          {drill.loading && !d && <div className="gecko-skeleton gecko-mgmt-drill-skeleton" />}
          {d && (
            <div className="gecko-table-wrapper">
              <table className="gecko-table gecko-table-compact">
                <thead>
                  <tr>{d.columns.map(c => <th key={c.key} className={numeric(c.kind) ? 'gecko-num' : undefined}>{c.label}</th>)}</tr>
                </thead>
                <tbody>
                  {d.rows.map((row, i) => (
                    <tr key={i}>
                      {d.columns.map((c, ci) => (
                        <td key={c.key} className={numeric(c.kind) ? 'gecko-num' : undefined}>
                          {ci === 0
                            ? <RowLink link={row.link} row={row}>{cell(row[c.key], c.kind)}</RowLink>
                            : BOOKING_KEYS.has(c.key) && typeof row.bookingId === 'string' && row.bookingId
                              ? <Link href={`/bookings/${encodeURIComponent(row.bookingId)}`} className="gecko-link">{cell(row[c.key], c.kind)}</Link>
                              : cell(row[c.key], c.kind)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {d.rows.length === 0 && (
                    <tr><td colSpan={d.columns.length || 1} className="gecko-cell-meta">Nothing behind this figure.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {d && pages > 1 && (
          <div className="gecko-drawer-footer">
            <span className="gecko-cell-meta gecko-flex-1">Page {page} of {pages}</span>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
              <Icon name="chevronLeft" size={13} /> Previous
            </button>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>
              Next <Icon name="chevronRight" size={13} />
            </button>
          </div>
        )}
      </aside>
    </>
  );
}

/** What the drill's rows are, by its `kind`: one, many. A kind not listed reads "rows". */
const NOUNS: Record<string, [string, string]> = {
  MOVE: ['move', 'moves'],
  VISIT: ['truck visit', 'truck visits'],
  STAY: ['stay', 'stays'],
  REEFER_STAY: ['reefer stay', 'reefer stays'],
  BOOKING: ['booking', 'bookings'],
  CHARGE: ['charge line', 'charge lines'],
  INVOICE: ['invoice', 'invoices'],
  ADJUSTMENT: ['adjustment', 'adjustments'],
  CUSTOMER: ['customer', 'customers'],
  EXCEPTION: ['exception', 'exceptions'],
  ACTIVITY: ['activity', 'activities'],
  WORK: ['job', 'jobs'],
};

const noun = (kind: string, n: number) => {
  const [one, many] = NOUNS[kind] ?? ['row', 'rows'];
  return n === 1 ? one : many;
};

const numeric = (kind: string) =>
  ['NUMBER', 'COUNT', 'TEU', 'DECIMAL', 'MINUTES', 'DAYS', 'PERCENT', 'MONEY', 'HOURS'].includes(kind);

function cell(v: unknown, kind: string): React.ReactNode {
  if (v === null || v === undefined || v === '') return '–';
  if (kind === 'DATETIME' && typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
  }
  if (kind === 'DATE' && (typeof v === 'string' || typeof v === 'number')) return formatDate(v);
  if (typeof v === 'number' && (kind === 'MONEY' || kind === 'HOURS')) return formatMeasure(v, kind);
  if (typeof v === 'number') return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return String(v);
}

/**
 * The row opens what it is about, where Gecko has a page for it:
 *
 *   EIR              the EIR detail — In or Out by the row's direction where it
 *                    says; the two routes are the same view
 *   BOOKING          the booking
 *   RECEIPT          the cash receipt
 *   INVOICE          the credit invoice
 *   CONTAINER_VISIT  the box's story (unit inquiry), by the row's container
 *                    number: the story is per box, not per visit
 *   TRUCK_VISIT      Gecko has no truck-visit page yet: not a link
 *
 * A type this does not know, or a row with no `link` (MR-C02's customer
 * summaries), is shown without one.
 */
export function drillHref(link: MgmtDrillLink | null | undefined, row: Record<string, unknown>): string | null {
  if (!link?.id) return null;
  const id = encodeURIComponent(link.id);
  switch (link.type) {
    case 'EIR': return `/gate/${String(row.direction ?? '').toUpperCase() === 'OUT' ? 'eir-out' : 'eir-in'}/${id}`;
    case 'BOOKING': return `/bookings/${id}`;
    case 'RECEIPT': return `/billing/receipts/${id}`;
    case 'INVOICE': return `/billing/invoices/${id}`;
    case 'CONTAINER_VISIT':
      return typeof row.containerNo === 'string' && row.containerNo
        ? `/units/unit-inquiry?no=${encodeURIComponent(row.containerNo)}` : null;
    default: return null;
  }
}

function RowLink({ link, row, children }: { link?: MgmtDrillLink | null; row: Record<string, unknown>; children: React.ReactNode }) {
  const href = drillHref(link, row);
  return href ? <Link href={href} className="gecko-link">{children}</Link> : <>{children}</>;
}
