"use client";

/**
 * INVOICES — the June 2026 register, bound to GET /api/revenue/invoices
 * (live 2026-10-07). It was seven hardcoded rows and a count of "14,208"
 * until today, which is why the route was blocked.
 *
 * CREDIT ONLY, and that is the whole shape of the screen. A cash charge is
 * collected at the cash window and its RECEIPT is the tax invoice — it never
 * becomes one of these. So there is no "new invoice" button here: an invoice is
 * raised from the charges themselves, on the Booking Statement, by ticking
 * credit lines and pressing Send to.
 *
 * What June drew and the API cannot answer, so it is gone rather than faked:
 * a due date (the API carries issuedAt and the payment term, not a due date),
 * Draft / Overdue statuses (an invoice is issued at once and never edited), and
 * the batch print. One raised by mistake is deleted (voided) from its row menu. See docs/STATEMENT_CHARGE_EDIT_FOR_API.md §7.
 */

import React, { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterPopover, type FilterField } from '@/components/ui/FilterPopover';
import { usePagination, TablePagination } from '@/components/ui/TablePagination';
import { RowMenu } from '@/components/ui/RowMenu';
import { TableSkeleton } from '@/components/ui/TableSkeleton';
import { useToast } from '@/components/ui/Toast';
import { useApi } from '@/lib/api/use-api';
import { useFacility } from '@/lib/api/facility';
import { useSession } from '@/lib/auth/session';
import { AccessPending } from '@/components/ui/AccessPending';
import { RIGHTS } from '@/lib/auth/rights';
import { saveBlob } from '@/lib/api/client';
import { openPdf } from '@/lib/api/open-pdf';
import { ApiError } from '@/lib/api/problem';
import { toCsv } from '@/lib/api/reports';
import { amount } from '@/lib/api/charges';
import {
  INVOICE_STATUS, downloadInvoiceAttachment, invoicePath, invoicesPath, isVoided, voidedInvoiceText,
  type InvoiceSummary,
} from '@/lib/api/invoices';
import { REVENUE_LOOKUPS_PATH, type RevenueLookups } from '@/lib/api/revenue';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { VoidInvoiceModal } from '../_components/VoidInvoiceModal';

interface Page { items: InvoiceSummary[]; page: number; pageSize: number; totalCount: number; totalPages: number }

export default function InvoicesPage() {
  return (
    <Suspense fallback={<div className="gecko-cell-meta" style={{ padding: 24 }}>Loading…</div>}>
      <Invoices />
    </Suspense>
  );
}

