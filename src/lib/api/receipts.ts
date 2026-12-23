/**
 * One cash receipt — Vector's **Customer Cash Bill**.
 *
 * In Thailand the receipt IS the tax invoice, which is why the depot calls this
 * screen a bill and why there is no separate cash-invoice document to raise:
 * `POST /api/revenue/invoices/send` refuses CASH for exactly that reason.
 *
 *   GET  /api/revenue/window/receipts/{id}            the bill
 *   GET  /api/revenue/window/receipts/{id}/receipt.pdf  what the customer is handed
 *   POST /api/revenue/window/receipts/{id}/void       with a reason
 */
import { apiDownload, apiGet, apiSend, saveBlob } from './client';
import { openPdf } from './open-pdf';
import { ApiError } from './problem';

/**
 * ONE BAND OF A SLAB-PRICED CHARGE (owner 2026-11-12).
 *
 * Reefer power by the hour and storage by the day are priced in bands, and the
 * printed bill has always shown one row per band — `10 × 84.11` then
 * `471 × 51.40`, not `481 × 52.08`. The averaged single line was arithmetic
 * nobody could check against the tariff; these are the numbers the customer
 * argues with.
 *
 * Null on a flat-priced line, and null on every line until the API that fills
 * it reaches Azure — so every reader must treat absent as "not banded" rather
 * than as an error.
 */
/**
 * One TARIFF RANGE of a line, as the printed receipt shows it (KORAKIT hotfix
 * 2026-12-16): the API folds the slabs per range, a lump range (฿1,000 for the
 * first 24 h) is ONE slab, and there are no zero-amount slabs.
 * amount = quantity × rate (rate to 2 dp). Rendered as returned, never recomputed.
 */
export interface ReceiptSlab {
  fromQty: number;
  toQty: number;
  quantity: number;
  rate: number;
  amount: number;
  /** The range's own name on the receipt, e.g. "24ชม.แรก", "7วันแรก"; null for later ranges. */
  label?: string | null;
}

export interface ReceiptLine {
  lineNo: number;
  chargeCode: string;
  description: string | null;
  containerNo: string | null;
  movementCode: string | null;
  billingUnitCode: string | null;
  quantity: number;
  unitRate: number;
  amount: number;
  taxRate: number | null;
  taxAmount: number;
  serviceFrom: string | null;
  serviceTo: string | null;
  /** The bands behind `quantity × unitRate`, or null when the price is flat. */
  slabs?: ReceiptSlab[] | null;
}

/** How the money arrived. One receipt can be settled in several ways. */
export interface ReceiptPayment {
  channel: string;
  amount: number;
  tendered: number | null;
  change: number | null;
  referenceNo: string | null;
  bankName: string | null;
}

export interface ReceiptCoupon {
  couponRef: string;
  containerNo: string | null;
  movementCode: string | null;
  validUntil: string | null;
}

export interface Receipt {
  receiptId: string;
  receiptNo: string;
  receiptAt: string;
  status: string;
  branchId: string;
  branchCode: string | null;
  orderNo: string | null;
  shiftId: string | null;
  cashierUserId: string | null;
  /** Who it is made out to — the desktop's General Information block. */
  payerName: string | null;
  payerTaxId: string | null;
  payerBranchNo: string | null;
  payerAddress: string | null;
  seller: unknown;
  lines: ReceiptLine[];
  payments: ReceiptPayment[];
  coupons: ReceiptCoupon[];
  currencyCode: string;
  subtotal: number;
  tax: number;
  total: number;
  withholdingTaxRate: number | null;
  withholdingTaxAmount: number;
  nettAmount: number;
  change: number;
  voidedAt: string | null;
  voidReason: string | null;
  replacesReceiptNo: string | null;
  replacedByReceiptNo: string | null;
  /** GATE | WINDOW | CASH_BILL | TRUCKING … — where it was issued. Any but trucking may be split on its day. */
  issuedFrom: string | null;
  /** On a receipt that CAME OUT of a split: the original it was carved from. */
  splitFromReceiptNo: string | null;
  /** On the original, once split: the receipts that replaced it. */
  splitIntoReceiptNos: string[] | null;
  payerPartyCode: string | null;
  remarks: string | null;
}

