import { apiSend } from './client';
import { CHARGES_PATH, type Charge } from './charges';

/**
 * VAS ON THE BOOKING STATEMENT (owner 2026-12-15).
 *
 * An order type's VAS row says where it is offered: at the gate, on the booking
 * statement, or both. A statement VAS is picked here, box by box, at the
 * tariff's price on the payer's term, and then collected like any statement
 * line: CASH on a Customer Cash Bill or at the window with the box's move,
 * CREDIT on a credit invoice or billed at the gate. One offered in both places
 * is charged once, wherever it is picked first.
 *
 *   GET  /api/revenue/charges/statement-vas?orderNo=           the menu, priced per box
 *   POST /api/revenue/charges/statement-vas                    add to boxes (none = every current box)
 *   POST /api/revenue/charges/statement-vas/{chargeId}/remove  take one off again, with a reason
 *
 * Reading needs revenue.charge.view; adding or removing needs
 * revenue.charge.override or revenue.cash.collect, and the menu's `canChange`
 * says which this user has.
 */

export const STATEMENT_VAS_PATH = `${CHARGES_PATH}/statement-vas`;

export const statementVasPath = (orderNo: string) =>
  `${STATEMENT_VAS_PATH}?orderNo=${encodeURIComponent(orderNo)}`;

/**
 * What the server decided for one box.
 *
 *   PRICED / PRICED_ZERO   can be added (tariff-priced option)
 *   KEYED                  can be added; the clerk keys the price (open-price option)
 *   ON_STATEMENT           already added (existingChargeId); can be removed
 *   ALREADY_CHARGED        paid at the window or billed at the gate with the move
 *   NO_STEP, NOT_THIS_TERM, UNPRICED, NO_VARIANT   cannot be added; `why` says why
 */
export type StatementVasOutcome =
  | 'PRICED' | 'PRICED_ZERO' | 'KEYED' | 'ON_STATEMENT' | 'ALREADY_CHARGED'
  | 'NO_STEP' | 'NOT_THIS_TERM' | 'UNPRICED' | 'NO_VARIANT';

export const canAddOutcome = (o: string) => o === 'PRICED' || o === 'PRICED_ZERO' || o === 'KEYED';

export interface StatementVasBox {
  bookingContainerId: string;
  containerNo: string | null;
  movementCode: string | null;
  movementStatus: 'PENDING' | 'DONE' | null;
  outcome: StatementVasOutcome;
  /** CASH or CREDIT: what the line will be billed on, already decided from the customer. */
  paymentTermCode: string | null;
  /** Why that term, or why it cannot be added. */
  why: string;
  quantity: number | null;
  unitRate: number | null;
  amount: number | null;
  taxAmount: number | null;
  total: number | null;
  currencyCode: string | null;
  scheduleNo: string | null;
  existingChargeId: string | null;
  existingStatus: string | null;
}

export interface StatementVasOption {
  chargeCode: string;
  chargeName: string;
  chargeNameLocal: string | null;
  billTo: string;
  movementCode: string | null;
  paymentTermCode: string | null;
  offeredAt: 'STATEMENT' | 'BOTH';
  isDefault: boolean;
  defaultQty: number | null;
  boxes: StatementVasBox[];
  /**
   * OPEN PRICE (owner 2026-12-15): the clerk keys the price, before VAT, within
   * the charge code's limits. A box's unitRate / total are then the STARTING
   * price (suggested, else the tariff's, else null). Optional: an older API omits them.
   */
  priceKeyed?: boolean;
  minRate?: number | null;
  maxRate?: number | null;
  suggestedRate?: number | null;
  taxRatePct?: number | null;
  /** The caller is a supervisor (charge override): a price outside the limits is allowed, and marked. */
  mayKeyOutsideLimits?: boolean;
  /** A keyed option NOT tied to a move: the line on the booking itself. Null otherwise. */
  booking?: StatementVasBookingTarget | null;
}