function Invoices() {
  const { branch } = useFacility();
  const { can, canAt, permissionsReady } = useSession();
  const { toast } = useToast();
  const router = useRouter();
  // One right per button (src/lib/auth/rights.ts). View and Export are screen
  // only; print and delete are asked at each invoice's own depot.
  const mayView = can(RIGHTS.invoice.view);
  const mayExport = canAt(RIGHTS.invoice.export, branch?.branchId);

  const [filters, setFilters] = useState<Record<string, string>>({ query: '', payerCode: '', orderNo: '', status: '', billTo: '' });

  /**
   * WHO THE PAYER IS, as the tenant spells it.
   *
   * `billTo` is a soft reference to lookup.bill_to_role, so the options come
   * from GET /api/revenue/lookups rather than a list written here — a tenant
   * that adds a role gets it without a release.
   *
   * The lookup's name is a whole sentence ("Customer — the shipper or consignee
   * paying for its own box") and ran over the next columns. The badge reads the
   * code as a word, and the sentence is its tooltip.
   */
  const lookups = useApi<RevenueLookups>(REVENUE_LOOKUPS_PATH);
  const billToRoles = useMemo(() => lookups.data?.billToRoles ?? [], [lookups.data]);
  const billToLabel = (code: string) => {
    const words = code.replace(/_/g, ' ').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  };
  const billToDescription = (code: string) => billToRoles.find(r => r.code === code)?.name;
  const [sortBy, setSortBy] = useState('issued_desc');

  const path = useMemo(
    () => invoicesPath({ search: filters.query, payerCode: filters.payerCode, orderNo: filters.orderNo,
      billTo: filters.billTo, status: filters.status },
      branch?.branchId ?? '', 1, 200),
    [filters.query, filters.payerCode, filters.orderNo, filters.billTo, filters.status, branch?.branchId]);

  const { data, error, loading, reload } = useApi<Page>(mayView ? path : null);
  const invoices = useMemo(() => data?.items ?? [], [data]);

  const rows = useMemo(() => {
    const by: Record<string, (a: InvoiceSummary, b: InvoiceSummary) => number> = {
      issued_desc: (a, b) => b.issuedAt.localeCompare(a.issuedAt),
      issued_asc: (a, b) => a.issuedAt.localeCompare(b.issuedAt),
      total_desc: (a, b) => b.total - a.total,
      payer: (a, b) => (a.payerName ?? '').localeCompare(b.payerName ?? ''),
    };
    return [...invoices].sort(by[sortBy] ?? by.issued_desc);
  }, [invoices, sortBy]);

  const page = usePagination(rows, 25);
  // A deleted invoice is money nobody owes.
  const shownTotal = rows.reduce((n, i) => (isVoided(i) ? n : n + i.total), 0);
  const currency = invoices[0]?.currencyCode ?? 'THB';

  const fields: FilterField[] = [
    { type: 'search', key: 'query', placeholder: 'Invoice no or payer…' },
    {
      type: 'select', key: 'status', label: 'Status',
      options: [{ label: 'All', value: '' }, { label: 'Issued', value: 'ISSUED' }, { label: 'Deleted', value: 'VOIDED' }],
    },
    {
      type: 'select', key: 'payerCode', label: 'Payer',
      options: [{ label: 'All payers', value: '' },
        ...[...new Map(invoices.filter(i => i.payerCode).map(i => [i.payerCode!, i.payerName ?? i.payerCode!])).entries()]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([code, name]) => ({ label: name, value: code }))],
    },
  ];

  const exportCsv = () => saveBlob(toCsv(
    ['Invoice', 'Issued', 'Payer code', 'Payer', 'Payer type', 'Term', 'Lines', 'Amount', 'VAT', 'Total', 'Status', 'Remarks',
      'Deleted at', 'Delete reason'],
    rows.map(i => [i.invoiceNo, i.issuedAt, i.payerCode ?? '', i.payerName ?? '', i.billTo, i.paymentTermCode,
      i.lines, i.amount, i.tax, i.total, INVOICE_STATUS[i.status]?.label ?? i.status, i.remarks ?? '',
      i.voidedAt ?? '', i.voidReason ?? '']),
  ), 'invoices.csv');

  const [deleting, setDeleting] = useState<InvoiceSummary | null>(null);

  const attachment = async (i: InvoiceSummary, format: 'pdf' | 'xlsx') => {
    try {
      await downloadInvoiceAttachment(i.invoiceId, i.invoiceNo, format);
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      toast({ variant: 'danger', title: 'Attachment not printed',
        message: err?.explanation ?? err?.title ?? 'Could not reach the Gecko API.' });
    }
  };

  const print = async (i: InvoiceSummary) => {
    try {
      await openPdf(`${invoicePath(i.invoiceId)}/invoice.pdf`, `${i.invoiceNo}.pdf`);
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      toast({ variant: 'danger', title: 'Invoice not printed',
        message: err?.explanation ?? err?.title ?? 'Could not reach the Gecko API.' });
    }
  };

  if (!mayView && !permissionsReady) return <AccessPending />;
  if (!mayView) {
    return (
      <div className="gecko-card">
        <EmptyState icon="lock" title="Not your screen"
          description="Reading invoices needs revenue.invoice.view. Ask a supervisor." />
      </div>
    );
  }

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto', paddingBottom: 40 }}>

      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <div className="gecko-row gecko-row-baseline gecko-stack-md">
            <h1 className="gecko-page-title">Invoices</h1>
            <span className="gecko-badge gecko-badge-success">LIVE</span>
            <span className="gecko-count-badge">
              {loading && !data ? '…' : `${data?.totalCount ?? 0} ${filters.status === 'ISSUED' ? 'issued' : filters.status === 'VOIDED' ? 'deleted' : data?.totalCount === 1 ? 'invoice' : 'invoices'}`}
            </span>
          </div>
          <div className="gecko-page-subtitle gecko-mt-1">
            Credit invoices raised from charges. Cash is collected at the window — its receipt is the tax invoice.
          </div>
        </div>
        <div className="gecko-toolbar">
          {mayExport && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={exportCsv} disabled={rows.length === 0}>
              <Icon name="download" size={14} /> Export
            </button>
          )}
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={reload}>
            <Icon name="refreshCcw" size={14} /> Refresh
          </button>
          <FilterPopover
            fields={fields} values={filters} tone="orange"
            onChange={setFilters} onApply={setFilters}
            onClear={() => setFilters({ query: '', payerCode: '', orderNo: '', status: '', billTo: '' })}
            sortOptions={[
              { label: 'Newest first', value: 'issued_desc' },
              { label: 'Oldest first', value: 'issued_asc' },
              { label: 'Largest first', value: 'total_desc' },
              { label: 'Payer A → Z', value: 'payer' },
            ]}
            sortValue={sortBy} onSortChange={setSortBy}
          />
          <Link href="/billing/statement" className="gecko-btn gecko-btn-primary gecko-btn-sm">
            <Icon name="plus" size={15} /> Raise one from a statement
          </Link>
        </div>
      </div>

      {error && (
        <ErrorBanner error={error} />
      )}

      <div className="gecko-table-card gecko-table-card-menus">
        <div className="gecko-table-toolbar">
          <Icon name="invoice" size={13} />
          <span>Showing <strong>{rows.length}</strong>{data && data.totalCount > invoices.length ? ` of ${data.totalCount}` : ''}</span>
          <span className="gecko-table-toolbar-spacer" />
          <span>Shown total <strong className="gecko-mono">{amount(shownTotal, currency)}</strong></span>
        </div>

        <div className="gecko-table-clip">
        <table className="gecko-table gecko-table-compact gecko-table-fixed">
          <thead>
            <tr>
              {/* These leave Payer about a fifth: a fixed table gives a column
                  with no width only what the others leave over. */}
              <th style={{ width: '16%' }}>Invoice no</th>
              <th style={{ width: '9%' }}>Issued</th>
              <th>Payer</th>
              <th style={{ width: '9%' }}>Payer type</th>
              <th style={{ width: '7%' }}>Term</th>
              <th className="gecko-num" style={{ width: '5%' }}>Lines</th>
              <th className="gecko-num" style={{ width: '10%' }}>Amount</th>
              <th className="gecko-num" style={{ width: '8%' }}>VAT</th>
              <th className="gecko-num" style={{ width: '10%' }}>Total</th>
              <th style={{ width: '8%' }}>Status</th>
              <th className="gecko-invoice-col-menu" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {loading && <TableSkeleton columns={11} />}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={11} style={{ padding: 0 }}>
                  <EmptyState icon="invoice"
                    title={Object.values(filters).some(Boolean) ? 'No invoice matches' : 'No invoice has been raised yet'}
                    description={Object.values(filters).some(Boolean) ? 'Nothing matches these filters. Clear them to see every invoice.' : "An invoice is made from a booking's credit charges: open a statement, tick the credit lines and press Send to."} />
                </td>
              </tr>
            )}
            {page.pageItems.map(i => {
              const st = INVOICE_STATUS[i.status];
              const gone = isVoided(i);
              const mayDelete = i.status === 'ISSUED' && canAt(RIGHTS.invoice.void, i.branchId);
              const mayPrint = canAt(RIGHTS.invoice.print, i.branchId);
              return (
                <tr key={i.invoiceId} className={gone ? 'gecko-invoice-row-deleted' : undefined}>
                  <td>
                    <Link href={`/billing/invoices/${encodeURIComponent(i.invoiceId)}`} className="gecko-mono-strong gecko-link gecko-cell-tight">
                      {i.invoiceNo}
                    </Link>
                    {i.remarks && <div className="gecko-cell-meta gecko-cell-tight" title={i.remarks}>{i.remarks}</div>}
                  </td>
                  <td className="gecko-cell-tight">{i.issuedAt.slice(0, 10)}</td>
                  {/* The name alone. The code was filing, and the role it was
                      sharing a line with is a column of its own now. */}
                  <td className="gecko-cell-tight">{i.payerName ?? i.payerCode ?? '\u2014'}</td>
                  <td>
                    <span className="gecko-badge gecko-badge-xs gecko-badge-info" title={billToDescription(i.billTo)}>{billToLabel(i.billTo)}</span>
                  </td>
                  <td><span className="gecko-badge gecko-badge-xs gecko-badge-gray">{i.paymentTermCode}</span></td>
                  <td className="gecko-num gecko-mono">{i.lines}</td>
                  <td className="gecko-num gecko-mono">{amount(i.amount, i.currencyCode)}</td>
                  <td className="gecko-num gecko-mono">{amount(i.tax, i.currencyCode)}</td>
                  <td className="gecko-num gecko-mono gecko-invoice-row-total">{amount(i.total, i.currencyCode)}</td>
                  <td>
                    <span className={`gecko-badge gecko-badge-xs ${st?.badge ?? 'gecko-badge-gray'}`}
                      title={gone ? i.voidReason ?? undefined : undefined}>{st?.label ?? i.status}</span>
                  </td>
                  <td className="gecko-invoice-col-menu">
                    <RowMenu label={`Actions for ${i.invoiceNo}`} items={[
                      { key: 'open', label: 'Open', icon: 'eye',
                        onSelect: () => router.push(`/billing/invoices/${encodeURIComponent(i.invoiceId)}`) },
                      ...(mayPrint
                        ? [
                          { key: 'print', label: 'Print', icon: 'printer', onSelect: () => void print(i) },
                          { key: 'attachment-pdf', label: 'Invoice Attachment — PDF', icon: 'fileText',
                            onSelect: () => void attachment(i, 'pdf') },
                          { key: 'attachment-xlsx', label: 'Invoice Attachment — Excel', icon: 'download',
                            onSelect: () => void attachment(i, 'xlsx') },
                        ]
                        : []),
                      ...(mayDelete
                        ? [{ key: 'delete', label: 'Delete', icon: 'trash', danger: true, onSelect: () => setDeleting(i) }]
                        : []),
                    ]} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        </div>

        {rows.length > 0 && (
          <TablePagination
            page={page.page} pageSize={page.pageSize} totalItems={page.totalItems} totalPages={page.totalPages}
            startRow={page.startRow} endRow={page.endRow}
            onPageChange={page.setPage} onPageSizeChange={page.setPageSize} noun="invoices" loading={loading}
          />
        )}
      </div>

      {deleting && (
        <VoidInvoiceModal invoice={deleting} onClose={() => setDeleting(null)}
          onVoided={r => {
            setDeleting(null);
            toast({ variant: 'success', title: voidedInvoiceText(r) });
            reload();
          }} />
      )}
    </div>
  );
}
