/**
 * Invoices — Gecko.Revenue, live since 2026-10-07.
 *
 *   GET  /api/revenue/invoices                 the register (revenue.charge.view)
 *   GET  /api/revenue/invoices/{invoiceId}     one invoice and its lines
 *   POST /api/revenue/invoices/send            raise one from ticked charges
 *                                              (revenue.invoice.issue)
 *   POST /api/revenue/invoices/{invoiceId}/void  undo one raised by mistake
 *                                              (revenue.invoice.void)
 *
 * CREDIT ONLY. A cash charge is collected at the window and its RECEIPT is the
 * tax invoice, so sending cash lines here answers 400. An invoice is issued at
 * once and is never edited: there is no draft, and appending to an existing
 * invoiceNo answers 409. It can be VOIDED (owner 2026-12-13; the screens say
 * Delete): it keeps its number, its lines and its PDF, and its charges can be
 * invoiced again. One payer, one branch, one currency per invoice.
 *
 * Not built, so the screen does not offer them: credit notes, and recording a
 * payment against an invoice. `/billing/credit-notes` stays blocked.
 */
import { apiDownload, apiSend, saveBlob } from './client';
import { openPdf } from './open-pdf';
import { RIGHTS } from '../auth/rights';

export const INVOICES_PATH = '/api/revenue/invoices';

export type InvoiceTerm = 'CASH' | 'CREDIT';

export interface InvoiceSummary {
  invoiceId: string;
  invoiceNo: string;
  branchId: string;
  invoiceType: string;
  status: string;
  paymentTermCode: string;
  billTo: string;
  payerCode: string | null;
  payerName: string | null;
  currencyCode: string;
  amount: number;
  tax: number;
  total: number;
  /** A COUNT of lines on the register; the detail call carries the lines themselves. */
  lines: number;
  issuedAt: string;
  remarks: string | null;
  /** When and why it was voided; null on one that stands. */
  voidedAt: string | null;
  voidReason: string | null;
}

/** VOIDED, shown as Deleted. Its money counts towards no total. */
export const isVoided = (i: Pick<InvoiceSummary, 'status'>) => i.status === 'VOIDED';

/**
 * One line of an invoice.
 *
 * REPORTED TO THE API OWNER 2026-10-07: the published schema for this is the
 * SUBSCRIPTION billing line (`invoiceLineId, description, quantity, unitPrice,
 * lineTotal, entitlementId`) — `/api/revenue/invoices/{id}` and
 * `/api/subscription/invoices/{id}` both point at the same `InvoiceLineResponse`.
 * The agreed shape was the charge line below. Until that is settled the screen
 * accepts EITHER, so it draws something sensible whichever actually arrives,
 * and says so where a field is genuinely absent.
 */
export interface InvoiceLine {
  // the agreed charge-line shape
  lineNo?: number;
  chargeId?: string;
  orderNo?: string | null;
  containerNo?: string | null;
  movementCode?: string | null;
  chargeCode?: string;
  chargeName?: string | null;
  unitRate?: number;
  amount?: number;
  taxCode?: string | null;
  taxRate?: number | null;
  taxAmount?: number;
  total?: number;
  // what the published schema says
  invoiceLineId?: string;
  description?: string;
  unitPrice?: number;
  lineTotal?: number;
  entitlementId?: string | null;
  // common to both
  quantity: number;
}

export interface InvoiceDetail { invoice: InvoiceSummary; lines: InvoiceLine[] }

/** One line, read whichever way the API answers. */
export const lineView = (l: InvoiceLine, i: number) => ({
  key: l.chargeId ?? l.invoiceLineId ?? String(i),
  no: l.lineNo ?? i + 1,
  code: l.chargeCode ?? null,
  text: l.chargeName ?? l.description ?? '—',
  containerNo: l.containerNo ?? null,
  movementCode: l.movementCode ?? null,
  orderNo: l.orderNo ?? null,
  quantity: l.quantity,
  unitRate: l.unitRate ?? l.unitPrice ?? 0,
  amount: l.amount ?? l.lineTotal ?? 0,
  taxAmount: l.taxAmount ?? null,
  total: l.total ?? l.lineTotal ?? 0,
});

export interface InvoiceQuery {
  search: string;
  payerCode: string;
  orderNo: string;
  /**
   * The payer's ROLE — a soft reference to lookup.bill_to_role (CUSTOMER,
   * SHIPPING_LINE, HAULIER, FORWARDER...), not a particular party.
   *
   * WIRED AND WAITING. `GET /api/revenue/invoices` takes branchId, payerCode,
   * orderNo and Search; it has no billTo yet, so sending it narrows nothing.
   * The control is deliberately absent from the filter panel until the API
   * can honour it — a server-paged list with a filter applied on the client
   * stops working the moment there is a second page, and reads as a filter
   * while behaving as a highlighter. Asked for in
   * docs/INVOICE_PAYER_TYPE_FOR_API.md.
   */
  billTo: string;
  /** ISSUED or VOIDED; blank for both. */
  status: string;
}