export interface StatementVasBookingTarget {
  outcome: StatementVasOutcome;
  paymentTermCode: string | null;
  why: string;
  existingChargeId: string | null;
  existingStatus: string | null;
}

export interface StatementVasMenu {
  orderNo: string;
  orderTypeCode: string;
  canChange: boolean;
  options: StatementVasOption[];
}

export interface StatementVasRequest {
  orderNo: string;
  chargeCode: string;
  /** Empty = every current box of the booking. */
  bookingContainerIds?: string[];
  /** Only when the order type offers the same VAS to more than one payer. */
  billTo?: string;
  movementCode?: string;
  quantity?: number;
  /** Required for a keyed option, and only there: the keyed price, before VAT. */
  remarks?: string;
  unitRate?: number;
  /** One line on the booking itself (a keyed option not tied to a move). Sent without bookingContainerIds. */
  onBooking?: boolean;
}

export interface StatementVasAddedBox {
  /** Null for the line on the booking itself. */
  bookingContainerId: string | null;
  containerNo: string | null;
  movementCode: string | null;
  outcome: 'ADDED' | StatementVasOutcome;
  chargeId: string | null;
  why: string;
}

export interface StatementVasAddResult {
  added: number;
  boxes: StatementVasAddedBox[];
  lines: Charge[];
}

export const addStatementVas = (body: StatementVasRequest) =>
  apiSend<StatementVasAddResult>('POST', STATEMENT_VAS_PATH, body);

export const removeStatementVas = (chargeId: string, reason: string) =>
  apiSend<void>('POST', `${STATEMENT_VAS_PATH}/${chargeId}/remove`, { reason });

/**
 * A box's move as the VAS menu knows it — "full_in · pending" — for a box the
 * statement has no charge on yet. The first option that has the box and a move
 * says; null when the menu is not there or does not know the box.
 */
export function vasMoveOf(menu: StatementVasMenu | null | undefined, bookingContainerId: string): string | null {
  for (const o of menu?.options ?? []) {
    const b = o.boxes.find(x => x.bookingContainerId === bookingContainerId && x.movementCode);
    if (b) return [b.movementCode, b.movementStatus].filter(Boolean).join(' · ').toLowerCase();
  }
  return null;
}

/**
 * A statement line that came from the VAS menu rather than a clerk's own hand.
 *
 * Both are source MANUAL; the API marks the VAS kind with an override reason
 * that starts "VAS on the booking statement" and leaves the rate as the
 * tariff's (not overridden). Labelled "VAS", never "by hand", and with no
 * corrected-rate badge: nothing was corrected.
 */
export const isStatementVas = (c: Pick<Charge, 'source' | 'isRateOverridden' | 'overrideReason'>) =>
  c.source === 'MANUAL' && !c.isRateOverridden
  && (c.overrideReason ?? '').toLowerCase().startsWith('vas on the booking statement');

/**
 * The toast after an add: "VASWASH added to 3 boxes (1 already on the statement)".
 * Read off the per-box outcomes, so it says what actually happened, not what was asked.
 */
export function statementVasAddedText(chargeCode: string, r: StatementVasAddResult): string {
  const onBooking = r.boxes.length > 0 && r.boxes.every(b => b.bookingContainerId === null);
  if (onBooking) {
    return r.boxes.some(b => b.outcome === 'ADDED') ? `${chargeCode} added to the booking`
      : `${chargeCode} is already on the booking`;
  }
  const added = r.boxes.filter(b => b.outcome === 'ADDED').length;
  const already = r.boxes.filter(b => b.outcome === 'ON_STATEMENT').length;
  const other = r.boxes.length - added - already;
  const extras = [
    already > 0 ? `${already} already on the statement` : null,
    other > 0 ? `${other} could not be added` : null,
  ].filter(Boolean);
  return `${chargeCode} added to ${added} box${added === 1 ? '' : 'es'}${extras.length ? ` (${extras.join(', ')})` : ''}`;
}
