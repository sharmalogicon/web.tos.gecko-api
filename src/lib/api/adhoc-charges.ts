import { CHARGES_PATH } from './charges';
import { RIGHTS } from '../auth/rights';

/**
 * AD-HOC CHARGES — every keyed (open-price) VAS line over a range of depot days.
 *
 *   GET /api/revenue/charges/adhoc?branchId=&from=yyyy-MM-dd&to=yyyy-MM-dd
 *
 * Needs revenue.charge.view at the depot; at most one year. Newest first.
 * `total` is incl. VAT and leaves CANCELLED lines out; `outsideLimits` counts
 * the lines a supervisor keyed outside the charge code's limits.
 */

export const ADHOC_CHARGES_PATH = `${CHARGES_PATH}/adhoc`;
/** Screen only: the API checks revenue.charge.view; the screen also asks for the report's own right. */
export const ADHOC_CHARGES_PERMISSION = RIGHTS.adhoc.view;

export const adhocChargesPath = (branchId: string, from: string, to: string) =>
  `${ADHOC_CHARGES_PATH}?branchId=${encodeURIComponent(branchId)}&from=${from}&to=${to}`;

export interface AdhocChargeRow {
  chargeId: string;
  keyedAt: string;
  keyedBy: string | null;
  keyedByName: string | null;
  orderNo: string | null;
  containerNo: string | null;
  movementCode: string | null;
  payerCode: string | null;
  chargeCode: string;
  chargeName: string | null;
  paymentTermCode: string;
  quantity: number;
  /** The keyed price, before VAT. */
  unitRate: number | null;
  amount: number;
  taxAmount: number;
  total: number;
  status: string;
  /** What the clerk said the service was (and, when outside the limits, which limits). */
  reason: string | null;
  outsideLimits: boolean;
}

export interface AdhocChargeReport {
  branchId: string;
  from: string;
  to: string;
  lines: number;
  total: number;
  outsideLimits: number;
  rows: AdhocChargeRow[];
}