export const invoicesPath = (q: Partial<InvoiceQuery>, branchId: string, page = 1, pageSize = 50) => {
  const p = new URLSearchParams({ Page: String(page), PageSize: String(pageSize) });
  if (branchId) p.set('branchId', branchId);
  if (q.search?.trim()) p.set('Search', q.search.trim());
  if (q.payerCode?.trim()) p.set('payerCode', q.payerCode.trim());
  if (q.orderNo?.trim()) p.set('orderNo', q.orderNo.trim());
  if (q.billTo?.trim()) p.set('billTo', q.billTo.trim());
  if (q.status?.trim()) p.set('status', q.status.trim());
  return `${INVOICES_PATH}?${p.toString()}`;
};

export const invoicePath = (invoiceId: string) => `${INVOICES_PATH}/${encodeURIComponent(invoiceId)}`;

/**
 * The invoice's attachment (ใบแนบใบแจ้งหนี้): the invoice header, then a row per
 * container (in / out, truck, storage days, price, over-day price, total before
 * VAT), with the container count, VAT 7% and the invoice's grand total. A
 * voided invoice still prints, marked VOID. Each download is on the audit log.
 */
export const invoiceAttachmentPath = (invoiceId: string, format: 'pdf' | 'xlsx') =>
  `${invoicePath(invoiceId)}/attachment.${format}`;

/** Download the attachment: the PDF opens to print, the workbook is saved. */
export async function downloadInvoiceAttachment(invoiceId: string, invoiceNo: string, format: 'pdf' | 'xlsx') {
  if (format === 'pdf') {
    await openPdf(invoiceAttachmentPath(invoiceId, 'pdf'), `${invoiceNo}-attachment.pdf`);
    return;
  }
  const { blob, filename } = await apiDownload(invoiceAttachmentPath(invoiceId, 'xlsx'));
  saveBlob(blob, filename ?? `${invoiceNo}-attachment.xlsx`);
}

export interface SendInvoiceRequest {
  chargeIds: string[];
  /**
   * CREDIT in practice. CASH answers 400, because cash is collected at the
   * window and its receipt IS the tax invoice.
   *
   * The Booking Statement used to offer CASH here and show the server's
   * refusal. It no longer does (API owner, 2026-10-08): "New cash invoice"
   * opens the Customer Cash Bill instead, which is where the money is actually
   * taken, and "Existing cash invoice" is gone — a receipt is final, so it is
   * voided and re-issued rather than appended to.
   */
  paymentTermCode: InvoiceTerm;
  /** A number appends to that invoice; null raises a new one. An existing number answers 409 today. */
  invoiceNo: string | null;
  remarks: string;
}

export interface SendInvoiceResult {
  invoiceId: string;
  invoiceNo: string;
  lines: number;
  amount: number;
  tax: number;
  total: number;
  currencyCode: string;
}

export const sendToInvoice = (body: SendInvoiceRequest) =>
  apiSend<SendInvoiceResult>('POST', `${INVOICES_PATH}/send`, body);

export const VOID_REASON_MIN = 5;
export const VOID_REASON_MAX = 300;

/** The voided invoice, and how many of its charges went where. */
export interface VoidInvoiceResult {
  invoice: InvoiceSummary;
  /** Back on Unbilled Charges. */
  unbilled: number;
  /** Invoiced in advance and the box has not moved: back on the Booking Statement. */
  quoted: number;
  /** No longer due: the EIR was voided, or the booking is closed. */
  cancelled: number;
}

export const voidInvoice = (invoiceId: string, reason: string) =>
  apiSend<VoidInvoiceResult>('POST', `${invoicePath(invoiceId)}/void`, { reason });

/** "INV-1 deleted · 3 charges back to unbilled · 1 back to quoted", zero parts left out. */
export const voidedInvoiceText = (r: VoidInvoiceResult) => [
  `${r.invoice.invoiceNo} deleted`,
  r.unbilled > 0 && `${r.unbilled} charge${r.unbilled === 1 ? '' : 's'} back to unbilled`,
  r.quoted > 0 && `${r.quoted} back to quoted`,
  r.cancelled > 0 && `${r.cancelled} cancelled`,
].filter(Boolean).join(' · ');

/** Issued before this calendar month in Bangkok, where VAT is filed by the month. */
export function issuedInEarlierMonth(issuedAt: string, now: Date = new Date()): boolean {
  const month = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 7);
  return month(new Date(issuedAt)) < month(now);
}

/** One right per button (src/lib/auth/rights.ts). `view` is screen only. */
export const INVOICE_PERMISSIONS = {
  issue: RIGHTS.invoice.issue, view: RIGHTS.invoice.view, void: RIGHTS.invoice.void,
  print: RIGHTS.invoice.print, export: RIGHTS.invoice.export,
} as const;

/**
 * Issued and voided are the statuses the API makes today, but it answers a
 * string, so the register must not assume. An unknown status is shown as itself.
 */
export const INVOICE_STATUS: Record<string, { label: string; badge: string }> = {
  ISSUED: { label: 'Issued', badge: 'gecko-badge-info' },
  PAID: { label: 'Paid', badge: 'gecko-badge-success' },
  VOIDED: { label: 'Deleted', badge: 'gecko-badge-gray' },
  CANCELLED: { label: 'Cancelled', badge: 'gecko-badge-gray' },
};
