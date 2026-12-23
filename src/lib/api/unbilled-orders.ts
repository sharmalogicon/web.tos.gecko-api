/**
 * Unbilled orders — the billing clerk's worklist (GATE_API_FOR_UI.md §22).
 *
 * Vector's `UnBilledOrders` screen: find the orders that have been worked and
 * not yet invoiced, look at the charge lines each would put on an invoice, and
 * tick the ones going on this one.
 *
 * It is NOT the payer summary at `/api/revenue/charges/unbilled`, which answers
 * "how much is outstanding, by payer". That one is still read here, as a strip
 * above the grid — the two questions sit well together.
 */

/** Vector's "Filter By": how much of the order has actually happened. */
export const UNBILLED_PROGRESS = ['ALL', 'COMPLETED', 'HALF_COMPLETED', 'DELIVERED'] as const;
export type UnbilledProgress = (typeof UNBILLED_PROGRESS)[number];

export const PROGRESS_LABELS: Record<UnbilledProgress, string> = {
  ALL: 'All',
  COMPLETED: 'Completed',
  HALF_COMPLETED: '50% completed',
  DELIVERED: 'Delivered',
};

/**
 * Every filter the screen offers. The API takes them PascalCase, which is why
 * they are mapped rather than spread — a lowercase key is silently ignored and
 * the clerk gets a list that quietly does not match what they asked for.
 */
/**
 * Which date From / To mean. MOVEMENT is the gate move of the line (the old
 * meaning, sent as nothing); DEPARTURE is the day the container LEFT the depot,
 * so a period's statement holds the stays that ended in it (owner 2026-12-23).
 */
export type UnbilledDateBy = 'MOVEMENT' | 'DEPARTURE';

export interface UnbilledQuery {
  agentCode: string;
  forwarderCode: string;
  customerCode: string;
  vesselCode: string;
  voyage: string;
  bookingTypeCode: string;
  orderTypeCode: string;
  carrierRef: string;
  movementCode: string;
  paymentTermCode: string;
  chargeCode: string;
  progress: UnbilledProgress;
  from: string;
  to: string;
  dateBy: UnbilledDateBy;
}

export const blankUnbilledQuery = (): UnbilledQuery => ({
  agentCode: '', forwarderCode: '', customerCode: '',
  vesselCode: '', voyage: '',
  bookingTypeCode: '', orderTypeCode: '', carrierRef: '',
  movementCode: '', paymentTermCode: '', chargeCode: '',
  progress: 'ALL', from: '', to: '', dateBy: 'MOVEMENT',
});

/** One order waiting to be invoiced. */
export interface UnbilledOrder {
  bookingId: string;
  orderNo: string;
  carrierRef: string | null;
  subBlNo: string | null;
  bookedAt: string;
  bookingTypeCode: string;
  orderTypeCode: string;
  agentCode: string | null;
  agentName: string | null;
  customerCode: string | null;
  customerName: string | null;
  forwarderCode: string | null;
  vesselCode: string | null;
  callRef: string | null;
  voyage: string | null;
  terminalCode: string | null;
  /** An order can carry both CASH and CREDIT lines, so these are lists. */
  paymentTerms: string[];
  billTo: string[];
  boxes: number;
  lines: number;
  amount: number;
  tax: number;
  total: number;
  currencyCode: string;
  stepsDone: number;
  stepsTotal: number;
  firstDate: string | null;
  lastDate: string | null;
  /**
   * Only with `includeSettled=true` (API 2026-10-07). Without the flag the
   * endpoint lists unbilled orders only and `total` IS the unbilled figure, so
   * these three are undefined and the screen shows a dash rather than a zero —
   * "not asked for" and "nothing billed" are different answers.
   */
  totalBillable?: number | null;
  billedAmount?: number | null;
  unbilledAmount?: number | null;
}

/** The page carries its own totals, so the footer is the server's arithmetic. */
export interface UnbilledOrdersPage {
  items: UnbilledOrder[];
  page: number;
  pageSize: number;
  totalCount: number;
  lines: number;
  amount: number;
  tax: number;
  total: number;
  /**
   * Departure only: lines of the period that belong to no container stay (a
   * booking charge, say) and so have no departure day. They are not listed.
   */
  linesWithoutDeparture?: number;
}

/** One charge line of an order. */
export interface UnbilledLine {
  chargeId: string;
  bookingId: string;
  orderNo: string;
  bookingContainerId: string | null;
  containerNo: string | null;
  equipmentTypeCode: string | null;
  movementCode: string | null;
  eirNo: string | null;
  pricedForDate: string | null;
  chargeCode: string;
  chargeName: string | null;
  billTo: string;
  payerCode: string | null;
  payerName: string | null;
  paymentTermCode: string;
  quantity: number;
  unitRate: number | null;
  amount: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  currencyCode: string;
  billingUnitCode: string | null;
  /** Charged once for the whole truck, not per box. */
  isTripCharge: boolean;
  scheduleNo: string | null;
  source: string;
}

/**
 * The filters, as query parameters.
 *
 * Naming a vessel or voyage REPLACES the date range rather than narrowing it:
 * the sailing is the period. Vector does the same (`btnSearch_Click`,
 * UnBilledOrders.cs line 275, passes nulls for both dates when either is set),
 * and sending both would hide rows the clerk just asked to see.
 */
