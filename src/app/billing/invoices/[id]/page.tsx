"use client";

/**
 * ONE INVOICE — the June 2026 document, bound to
 * GET /api/revenue/invoices/{invoiceId} (live 2026-10-07).
 *
 * The June page was a printable A4 canvas over four hardcoded lines. The canvas
 * is kept, because it is what a customer is sent; the four lines are now the
 * invoice's own, and the depot's own name and tax ID come from the branch
 * rather than being typed into the markup.
 *
 * Gone because the API does not have them and inventing them on a tax document
 * is the worst place to invent anything: the due date (there is a payment term,
 * not a date), "Send via email", and the PDF button — the API has no PDF
 * endpoint yet, so Print is the honest way out and the page is laid out for it.
 *
 * Its LINE shape is unsettled: the published schema is the subscription billing
 * line, not the charge line that was agreed. Reported 2026-10-07; this page
 * reads either (see lineView in lib/api/invoices.ts) and shows a column only
 * when the data actually carries it.
 */

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/EmptyState';
import { BarcodeDisplay } from '@/components/ui/BarcodeDisplay';
import { useApi } from '@/lib/api/use-api';
import { useToast } from '@/components/ui/Toast';
import { ApiError } from '@/lib/api/problem';
import { openPdf } from '@/lib/api/open-pdf';
import { useFacility } from '@/lib/api/facility';
import { amount } from '@/lib/api/charges';
import {
  INVOICE_STATUS, downloadInvoiceAttachment, invoicePath, isVoided, lineView, voidedInvoiceText, type InvoiceDetail,
} from '@/lib/api/invoices';
import { formatDateTime } from '@/lib/format';
import { useSession } from '@/lib/auth/session';
import { RIGHTS } from '@/lib/auth/rights';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { AuditLogSection } from '@/components/audit/AuditLogSection';
import { VoidInvoiceModal } from '../../_components/VoidInvoiceModal';