export const RECEIPTS_PATH = '/api/revenue/window/receipts';

export const receiptPath = (id: string) => `${RECEIPTS_PATH}/${encodeURIComponent(id)}`;
export const receiptPdfPath = (id: string) => `${receiptPath(id)}/receipt.pdf`;
export const couponPdfPath = (id: string) => `${receiptPath(id)}/coupon.pdf`;

/**
 * EVERY PART OF A SPLIT RECEIPT, PRINTED — not just the first.
 *
 * A split makes several tax invoices out of one, and the driver leaves with
 * ALL of them: each part carries its own number, its own boxes and its own
 * total. Three screens had their own one-document version of this and each
 * printed part 1 only (owner 2026-10-28), so there is one of these now and
 * they all call it.
 *
 * AWAITED IN TURN, FIRST PART FIRST. Firing them together makes the browser
 * treat every tab after the first as a pop-up, and the order they come out of
 * the printer is the order the clerk staples them in.
 *
 * A FAILURE ON ONE DOES NOT COST THE OTHERS. A 404 means that part has no such
 * document — a credit part has no coupon — and the rest are still owed to the
 * driver, so it is recorded and the run goes on. A 403 is the exception: the
 * permission is not per receipt, so the second would refuse exactly as the
 * first did and stopping saves three identical failures.
 *
 * If the browser blocks a tab, `openPdf` saves the file instead. Nothing here
 * second-guesses that: the clerk has the document either way, and the caller
 * says so by offering a per-part reprint link.
 */
export interface PrintedParts {
  /** Receipt numbers whose document opened or saved. */
  printed: string[];
  /** Receipt numbers the API has no such document for (404). */
  missing: string[];
  /** Set when the run stopped early — a refusal that would repeat. */
  refused: string | null;
}

export async function printReceiptParts(
  parts: { receiptId: string; receiptNo: string }[],
  kind: 'receipt' | 'coupon',
): Promise<PrintedParts> {
  const out: PrintedParts = { printed: [], missing: [], refused: null };
  const pathOf = kind === 'coupon' ? couponPdfPath : receiptPdfPath;
  const suffix = kind === 'coupon' ? '-coupon.pdf' : '.pdf';
  for (const part of parts) {
    try {
      await openPdf(pathOf(part.receiptId), `${part.receiptNo}${suffix}`);
      out.printed.push(part.receiptNo);
    } catch (e: unknown) {
      const err = e instanceof ApiError ? e : null;
      if (err?.status === 404) { out.missing.push(part.receiptNo); continue; }
      out.refused = err?.status === 403
        ? 'That document needs a permission you do not have at this depot.'
        : err?.title ?? 'Could not reach the Gecko API.';
      break;
    }
  }
  return out;
}

/**
 * EVERY PART IN ONE PDF (owner 2026-12-23): `POST …/receipts/print` with the
 * ids, in the order given. A split by container can make dozens of parts, and
 * a tab per part is a tab per part — so this is the one way "Print all" prints.
 */
export const RECEIPTS_PRINT_PATH = `${RECEIPTS_PATH}/print`;

export async function printReceiptsTogether(parts: { receiptId: string; receiptNo: string }[]): Promise<void> {
  if (parts.length === 0) return;
  const name = parts.length === 1 ? `${parts[0].receiptNo}.pdf` : `${parts[0].receiptNo}-and-${parts.length - 1}-more.pdf`;
  await openPdf(RECEIPTS_PRINT_PATH, name, { receiptIds: parts.map(p => p.receiptId) });
}

