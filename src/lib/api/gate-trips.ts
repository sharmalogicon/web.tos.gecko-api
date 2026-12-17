/**
 * One truck, one Save — the gate's write model (GATE_API_FOR_UI.md §23–§25).
 *
 * The shape both gate screens share, and the reason they can share it: a box
 * coming in and a box going out differ only in the direction of the move.
 *
 * THREE THINGS WORTH KNOWING BEFORE CHANGING ANY OF THIS:
 *
 * 1. A BOOKING ROW IS A PLACE, NOT A BOX. A booking is usually made before
 *    anyone knows which containers will go on it, so its rows carry no number.
 *    Keying a box at the gate fills a place. Two clerks can pick the same place;
 *    Gecko never lets the second overwrite the first — it moves them to the next
 *    free place like it and says so (§24.2).
 *
 * 2. RECORD DOES NOT COMMIT. It reserves the place and prices the row. Nothing
 *    is written and no money is taken until the one Save. That is why a truck
 *    with three boxes cannot end up half gated.
 *
 * 3. A PICK-UP HAPPENS TWICE (§25). Gate In ANNOUNCES it — money is taken, no
 *    EIR, the row comes back PLANNED and the box is held for that truck for 24
 *    hours. Gate Out RELEASES it against the truck's own visit. Gate Out can
 *    only release what Gate In planned.
 *
 * `POST /api/tos/gate/transactions` is not called from the gate screens at all
 * any more. It remains for corrections and for other callers.
 */
import { apiGet, apiSend } from './client';
import { ApiError } from './problem';
import type { GateFinding, GateTransactionRequest } from './tos';

/* ── reserving a place ──────────────────────────────────────────────────── */

export interface ReserveRequest {
  branchId: string;
  draftId: string;
  bookingContainerId: string;
  /** Sent as soon as the clerk keys it: the box is checked against §24.1 at once. */
  containerNo?: string | null;
}

export interface Reservation {
  boxReservationId: string;
  branchId: string;
  draftId: string;
  /** The place actually HELD. Use THIS from now on — it may not be the one asked for. */
  bookingContainerId: string | null;
  containerNo: string | null;
  reservedBy: string;
  reservedByName: string | null;
  reservedAt: string;
  expiresAt: string;
  /** Set when the place asked for was taken and the server moved to another. */
  switchedFromBookingContainerId: string | null;
  /** Why it moved, in the server's words. Shown blue — it is news, not a fault. */
  message: string | null;
  findings: GateFinding[] | null;
}

export const RESERVATIONS_PATH = '/api/tos/gate/reservations';

/**
 * HOLD A BOX FOR THIS TRUCK.
 *
 * 201 a new hold, 200 the same draft asking again — which EXTENDS it. That is
 * how a hold is renewed: there is no separate endpoint, the same call again.
 * 409 means another lane holds it.
 *
 * A hold lapses after 15 minutes, so an abandoned screen frees its boxes by
 * itself. While one stands, `/gate/bookable-boxes` does not offer that box to
 * any other draft — which is what stops two lanes gating the same container.
 */
export const reserveBox = (body: ReserveRequest) =>
  apiSend<Reservation>('POST', RESERVATIONS_PATH, body);

/**
 * Give a held box back at once, rather than leaving it locked for the rest of
 * its 15 minutes. Called when a row is removed and when the truck is finished —
 * a box nobody is keying should be pickable by the next lane immediately.
 *
 * 204 also when it was already released, so this never needs a guard.
 */
export const releaseBox = (boxReservationId: string, draftId: string) =>
  apiSend<void>('DELETE', `${RESERVATIONS_PATH}/${encodeURIComponent(boxReservationId)}?draftId=${encodeURIComponent(draftId)}`);

/**
 * The holds this draft still has — what a reloaded screen asks for.
 *
 * Without it a refresh strands every hold until it lapses: the boxes stay
 * locked, and the screen that locked them cannot see or release them.
 */
export const listReservations = (branchId: string, draftId: string) =>
  apiGet<Reservation[]>(`${RESERVATIONS_PATH}?branchId=${encodeURIComponent(branchId)}&draftId=${encodeURIComponent(draftId)}`);

