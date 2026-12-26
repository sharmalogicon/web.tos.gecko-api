"use client";

/**
 * AD-HOC CHARGES — every VAS line whose price a clerk keyed on the booking
 * statement (open-price charge codes), live against GET /api/revenue/charges/adhoc.
 *
 * It is the audit of keyed prices: who keyed what, on which booking, and why.
 * A line keyed outside the charge code's limits was keyed by a supervisor and is
 * marked. Cancelled lines are listed but greyed, and the total leaves them out.
 */

import React, { useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { useApi, useApiList } from '@/lib/api/use-api';
import { saveBlob } from '@/lib/api/client';
import { amount, CHARGE_STATUS, type ChargeStatus } from '@/lib/api/charges';
import { useSession } from '@/lib/auth/session';
import { RIGHTS } from '@/lib/auth/rights';
import { AccessPending } from '@/components/ui/AccessPending';
import { formatContainerNo, formatDateTime } from '@/lib/api/tos';
import { presetRange, toCsv } from '@/lib/api/reports';
import {
  ADHOC_CHARGES_PERMISSION, adhocChargesPath, type AdhocChargeReport,
} from '@/lib/api/adhoc-charges';
import { ReportKpi, ReportParams, type Depot } from '../_components/ReportParams';

const CURRENCY = 'THB';
const TERM: Record<string, string> = { CASH: 'Cash', CREDIT: 'Credit' };

export default function AdhocChargesReportPage() {
  const { branchesFor, can, canAt, permissionsReady } = useSession();
  const [picked, setPicked] = useState('');
  const [range, setRange] = useState(() => presetRange('thisMonth'));

  const { data: branchRows } = useApiList<Depot>('/api/branches?pageSize=100');
  const mine = new Set(branchesFor(ADHOC_CHARGES_PERMISSION));
  const depots = (branchRows ?? []).filter(b => mine.size === 0 || mine.has(b.branchId));
  const branchId = picked || depots[0]?.branchId || '';
  const depot = depots.find(d => d.branchId === branchId);

  // One right per button (src/lib/auth/rights.ts). Both are screen only: the
  // API reads the report on revenue.charge.view.
  const mayView = can(RIGHTS.adhoc.view);
  const mayExport = canAt(RIGHTS.adhoc.export, branchId);

  const report = useApi<AdhocChargeReport>(branchId && mayView ? adhocChargesPath(branchId, range.from, range.to) : null);
  const r = report.data;
  const rows = r?.rows ?? [];
  const m = (v: number) => amount(v, CURRENCY);

  const exportRows = () => {
    const csv = toCsv(
      ['Keyed at', 'Keyed by', 'Order no', 'Container', 'Move', 'Customer', 'Charge', 'Charge name', 'Term',
        'Qty', 'Price (before VAT)', 'Before VAT', 'VAT', 'Total incl. VAT', 'Status', 'Outside limits', 'Reason'],
      rows.map(x => [formatDateTime(x.keyedAt), x.keyedByName, x.orderNo, x.containerNo, x.movementCode, x.payerCode,
        x.chargeCode, x.chargeName, x.paymentTermCode, x.quantity, x.unitRate, x.amount, x.taxAmount, x.total,
        x.status, x.outsideLimits ? 'yes' : '', x.reason]));
    // A byte-order mark, so Excel reads Thai names and reasons as UTF-8.
    saveBlob(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }),
      `adhoc-charges-${depot?.branchCode ?? 'depot'}-${range.from}-${range.to}.csv`);
  };

  if (!mayView && !permissionsReady) return <AccessPending />;
  if (!mayView) {
    return <div className="gecko-card gecko-card-padded gecko-dash-placeholder">
      You do not have permission to view the ad-hoc charges report.
    </div>;
  }

  return (
    <div className="gecko-container gecko-stack gecko-stack-xl gecko-report-page">
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <div className="gecko-row gecko-row-baseline gecko-stack-md">
            <h1 className="gecko-page-title">Ad-hoc Charges</h1>
            <span className="gecko-badge gecko-badge-success">LIVE</span>
          </div>
          <p className="gecko-page-subtitle gecko-mt-1">
            Every VAS whose price was keyed on the booking statement — who keyed it, on which booking, and what the service was.
          </p>
        </div>
        <div className="gecko-toolbar">
          {mayExport && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={exportRows} disabled={rows.length === 0}>
              <Icon name="download" size={14} /> Export to Excel
            </button>
          )}
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => report.reload()}>
            <Icon name="refreshCcw" size={14} /> Refresh
          </button>
        </div>
      </div>

      <ReportParams depots={depots} branchId={branchId} onBranch={setPicked}
                    from={range.from} to={range.to} onRange={(from, to) => setRange({ from, to })} />

      <ErrorBanner error={report.error} />

      <div className="gecko-grid-3">
        <ReportKpi label="Lines" value={r?.lines.toLocaleString()} tone="primary" />
        <ReportKpi label="Total incl. VAT" value={r ? m(r.total) : undefined} sub="cancelled lines not counted" tone="success" />
        <ReportKpi label="Outside limits" value={r?.outsideLimits.toLocaleString()} sub="keyed by a supervisor"
                   tone={r && r.outsideLimits > 0 ? 'warning' : 'neutral'} />
      </div>

      <div className="gecko-table-wrapper">
        <table className="gecko-table gecko-table-compact">
          <thead>
            <tr>
              <th>Keyed at</th><th>Keyed by</th><th>Order no</th><th>Container</th><th>Customer</th><th>Charge</th><th>Term</th>
              <th className="gecko-num">Qty</th><th className="gecko-num">Price (before VAT)</th><th className="gecko-num">Total incl. VAT</th>
              <th>Status</th><th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {!report.loading && rows.length === 0 && (
              <tr><td colSpan={12} className="gecko-cell-meta gecko-adhoc-empty">No keyed prices in this range.</td></tr>
            )}
            {rows.map(x => {
              const st = CHARGE_STATUS[x.status as ChargeStatus];
              const cancelled = x.status === 'CANCELLED';
              return (
                <tr key={x.chargeId}
                    className={cancelled ? 'gecko-adhoc-row-cancelled' : x.outsideLimits ? 'gecko-adhoc-row-outside' : undefined}>
                  <td className="gecko-adhoc-when">{formatDateTime(x.keyedAt)}</td>
                  <td>{x.keyedByName ?? '—'}</td>
                  <td>
                    {x.orderNo
                      ? <Link href={`/billing/statement?orderNo=${encodeURIComponent(x.orderNo)}`} className="gecko-link gecko-mono">{x.orderNo}</Link>
                      : '—'}
                  </td>
                  <td>
                    <span className="gecko-mono">{x.containerNo ? formatContainerNo(x.containerNo) : 'the booking'}</span>
                    {x.movementCode && <div className="gecko-cell-meta gecko-mono">{x.movementCode}</div>}
                  </td>
                  <td className="gecko-mono">{x.payerCode ?? '—'}</td>
                  <td>
                    <span className="gecko-mono-strong">{x.chargeCode}</span>
                    {x.chargeName && <div className="gecko-cell-meta">{x.chargeName}</div>}
                  </td>
                  <td><span className="gecko-badge gecko-badge-xs gecko-badge-gray">{TERM[x.paymentTermCode] ?? x.paymentTermCode}</span></td>
                  <td className="gecko-num gecko-mono">{x.quantity}</td>
                  <td className="gecko-num gecko-mono">
                    {x.unitRate === null ? '—' : m(x.unitRate)}
                    {x.outsideLimits && (
                      <div><span className="gecko-badge gecko-badge-xs gecko-badge-warning" title="Outside the charge code's limits: keyed by a supervisor">supervisor</span></div>
                    )}
                  </td>
                  <td className="gecko-num gecko-mono gecko-adhoc-total">{m(x.total)}</td>
                  <td><span className={`gecko-badge gecko-badge-xs ${st?.badge ?? 'gecko-badge-gray'}`} title={st?.hint}>{st?.label ?? x.status}</span></td>
                  <td><div className="gecko-adhoc-reason" title={x.reason ?? undefined}>{x.reason ?? '—'}</div></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