/** What to tell the clerk after {@link printReceiptParts}, or null if nothing needs saying. */
export function printedPartsToast(r: PrintedParts, kind: 'receipt' | 'coupon'):
  { variant: 'success' | 'warning' | 'danger'; title: string; message: string } | null {
  const noun = kind === 'coupon' ? 'coupon' : 'receipt';
  const list = (xs: string[]) => xs.join(', ');
  if (r.refused) return { variant: 'danger', title: `${noun === 'coupon' ? 'Coupons' : 'Receipts'} not printed`, message: r.refused };
  if (r.printed.length === 0 && r.missing.length > 0)
    return { variant: 'danger', title: `No ${noun} printed`, message: `There is no ${noun} on ${list(r.missing)}.` };
  if (r.missing.length > 0)
    return { variant: 'warning', title: `Some ${noun}s printed`, message: `Printed ${list(r.printed)}; no ${noun} on ${list(r.missing)}.` };
  // One document opening IS its own feedback. Several is worth saying, because
  // a blocked tab becomes a saved file the clerk has to go and find.
  if (r.printed.length > 1)
    return { variant: 'success', title: `${r.printed.length} ${noun}s sent to print`, message: list(r.printed) };
  return null;
}
/**
 * The CASH INVOICE form — an overlay for the depot's pre-printed stationery, so
 * it prints values at fixed places and looks sparse on plain paper. Needs
 * `revenue.cash.collect`, like the coupon.
 */
export const cashInvoicePdfPath = (id: string) => `${receiptPath(id)}/cash-invoice.pdf`;

/**
 * HAND THE RECEIPT PDF TO THE BROWSER — the only correct way to do it.
 *
 * `receipt.pdf` is an ordinary authorised endpoint
 * (`RequireBranchPermission(CashCollect)`), and the access token lives in a
 * JavaScript variable, never a cookie (ADR-006). So a plain `<a href>` or
 * `window.open` on that path sends NO Authorization header and the API answers
 * 401 — correctly. The bytes have to be fetched with the token and then saved.
 */
export async function downloadReceiptPdf(receiptId: string, receiptNo?: string): Promise<void> {
  const { blob, filename } = await apiDownload(receiptPdfPath(receiptId));
  saveBlob(blob, filename ?? `${receiptNo ?? receiptId}.pdf`);
}

export const voidReceipt = (id: string, reason: string) =>
  apiSend<Receipt>('POST', `${receiptPath(id)}/void`, { reason });

/** CASH, TRANSFER, CHEQUE… shown as the depot says them. */
export const CHANNEL_LABEL: Record<string, string> = {
  CASH: 'Cash',
  TRANSFER: 'Bank transfer',
  CHEQUE: 'Cheque',
  CARD: 'Card',
};
export const channelLabel = (c: string) => CHANNEL_LABEL[c] ?? c;

// ── splitting a gate receipt ────────────────────────────────────────────────

/**
 * ONE TRUCK, SEVERAL PAYERS.
 *
 * A gate clerk takes the whole truck on one receipt because that is how the
 * barrier works — one visit, one payment — and only afterwards does the driver
 * say that two of the boxes are the haulier's and the rest the customer's. The
 * desktop answers that by carving the receipt up.
 *
 * It is NOT a refund and not a correction: the money does not move. Every line
 * of the original goes to exactly one part, each part gets its own payer and
 * its own payments, and the parts together must match the original channel for
 * channel. The original is then VOIDED with `splitIntoReceiptNos` pointing at
 * its replacements, so the audit trail survives.
 *
 * Only ISSUED, only on the day it was issued, never a trucking receipt — the API
 * answers 409 to anything else, and `canDivide` mirrors that. A CHANGE OF
 * PAYER is looser — any issued receipt, any day — so `canChangePayer` decides
 * whether the button appears at all.
 */
export interface SplitPart {
  /** Which of the original's lines this part takes. Every line goes to exactly one part. */
  lineNos: number[];
  /** The master-data party this part is made out to. */
  payerPartyCode: string;
  /** What gets PRINTED — defaulted from the party, editable, sent as typed. */
  payer: { name: string; taxId: string | null; branchNo: string | null; address: string | null };
  /** The API works the amount out; Vector offers it only over ฿1,000. */
  withholdingTax: boolean;
  payments: {
    channel: string;
    amount: number;
    tenderedAmount: number | null;
    referenceNo: string | null;
    bankName: string | null;
  }[];
}

