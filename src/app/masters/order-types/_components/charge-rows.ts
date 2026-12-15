import type { OrderTypeCharge, SaveOrderTypeCharge, VasOfferedAt } from '@/lib/api/order-types';

/**
 * The charges an order type raises, as the screen holds them: which charge code,
 * on which step (or every step), billed to whom, on what term, and whether it is
 * raised automatically, offered to the clerk, or neither. The price is not here —
 * it is the tariff's.
 *
 * A charge can only be pinned to one of THIS order type's steps (the API refuses
 * any other movement: it would never be raised), so the step list is the steps.
 *
 * These were the top of `ChargesEditor.tsx`, which was one inline table of ten
 * controls per row. The table became two read tables and a dialog
 * (`ChargesTables` / `ChargeDialog`); the row shape and its rules did not change,
 * so they moved here where both can see them.
 */

export type Raised = 'DEFAULT' | 'OPTIONAL' | 'MANUAL';

export interface ChargeRow {
  key: string;
  chargeCode: string;
  movementCode: string;    // '' = every step
  paymentTo: string;
  paymentTermCode: string; // '' = the payer's own default term
  raised: Raised;
  isCargoCharge: boolean;
  isValueAddedService: boolean;
  raiseAtGateIn: boolean;
  /** A VAS picked on the booking statement (owner 2026-12-15). Always false on a movement charge. */
  offerOnStatement: boolean;
  /**
   * Priced when it is added on the statement, not from the tariff (owner
   * 2026-12-15). Only on a VAS offered on the statement whose charge code is
   * open price; with no step it is not tied to a move.
   */
  priceKeyed: boolean;
  /** Read only, from the API: the charge code allows a keyed price. */
  chargeIsOpenPrice: boolean;
  defaultQty: string;
}

/**
 * Where a VAS row is offered, read off its two flags exactly as the API derives
 * `vasOfferedAt` — so a loaded row and one edited since read the same way.
 */
export const vasPlaceOf = (r: Pick<ChargeRow, 'raiseAtGateIn' | 'offerOnStatement'>): VasOfferedAt =>
  r.raiseAtGateIn && r.offerOnStatement ? 'BOTH'
    : r.raiseAtGateIn ? 'GATE'
    : r.offerOnStatement ? 'STATEMENT'
    : 'MANUAL';

/** The two flags a place sets. */
export const flagsOfPlace = (p: VasOfferedAt): Pick<ChargeRow, 'raiseAtGateIn' | 'offerOnStatement'> => ({
  raiseAtGateIn: p === 'GATE' || p === 'BOTH',
  offerOnStatement: p === 'STATEMENT' || p === 'BOTH',
});

/** A statement VAS is on the payer's own term, CASH or CREDIT — the API refuses PREPAID / COD there. */
export const STATEMENT_TERMS = ['', 'CASH', 'CREDIT'];

let nextKey = 0;
const newKey = () => `charge-${++nextKey}`;

export const rowsFromCharges = (charges: OrderTypeCharge[]): ChargeRow[] => charges.map(c => ({
  key: newKey(),
  chargeCode: c.chargeCode,
  movementCode: c.movementCode ?? '',
  paymentTo: c.paymentTo,
  paymentTermCode: c.paymentTermCode ?? '',
  raised: c.isDefault ? 'DEFAULT' : c.isOptional ? 'OPTIONAL' : 'MANUAL',
  isCargoCharge: c.isCargoCharge,
  isValueAddedService: c.isValueAddedService,
  raiseAtGateIn: c.raiseAtGateIn,
  offerOnStatement: c.isValueAddedService && (c.vasOfferedAt
    ? c.vasOfferedAt === 'STATEMENT' || c.vasOfferedAt === 'BOTH'
    : !!c.offerOnStatement),
  priceKeyed: !!c.priceKeyed,
  chargeIsOpenPrice: !!c.chargeIsOpenPrice,
  defaultQty: c.defaultQty === null ? '' : String(c.defaultQty),
}));

export const blankCharge = (): ChargeRow => ({
  key: newKey(), chargeCode: '', movementCode: '', paymentTo: 'CUSTOMER', paymentTermCode: '', raised: 'DEFAULT',
  isCargoCharge: false, isValueAddedService: false, raiseAtGateIn: false, offerOnStatement: false,
  priceKeyed: false, chargeIsOpenPrice: false, defaultQty: '',
});

/** A VAS row starts ticked as one — it is what the clerk pressed Add on — and offered at the gate. */
export const blankVas = (): ChargeRow => ({
  ...blankCharge(), isValueAddedService: true, raiseAtGateIn: true, offerOnStatement: false,
});

export const requestFromCharges = (rows: ChargeRow[]): SaveOrderTypeCharge[] => rows.map(r => ({
  chargeCode: r.chargeCode,
  paymentTo: r.paymentTo,
  movementCode: r.movementCode || null,
  paymentTermCode: r.paymentTermCode || null,
  isDefault: r.raised === 'DEFAULT',
  isOptional: r.raised === 'OPTIONAL',
  isCargoCharge: r.isCargoCharge,
  isValueAddedService: r.isValueAddedService,
  raiseAtGateIn: r.raiseAtGateIn,
  // Only a VAS is offered on the statement; a movement row always sends false.
  offerOnStatement: r.isValueAddedService && r.offerOnStatement,
  // Keyed only on a VAS the statement offers; anywhere else it is always false.
  priceKeyed: r.isValueAddedService && r.offerOnStatement && r.priceKeyed,
  defaultQty: r.defaultQty.trim() ? Number(r.defaultQty) : null,
}));

/** What makes two charges the same charge, as far as the API is concerned. */
export const chargeIdentity = (r: ChargeRow) => `${r.chargeCode}|${r.movementCode}|${r.paymentTo}`;

export function chargeRowErrors(rows: ChargeRow[], stepCodes: string[]): Record<string, string> {
  const e: Record<string, string> = {};
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    if (!r.chargeCode) e[`charges[${i}].chargeCode`] = 'Pick a charge code.';
    if (!r.paymentTo) e[`charges[${i}].paymentTo`] = 'Who pays?';
    if (r.movementCode && !stepCodes.includes(r.movementCode))
      e[`charges[${i}].movementCode`] = `${r.movementCode} is no longer a step of this order type.`;
    if (r.isValueAddedService && r.offerOnStatement && !STATEMENT_TERMS.includes(r.paymentTermCode))
      e[`charges[${i}].paymentTermCode`] = 'A VAS on the statement is the payer\'s own term, cash or credit.';
    const qty = r.defaultQty.trim();
    if (qty && !(Number(qty) > 0)) e[`charges[${i}].defaultQty`] = 'A positive quantity, or blank.';
    const key = chargeIdentity(r);
    if (r.chargeCode && seen.has(key))
      e[`charges[${i}]`] = 'The same charge, step and payer is already on this order type.';
    seen.add(key);
  });
  return e;
}

/** Every error the row at `index` is responsible for, in reading order. */
export const errorsForRow = (errors: Record<string, string>, index: number): string[] =>
  ['', '.chargeCode', '.movementCode', '.paymentTo', '.paymentTermCode', '.offerOnStatement', '.priceKeyed', '.defaultQty']
    .map(f => errors[`charges[${index}]${f}`])
    .filter((m): m is string => Boolean(m));