/* ── a box another screen holds (owner 2026-12-15) ──────────────────────── */

/**
 * ANOTHER CLERK'S SCREEN HOLDS THIS BOX.
 *
 * Refused with BOX_RESERVED, the server now says whose screen it is, until
 * when, and whether this user may release it (`tos.gate.hold.release`, or
 * `tos.gate.override`). `canRelease` is the server's answer and the only one:
 * the screen never works it out from the user's rights.
 */
export interface BoxHold {
  boxReservationId: string;
  containerNo: string | null;
  heldBy: string | null;
  heldByUserId: string | null;
  expiresAt: string | null;
  canRelease: boolean;
}

const holdOf = (src: Partial<Record<keyof BoxHold, unknown>>, containerNo: string | null): BoxHold | null =>
  typeof src.boxReservationId === 'string' && src.boxReservationId
    ? {
      boxReservationId: src.boxReservationId,
      containerNo: (src.containerNo as string | null | undefined) ?? containerNo,
      heldBy: (src.heldBy as string | null | undefined) ?? null,
      heldByUserId: (src.heldByUserId as string | null | undefined) ?? null,
      expiresAt: (src.expiresAt as string | null | undefined) ?? null,
      canRelease: src.canRelease === true,
    }
    : null;

/** The hold carried on a BOX_RESERVED finding (preflight, Record, Save), if any. */
export const holdFromFindings = (findings: readonly GateFinding[] | null | undefined, containerNo: string | null) => {
  const f = (findings ?? []).find(x => x.code === 'BOX_RESERVED' && x.boxReservationId);
  return f ? holdOf(f as Partial<Record<keyof BoxHold, unknown>>, containerNo) : null;
};

/** True when a refusal is "another screen holds this box", at the top level or on a finding. */
export const isBoxReserved = (problem: ApiError) =>
  problem.extension<string>('code') === 'BOX_RESERVED'
  || (problem.extension<GateFinding[]>('findings') ?? []).some(f => f.code === 'BOX_RESERVED');

/** The hold on a BOX_RESERVED refusal: on the top level, else on its finding. */
export function holdFromProblem(problem: ApiError, containerNo: string | null): BoxHold | null {
  const top = holdOf({
    boxReservationId: problem.extension('boxReservationId'),
    heldBy: problem.extension('heldBy') ?? problem.extension('reservedByName'),
    heldByUserId: problem.extension('heldByUserId') ?? problem.extension('reservedBy'),
    expiresAt: problem.extension('expiresAt'),
    canRelease: problem.extension('canRelease'),
  }, containerNo);
  return top ?? holdFromFindings(problem.extension<GateFinding[]>('findings'), containerNo);
}

interface ByBoxHold extends BoxHold { isYours: boolean }

/**
 * Who holds this box right now — for a refusal that came back as words only,
 * and to refresh before releasing. Null when no screen holds it any more (404):
 * Record will simply go through.
 */