export function unbilledParams(q: UnbilledQuery, branchId: string): Record<string, string> {
  const p: Record<string, string> = { BranchId: branchId };
  const add = (k: string, v: string) => { if (v.trim()) p[k] = v.trim(); };
  add('AgentCode', q.agentCode);
  add('ForwarderCode', q.forwarderCode);
  add('CustomerCode', q.customerCode);
  add('BookingTypeCode', q.bookingTypeCode);
  add('OrderTypeCode', q.orderTypeCode);
  add('CarrierRef', q.carrierRef);
  add('MovementCode', q.movementCode);
  add('PaymentTermCode', q.paymentTermCode);
  add('ChargeCode', q.chargeCode);
  if (q.progress !== 'ALL') p.Progress = q.progress;
  if (q.vesselCode.trim() || q.voyage.trim()) {
    add('VesselCode', q.vesselCode);
    add('Voyage', q.voyage);
  } else {
    add('From', q.from);
    add('To', q.to);
    // With the dates it qualifies, and only then: a sailing has no "by".
    if (q.dateBy === 'DEPARTURE') p.DateBy = 'DEPARTURE';
  }
  return p;
}

export const UNBILLED_ORDERS_PATH = '/api/revenue/charges/unbilled/orders';

/**
 * THE OUTSTANDING CARD, ANSWERING THE SAME QUESTION AS THE GRID.
 *
 * It used to take the branch and nothing else, so a search for one customer
 * left the card showing the whole depot — ฿1,419.84 across three payers above
 * a grid that said "nothing unbilled" (GECKO, 2026-11-01). The API takes the
 * full query now and totals exactly the lines the grid selects, so both halves
 * of the screen answer one question. No filters is still the whole depot.
 */
export const unbilledSummaryPath = (q: UnbilledQuery, branchId: string) =>
  `/api/revenue/charges/unbilled?${new URLSearchParams(unbilledParams(q, branchId))}`;
export const UNBILLED_LINES_PATH = '/api/revenue/charges/unbilled/lines';

export const unbilledExportPath = (q: UnbilledQuery, branchId: string) =>
  `${UNBILLED_ORDERS_PATH}.xlsx?${new URLSearchParams(unbilledParams(q, branchId))}`;

/**
 * The CHARGES report — every charge line behind the worklist, as a printed
 * document rather than the orders workbook above.
 *
 * It takes the same query the grid already sends, so what prints is what the
 * clerk is looking at.
 */
export const unbilledChargesReportPath = (q: UnbilledQuery, branchId: string, format: 'pdf' | 'xlsx') =>
  `/api/revenue/charges/unbilled/charges.${format}?${new URLSearchParams(unbilledParams(q, branchId))}`;

/**
 * The lines of MANY orders in one read: `OrderNo` repeated, once per order
 * (the API binds it as string[]). It answers 400 with none. One GET per
 * ticked order was 100 calls for 100 ticks, more than Azure SQL takes at
 * once (KORAKIT 2026-12-23), so the screen asks in batches of
 * UNBILLED_LINES_BATCH instead.
 */
export const unbilledLinesPath = (q: UnbilledQuery, branchId: string, orderNos: readonly string[]) => {
  const p = new URLSearchParams(unbilledParams(q, branchId));
  for (const o of orderNos) p.append('OrderNo', o);
  return `${UNBILLED_LINES_PATH}?${p}`;
};

/** Orders per lines read: 200 rows a page is at most 4 calls, and the URL stays short. */
export const UNBILLED_LINES_BATCH = 50;

/** Orders per page when "Select all matching" reads the rest of the list. */
export const UNBILLED_SELECT_ALL_PAGE = 200;

/** One page of the orders list, as the grid asks for it. */
export const unbilledOrdersPagePath = (q: UnbilledQuery, branchId: string, page: number, pageSize: number) =>
  `${UNBILLED_ORDERS_PATH}?${new URLSearchParams({ ...unbilledParams(q, branchId), page: String(page), pageSize: String(pageSize) })}`;

/**
 * THE STATEMENT — what the customer owes, printed BEFORE it is invoiced.
 *
 * POSTed, because the ticked orders can be hundreds and do not fit a URL. The
 * body is the applied filters in camelCase (the same ones the grid sends, so it
 * prints what is on screen) plus `orderNo` for the ticked ones. Nothing ticked
 * = no `orderNo`, and everything found prints. Nothing is saved.
 */
export const unbilledStatementPath = (format: 'pdf' | 'xlsx') =>
  `/api/revenue/charges/unbilled/statement.${format}`;

export function unbilledStatementBody(q: UnbilledQuery, branchId: string, orderNos: readonly string[]) {
  const body: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(unbilledParams(q, branchId))) {
    body[k.charAt(0).toLowerCase() + k.slice(1)] = v;
  }
  if (orderNos.length > 0) body.orderNo = [...orderNos];
  return body;
}

/** What the ticked orders add up to, so nobody ticks blind. */
export function selectionTotals(orders: UnbilledOrder[], picked: { has(orderNo: string): boolean }) {
  const rows = orders.filter(o => picked.has(o.orderNo));
  return {
    orders: rows.length,
    boxes: rows.reduce((n, o) => n + (o.boxes ?? 0), 0),
    lines: rows.reduce((n, o) => n + (o.lines ?? 0), 0),
    amount: rows.reduce((n, o) => n + (o.amount ?? 0), 0),
    tax: rows.reduce((n, o) => n + (o.tax ?? 0), 0),
    total: rows.reduce((n, o) => n + (o.total ?? 0), 0),
    currencyCode: rows[0]?.currencyCode ?? null,
  };
}

export const money = (n: number | null | undefined, currency?: string | null) =>
  n == null ? '—'
    : `${currency ?? 'THB'} ${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