export default function InvoiceDetailPage() {
  const params = useParams<{ id: string }>();
  const invoiceId = (() => {
    try { return decodeURIComponent(params.id); } catch { return params.id; }
  })();

  const { branch, company } = useFacility();
  const { can, canAt, permissionsReady } = useSession();
  const { data, error, loading, reload } = useApi<InvoiceDetail>(invoiceId ? invoicePath(invoiceId) : null);
  const [busy, setBusy] = useState<'credit' | 'cash' | 'attachment-pdf' | 'attachment-xlsx' | null>(null);
  /** The Reports menu is open. */
  const [reports, setReports] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** Bumped after a print or a delete, which each record a line, so an open audit log re-reads. */
  const [auditKey, setAuditKey] = useState(0);
  const { toast } = useToast();

  /**
   * The invoice form the API renders. `?format=cash` is the same document laid
   * out for the cash stationery; the clerk picks which paper is in the printer.
   */
  const printInvoice = async (which: 'credit' | 'cash', name: string) => {
    if (!invoiceId) return;
    setBusy(which);
    try {
      const q = which === 'cash' ? '?format=cash' : '';
      await openPdf(`${invoicePath(invoiceId)}/invoice.pdf${q}`, name);
      setAuditKey(k => k + 1);
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      toast({ variant: 'danger', title: 'Invoice not printed',
        message: err?.explanation ?? err?.title ?? 'Could not reach the Gecko API.' });
    } finally {
      setBusy(null);
    }
  };
  /** The attachment: a row per container. Printed on a deleted invoice too — it carries the VOID mark. */
  const printAttachment = async (format: 'pdf' | 'xlsx') => {
    setReports(false);
    if (!invoiceId || !data?.invoice) return;
    setBusy(format === 'pdf' ? 'attachment-pdf' : 'attachment-xlsx');
    try {
      await downloadInvoiceAttachment(invoiceId, data.invoice.invoiceNo, format);
      setAuditKey(k => k + 1);
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      toast({ variant: 'danger', title: 'Attachment not printed',
        message: err?.explanation ?? err?.title ?? 'Could not reach the Gecko API.' });
    } finally {
      setBusy(null);
    }
  };
  const inv = data?.invoice;
  const attaching = busy === 'attachment-pdf' || busy === 'attachment-xlsx';
  // One right per button (src/lib/auth/rights.ts), asked at the invoice's own depot.
  const mayDelete = inv?.status === 'ISSUED' && canAt(RIGHTS.invoice.void, inv.branchId);
  /** Print, print cash format and the attachment reports. */
  const mayPrint = !!inv && canAt(RIGHTS.invoice.print, inv.branchId);
  const lines = (data?.lines ?? []).map(lineView);

  // Only draw a column the data actually fills. An empty "Container" column on
  // a tax document reads as "no container", which is not the same as "the API
  // did not send one".
  const hasUnit = lines.some(l => l.containerNo || l.movementCode || l.orderNo);
  const hasTax = lines.some(l => l.taxAmount !== null);

  // revenue.invoice.view is screen only: the screen asks for it, and says no
  // only once the rights are known.
  if (permissionsReady && !can(RIGHTS.invoice.view)) {
    return (
      <div className="gecko-card">
        <EmptyState icon="lock" title="Not your screen"
          description="Reading invoices needs revenue.invoice.view. Ask a supervisor." />
      </div>
    );
  }

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 940, margin: '0 auto', paddingBottom: 60 }}>

      <div className="gecko-row gecko-row-between">
        <nav className="gecko-breadcrumb" aria-label="Breadcrumb">
          <Link href="/billing/invoices" className="gecko-breadcrumb-item">Invoices</Link>
          <span className="gecko-breadcrumb-sep" />
          <span className="gecko-breadcrumb-current gecko-mono">{inv?.invoiceNo ?? invoiceId}</span>
        </nav>
        <div className="gecko-row gecko-stack-md gecko-no-print">
          {/* The API's own documents, not the browser printing this screen.
              Both are overlays for the depot's pre-printed stationery: values
              at fixed places, so they look sparse on plain paper. */}
          {mayPrint && (<>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={!inv || busy !== null}
              onClick={() => void printInvoice('credit', `${inv?.invoiceNo ?? invoiceId}.pdf`)}>
              {busy === 'credit'
                ? <span className="gecko-spinner gecko-spinner-sm" />
                : <Icon name="printer" size={15} />}
              {busy === 'credit' ? 'Preparing…' : 'Print'}
            </button>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={!inv || busy !== null}
              onClick={() => void printInvoice('cash', `${inv?.invoiceNo ?? invoiceId}-cash.pdf`)}>
              {busy === 'cash'
                ? <span className="gecko-spinner gecko-spinner-sm" />
                : <Icon name="printer" size={15} />}
              {busy === 'cash' ? 'Preparing…' : 'Print cash format'}
            </button>
            <div className="gecko-sendto">
              <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={!inv || busy !== null}
                aria-haspopup="menu" aria-expanded={reports} onClick={() => setReports(v => !v)}>
                {attaching
                  ? <span className="gecko-spinner gecko-spinner-sm" />
                  : <Icon name="fileText" size={15} />}
                {attaching ? 'Preparing…' : 'Reports'} <Icon name="chevronDown" size={11} />
              </button>
              {reports && (
                <>
                  <div className="gecko-menu-scrim" onClick={() => setReports(false)} />
                  <div className="gecko-sendto-menu" role="menu">
                    <ReportItem label="Invoice Summary — PDF" disabled title={SUMMARY_SOON} onClick={() => setReports(false)} />
                    <ReportItem label="Invoice Summary — Excel" disabled title={SUMMARY_SOON} onClick={() => setReports(false)} />
                    <div className="gecko-filter-divider" />
                    <ReportItem label="Invoice Attachment — PDF" title={ATTACHMENT_HELP}
                      onClick={() => void printAttachment('pdf')} />
                    <ReportItem label="Invoice Attachment — Excel" title={ATTACHMENT_HELP}
                      onClick={() => void printAttachment('xlsx')} />
                  </div>
                </>
              )}
            </div>
          </>)}
          {mayDelete && (
            <button className="gecko-btn gecko-btn-danger gecko-btn-sm" disabled={busy !== null}
              onClick={() => setDeleting(true)}>
              <Icon name="trash" size={15} /> Delete
            </button>
          )}
        </div>
      </div>

      <ErrorBanner
        error={error}
        heading={error?.status === 404 ? 'No such invoice' : undefined}
        detail={error?.status === 404 ? 'It may have been raised in another branch, or the link is stale.' : undefined}
      />

      {loading && !data && <div className="gecko-card gecko-card-padded gecko-cell-meta">Loading the invoice…</div>}

      {!loading && !inv && !error && (
        <div className="gecko-card">
          <EmptyState icon="invoice" title="Nothing to show" description="This invoice could not be read." />
        </div>
      )}

      {inv && isVoided(inv) && (
        <div role="status" className="gecko-alert gecko-alert-error">
          <Icon name="alertCircle" size={18} />
          <div>Deleted {formatDateTime(inv.voidedAt)}{inv.voidReason ? `: ${inv.voidReason}` : ''}</div>
        </div>
      )}

      {inv && (
        <div className="gecko-invoice-sheet">

          <div className="gecko-row gecko-row-start gecko-row-between">
            <div>
              <h1 className="gecko-invoice-title">TAX INVOICE</h1>
              <div className="gecko-mono gecko-invoice-no">{inv.invoiceNo}</div>
              <div className="gecko-mt-3">
                <span className={`gecko-badge ${INVOICE_STATUS[inv.status]?.badge ?? 'gecko-badge-gray'}`}>
                  {INVOICE_STATUS[inv.status]?.label ?? inv.status}
                </span>
                <span className="gecko-badge gecko-badge-gray gecko-ml-2">{inv.paymentTermCode}</span>
              </div>
            </div>

            {/* Who is issuing it. The depot's own name and tax ID come from
                the branch's company — on a tax document, typed-in markup is the
                one thing that must never be wrong. */}
            <div className="gecko-invoice-from">
              {/* The REGISTERED name, not the short one: this is the issuer
                  line of a tax document. 'Depot' is the last resort — a
                  neutral word, never another tenant's name. */}
              <div className="gecko-invoice-from-name">{company?.nameEn ?? branch?.displayName ?? 'Depot'}</div>
              {company?.nameLocal && <div>{company.nameLocal}</div>}
              {branch && <div>{branch.displayName}</div>}
              {company?.taxId && <div>Tax ID: <span className="gecko-mono">{company.taxId}</span></div>}
            </div>

            <div className="gecko-stack gecko-stack-sm gecko-invoice-barcode">
              <BarcodeDisplay value={inv.invoiceNo} variant="qr" qrSize={88} showValue={false} />
              <div className="gecko-eyebrow gecko-invoice-barcode-note">Scan to verify</div>
            </div>
          </div>

          <div className="gecko-invoice-parties">
            <div className="gecko-flex-1">
              <div className="gecko-eyebrow gecko-mb-2">Bill to</div>
              <div className="gecko-invoice-payer">{inv.payerName ?? inv.payerCode ?? '—'}</div>
              <div className="gecko-cell-meta">
                {inv.payerCode && <>Code <span className="gecko-mono">{inv.payerCode}</span> · </>}
                {inv.billTo.toLowerCase()}
              </div>
            </div>

            <div className="gecko-kv-grid gecko-invoice-meta">
              <div className="gecko-kv-label">Issued</div>
              <div className="gecko-kv-value">{inv.issuedAt.slice(0, 10)}</div>
              <div className="gecko-kv-label">Terms</div>
              <div className="gecko-kv-value">{inv.paymentTermCode}</div>
              <div className="gecko-kv-label">Currency</div>
              <div className="gecko-kv-value">{inv.currencyCode}</div>
              <div className="gecko-kv-label">Lines</div>
              <div className="gecko-kv-value">{inv.lines}</div>
            </div>
          </div>

          <table className="gecko-table gecko-invoice-lines">
            <thead>
              <tr>
                <th style={{ width: 36 }}>#</th>
                <th>Description</th>
                {hasUnit && <th style={{ width: 150 }}>Unit</th>}
                <th className="gecko-num" style={{ width: 70 }}>Qty</th>
                <th className="gecko-num" style={{ width: 110 }}>Rate</th>
                {hasTax && <th className="gecko-num" style={{ width: 100 }}>VAT</th>}
                <th className="gecko-num" style={{ width: 120 }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={7} className="gecko-cell-meta" style={{ textAlign: 'center', padding: 20 }}>
                  This invoice carries no lines.
                </td></tr>
              )}
              {lines.map(l => (
                <tr key={l.key}>
                  <td className="gecko-cell-meta">{l.no}</td>
                  <td>
                    <div className="gecko-cell-primary">
                      {l.code && <span className="gecko-mono-strong">{l.code} </span>}{l.text}
                    </div>
                    {l.orderNo && <div className="gecko-cell-meta gecko-mono">{l.orderNo}</div>}
                  </td>
                  {hasUnit && (
                    <td className="gecko-mono gecko-cell-meta">
                      {l.containerNo ?? '—'}
                      {l.movementCode && <div>{l.movementCode}</div>}
                    </td>
                  )}
                  <td className="gecko-num gecko-mono">{l.quantity}</td>
                  <td className="gecko-num gecko-mono">{amount(l.unitRate, inv.currencyCode)}</td>
                  {hasTax && <td className="gecko-num gecko-mono">{amount(l.taxAmount ?? 0, inv.currencyCode)}</td>}
                  <td className="gecko-num gecko-mono" style={{ fontWeight: 600 }}>{amount(l.amount, inv.currencyCode)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="gecko-row gecko-row-right">
            <div className="gecko-invoice-totals">
              <Total label="Subtotal" value={amount(inv.amount, inv.currencyCode)} />
              <Total label="VAT" value={amount(inv.tax, inv.currencyCode)} rule />
              <Total label="Total due" value={amount(inv.total, inv.currencyCode)} big />
            </div>
          </div>

          {inv.remarks && (
            <div className="gecko-invoice-remarks">
              <div className="gecko-eyebrow gecko-mb-1">Remarks</div>
              {inv.remarks}
            </div>
          )}
        </div>
      )}

      {inv && <AuditLogSection path={`${invoicePath(inv.invoiceId)}/audit`} refreshKey={auditKey} />}

      {inv && deleting && (
        <VoidInvoiceModal invoice={inv} onClose={() => setDeleting(false)}
          onVoided={r => {
            setDeleting(false);
            toast({ variant: 'success', title: voidedInvoiceText(r) });
            setAuditKey(k => k + 1);
            reload();
          }} />
      )}
    </div>
  );
}

function Total({ label, value, rule, big }: { label: string; value: string; rule?: boolean; big?: boolean }) {
  return (
    <div className={`gecko-invoice-total-row${rule ? ' gecko-invoice-total-rule' : ''}${big ? ' gecko-invoice-total-big' : ''}`}>
      <span>{label}</span>
      <span className="gecko-mono">{value}</span>
    </div>
  );
}

const SUMMARY_SOON = 'Coming soon: the summary format is being agreed';
const ATTACHMENT_HELP = 'The invoice header, then a row per container: in / out, truck, storage days, price and total before VAT.';

function ReportItem({ label, disabled, title, onClick }: {
  label: string; disabled?: boolean; title?: string; onClick: () => void;
}) {
  return (
    <button type="button" className="gecko-sendto-item" role="menuitem" disabled={disabled} title={title} onClick={onClick}>
      <span className="gecko-sendto-item-label">{label}</span>
    </button>
  );
}