export async function findBoxHold(branchId: string, containerNo: string, draftId: string): Promise<BoxHold | null> {
  try {
    const h = await apiGet<ByBoxHold>(`${RESERVATIONS_PATH}/by-box?branchId=${encodeURIComponent(branchId)}`
      + `&containerNo=${encodeURIComponent(containerNo)}&draftId=${encodeURIComponent(draftId)}`);
    // Our own hold is not "another clerk's": the row's own remove gives it back.
    return h.isYours ? null : holdOf(h as unknown as Partial<Record<keyof BoxHold, unknown>>, containerNo);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/**
 * RELEASE ANOTHER SCREEN'S HOLD (tos.gate.hold.release). The other clerk's
 * screen loses the box; the release is on the audit trail with the reason.
 *
 * 204 also when it had already lapsed or been released; 404 when it is gone.
 * 403 HOLD_RELEASE_FORBIDDEN when the right was taken away since the page loaded.
 */
export const releaseHeldBox = (boxReservationId: string, draftId: string, reason: string) =>
  apiSend<void>('DELETE', `${RESERVATIONS_PATH}/${encodeURIComponent(boxReservationId)}?draftId=${encodeURIComponent(draftId)}`
    + (reason.trim() ? `&reason=${encodeURIComponent(reason.trim())}` : ''));

/* ── the Save ───────────────────────────────────────────────────────────── */

export interface TripBlind {
  containerNo: string;
  lineCode: string;
  customerCode?: string | null;
  equipmentTypeCode?: string | null;
  carrierRef?: string | null;
  agentCode?: string | null;
  remarks?: string | null;
}

export interface TripDamage {
  damageCode: string;
  locationCode?: string | null;
  componentCode?: string | null;
  quantity?: number | null;
  remarks?: string | null;
}

/**
 * A box of a truck that arrived with no paperwork (WALK_IN_ORDERS_PLAN §3).
 *
 * The clerk's two answers are the move's `direction` and this `fullEmpty`;
 * together they name the tenant's walk-in order type, so none is sent. The Save
 * raises ONE booking of it per truck, customer and line.
 *
 * On a PICK-UP the line and type come from the yard box, so both are left out;
 * on a drop-off they are the box's, falling back to the registry's owner.
 */
export interface TripWalkIn {
  fullEmpty: 'FULL' | 'EMPTY';
  customerCode: string;
  lineCode?: string | null;
  equipmentTypeCode?: string | null;
  remarks?: string | null;
}

export interface TripRow {
  /** The place this row fills. Absent on a walk-in box, which has no booking. */
  bookingContainerId?: string | null;
  /**
   * BLIND GATE IN. Kept in the type because the API still accepts it for one
   * release, but the gate screen no longer sends it: a box with no paperwork
   * is a `walkIn` row now, which names a customer and raises a real booking.
   */
  blind?: TripBlind | null;
  walkIn?: TripWalkIn | null;
  /**
   * R6: the clerk surveyed the box as it came in. True with no damages records
   * a CLEAN gate-in survey; listing damages implies it. Drop-offs only.
   */
  surveyed?: boolean | null;
  move: GateTransactionRequest;
  /** Drop-off rows only; a damage on a pick-up is a 400. */
  damages?: TripDamage[] | null;
  /** What the clerk read off the box, when it differs from what was booked. */
  equipmentTypeCode?: string | null;
  /** Sent on the SECOND Save, after the clerk agreed to the type change. */
  acceptTypeChange?: boolean | null;
  /**
   * THIS BOX'S OWN VAS TICKS (2026-12-08). Sent on EVERY row, `[]` when none:
   * as soon as any row carries `vas` the API charges per box and ignores the
   * truck-level list, which charged a VAS ticked on box 1 on box 2 as well.
   */
  vas?: string[];
}

export interface TripTruck {
  plate: string;
  trailerPlate?: string | null;
  haulierCode?: string | null;
  driverName?: string | null;
  driverLicence?: string | null;
  /** See GateTruckRequest.driverMobile — both endpoints take the same truck. */
  driverMobile?: string | null;
  laneCode?: string | null;
  arrivedAt?: string | null;
  truckCategoryCode?: string | null;
}

export interface TripPayment {
  /** Null name: the receipt is made out to the first row's customer (§23.1). */
  payer: { name: string | null; taxId: string | null; branchNo: string | null; address: string | null };
  payments: {
    channel: string; amount: number;
    tenderedAmount?: number | null; referenceNo?: string | null; bankName?: string | null;
  }[];
  /** The quote's cash total. A different one is a 409 "the price changed". */
  expectedTotal: number;
  withholdingTax?: boolean;
}

export interface TripSaveRequest {
  branchId: string;
  draftId: string;
  /** Gate In: the truck that arrived. Gate Out sends `truckVisitId` instead. */
  truck?: TripTruck | null;
  /** Gate Out: the visit being released against, so one arrival stays one visit. */
  truckVisitId?: string | null;
  rows: TripRow[];
  vas?: string[] | null;
  /** Gate In only — a pick-up is paid for when it is announced, not released. */
  payment?: TripPayment | null;
}

/** What became of one row. */
export type TripRowStatus = 'GATED' | 'PLANNED' | 'NOT_GATED' | string;

export interface TripRowResult {
  index: number;
  containerNo: string;
  /**
   * The gate ISSUED this number because the box arrived without one
   * (API 2026-10-18). `containerNo` is then NOID + 7 digits, and the clerk has
   * to write it on the box — nothing else identifies it.
   */
  containerNoWasMinted?: boolean;
  /** The place used — not necessarily the one sent, if it was switched. */
  bookingContainerId: string;
  orderNo: string;
  status: TripRowStatus;
  eirNo: string | null;
  gateTransactionId: string | null;
  eirPdfUrl: string | null;
  couponRef: string | null;
  reason: string | null;
  findings: GateFinding[] | null;
  surveyId: string | null;
  holdsApplied: string[] | null;
  /** A pick-up announced at Gate In, released later at Gate Out. */
  visitPickupId: string | null;
}

export interface TripReceipt {
  receiptId: string; receiptNo: string;
  subtotal: number; tax: number; total: number;
  withholdingTax: number; nett: number;
  currencyCode: string;
  pdfUrl: string;
  couponPdfUrl: string | null;
}

export interface TripSaveResult {
  tripSaveId: string;
  truckVisitId: string | null;
  visitNo: string | null;
  receipt: TripReceipt | null;
  rows: TripRowResult[];
  truckInPdfUrl: string | null;
  /** Set when nothing is left to collect: the truck is out. */
  truckLeftAt: string | null;
}

/**
 * The Save. The Idempotency-Key is the caller's to mint and to KEEP: the same
 * key resent after a timeout returns the same EIRs rather than gating a truck
 * twice. A new key is minted only for a genuinely new attempt — which is why
 * agreeing to a type change takes a fresh one.
 */
export const saveTrip = (body: TripSaveRequest, idempotencyKey: string, signal?: AbortSignal) =>
  apiSend<TripSaveResult>('POST', '/api/tos/gate/trips', body, idempotencyKey, signal);

/* ── what the Save can refuse with ──────────────────────────────────────── */

export interface TripRefusalRow {
  index: number;
  containerNo: string | null;
  orderNo?: string | null;
  findings?: GateFinding[] | null;
  bookedType?: string | null;
  keyedType?: string | null;
  canChange?: boolean | null;
  message?: string | null;
}

/**
 * A 409 from the Save, unpacked. `charged: false` on every one of them —
 * nothing was taken and nothing was created, so a retry is safe.
 */
export interface TripRefusal {
  code?: string | null;
  title?: string | null;
  charged?: boolean | null;
  rows?: TripRefusalRow[] | null;
}

/** Findings for one row of a refusal, by its index. */
export function refusalFindingsFor(refusal: TripRefusal | null, index: number): GateFinding[] {
  return refusal?.rows?.find(r => r.index === index)?.findings ?? [];
}

/* ── the lists the gate clerk may read ──────────────────────────────────── */

export interface GateVas {
  chargeCode: string;
  description: string;
  descriptionLocal: string | null;
  billTo: string;
  paymentTermCode: string | null;
  offeredOn: string;
  offeredOnMovements: string[];
}

/**
 * A VAS with its price, from the quote that priced the row (§23.2a).
 *
 * `outcome: UNPRICED` means no tariff prices it. Ticking one blocks the
 * receipt, so it is shown greyed with "no price" rather than hidden — a clerk
 * looking for washing needs to know it exists and why it cannot be sold.
 */
export interface VasOption {
  chargeCode: string;
  chargeName: string | null;
  billTo: string;
  paymentTermCode: string | null;
  ticked: boolean;
  outcome: string;
  unitRate: number | null;
  amount: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  currencyCode: string;
  scheduleNo: string | null;
  /**
   * The order type marks this VAS as default (2026-12-08). A LABEL ONLY — the
   * service the depot usually charges. It is never pre-ticked (owner ruling,
   * same day): the clerk ticks it when the service is done. Optional: an older
   * API omits it.
   */
  isDefault?: boolean;
  /**
   * The booking statement already carries this VAS for the box and move
   * (owner 2026-12-15). It is collected from the statement line — already in
   * `due` at the window — so a tick here would charge nothing more. Shown
   * greyed and unticked, "on the statement", and never sent in `vas=`.
   */
  onStatement?: boolean;
}

export const isVasSellable = (v: VasOption) => v.outcome !== 'UNPRICED';

/** The codes of a menu the statement already carries. */
export const vasOnStatement = (menu: readonly VasOption[]) =>
  new Set(menu.filter(v => v.onStatement).map(v => v.chargeCode));

export interface GateDamageCode {
  damageCode: string;
  description: string;
  severity: number;
  /** Puts the depot's damage hold on the box. */
  makesUnserviceable: boolean;
}

export interface GateDamageLists {
  damageCodes: GateDamageCode[];
  locations: string[];
  components: string[];
}

export const GATE_VAS_PATH = (orderTypeCode: string) =>
  `/api/tos/gate/vas?orderTypeCode=${encodeURIComponent(orderTypeCode)}`;
export const GATE_DAMAGE_CODES_PATH = '/api/tos/gate/damage-codes';

/* ── a pick-up announced at Gate In ─────────────────────────────────────── */

export interface VisitPickup {
  visitPickupId: string;
  bookingContainerId: string;
  orderNo: string;
  /** Null when the yard chooses the box — it is keyed at Gate Out. */
  containerNo: string | null;
  equipmentTypeCode: string | null;
  status: string;
  plannedAt: string;
  gateTransactionId: string | null;
  cancelReason: string | null;
  /**
   * The live coupon the box goes out on (Truck-IN register, owner 2026-12-11):
   * cash `<receiptNo>-<n>`, credit `AUTO-…`, waived `WAIVE-…`. Optional
   * because an API before that build does not send these four.
   */
  couponRef?: string | null;
  paymentChannel?: string | null;
  /** The ISSUED receipt behind the coupon; null for credit, waived, none, or a voided receipt. */
  receiptId?: string | null;
  receiptNo?: string | null;
}

export const isPlanned = (p: VisitPickup) => p.status === 'PLANNED';

/** A supervisor lets a truck leave without the box it came for (§25.4). */
export const cancelPickup = (visitId: string, visitPickupId: string, reason: string) =>
  apiSend<void>('POST', `/api/tos/gate/visits/${visitId}/pickups/${visitPickupId}/cancel`, { reason });

/**
 * CANCEL A TRUCK-IN (Truck-IN register, owner 2026-12-11). A truck came in to
 * pick up and will not: the server voids the cash receipt(s) behind its
 * pick-ups, cancels the pick-ups (the boxes are free again), cancels the walk-in
 * booking the gate raised for it, and closes the visit. Needs tos.gate.override,
 * plus revenue.receipt.void when the truck paid in cash.
 */
export interface CancelTruckInResult {
  truckVisitId: string;
  visitNo: string;
  cancelledContainerNos: string[];
  voidedReceiptNos: string[];
  cancelledOrderNos: string[];
}

export const CANCEL_TRUCK_IN_REASON_MIN = 5;
export const CANCEL_TRUCK_IN_REASON_MAX = 300;

export const cancelTruckIn = (visitId: string, reason: string) =>
  apiSend<CancelTruckInResult>('POST', `/api/tos/gate/visits/${visitId}/cancel-truck-in`, { reason });

export const departVisit = (visitId: string) =>
  apiSend<void>('POST', `/api/tos/gate/visits/${visitId}/depart`, {});

/* ── the truck's load limit ─────────────────────────────────────────────── */

/**
 * At most 45 ft each way: 1×40 or 2×20 (Vector GateIn.cs:1366, §23.1).
 *
 * Checked here as well as at the server — a clerk should learn that the third
 * box will not fit while they are keying it, not after pressing Save on a truck
 * that is already at the barrier.
 */
export function overTruckLimit(sizes: string[]): boolean {
  const feet = sizes.reduce((n, s) => n + (s.startsWith('4') ? 40 : s.startsWith('2') ? 20 : 0), 0);
  return feet > 45;
}

export const TRUCK_LIMIT_NOTE = 'A truck carries 1 × 40 ft or 2 × 20 ft each way.';