export interface SplitReceiptRequest {
  parts: SplitPart[];
  /** Kept out: the why is `reason` now. */
  remarks: null;
  /** Required, 5–300 characters, for a payer change and a split alike — it goes in the audit trail. */
  reason: string;
}

/** The API's bounds on a split / payer-change reason. */
export const SPLIT_REASON_MIN = 5;
export const SPLIT_REASON_MAX = 300;

export const splitReceiptPath = (id: string) => `${receiptPath(id)}/split`;

/** 200 answers the NEW receipts, one per part, each already carrying its number. */
export const splitReceipt = (id: string, body: SplitReceiptRequest) =>
  apiSend<Receipt[]>('POST', splitReceiptPath(id), body);

export const getReceipt = (id: string) => apiGet<Receipt>(receiptPath(id));

/**
 * SPLIT BY CONTAINER / BY CHARGE CODE (owner 2026-12-23). The server makes one
 * part per container (or per charge code), same payer, same payments shared
 * out; the first part keeps the original number. Only the reason is keyed.
 * At most SPLIT_BY_MAX_PARTS parts. A trucking receipt is refused with 409.
 */
export type SplitBy = 'CONTAINER' | 'CHARGE_CODE';
export const SPLIT_BY_MAX_PARTS = 300;

export interface SplitByPart {
  receiptId: string;
  receiptNo: string;
  containerNos: string[];
  chargeCodes: string[];
  lines: number;
  subtotal: number;
  tax: number;
  total: number;
  withholdingTaxAmount: number;
  nettAmount: number;
}

export interface SplitByResult { splitReceiptNo: string; by: SplitBy; parts: SplitByPart[] }

export const splitReceiptBy = (id: string, by: SplitBy, reason: string) =>
  apiSend<SplitByResult>('POST', `${receiptPath(id)}/split-by`, { by, reason });

/** How many receipts a split by container / charge code would make of these lines. */
export function partsBy(lines: readonly Pick<ReceiptLine, 'containerNo' | 'chargeCode'>[], by: SplitBy): number {
  return new Set(lines.map(l => (by === 'CONTAINER' ? (l.containerNo ?? '').toUpperCase() : l.chargeCode))).size;
}

/** Vector offers withholding only over ฿1,000 (§8) — the same rule as the window. */
export const WITHHOLDING_FLOOR = 1000;

/**
 * TWO DIFFERENT QUESTIONS, since the API split them (Gecko.Revenue d5e7665,
 * 2026-10-09).
 *
 * CHANGE OF PAYER is one part holding every line. It works on ANY issued
 * receipt — gate, window or cash bill — on ANY day, and the receipt is updated
 * IN PLACE: same id, same number, same lines, same payments, same coupons.
 * Only who it is made out to changes. Nothing is voided.
 *
 * DIVIDING is two or more parts, on the day it was issued — any issued receipt
 * (gate, window, cash bill) since 2026-12-23; the API refuses a trucking one. The first part keeps the original number; the rest get new ones.
 *
 * Both are structural rather than `Pick<Receipt, …>`: the cash window carries
 * its own Receipt shape (window.ts) and the same questions are asked of both.
 */
type ReceiptFacts = { issuedFrom?: string | null; status: string; receiptAt: string } | null | undefined;

/** Any issued receipt can be made out to somebody else. */
export const canChangePayer = (r: ReceiptFacts): boolean => r?.status === 'ISSUED';

/**
 * Can its lines be shared out between payers?
 *
 * "Today" is the depot's day as the browser reads it. A clerk at 23:59 could in
 * principle disagree with the server by a minute; the server decides, and its
 * 409 is shown as it words it.
 */
export function canDivide(r: ReceiptFacts): boolean {
  if (!r || r.status !== 'ISSUED') return false;
  const issued = new Date(r.receiptAt);
  if (Number.isNaN(issued.getTime())) return false;
  const now = new Date();
  return issued.getFullYear() === now.getFullYear()
    && issued.getMonth() === now.getMonth()
    && issued.getDate() === now.getDate();
}
