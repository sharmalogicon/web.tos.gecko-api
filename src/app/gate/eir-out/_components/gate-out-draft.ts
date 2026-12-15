/**
 * GATE OUT — releasing what Gate In planned.
 *
 * A pick-up happens twice (§25). Gate In ANNOUNCES it: the money is taken, no
 * EIR is written, and the box is held for that truck for 24 hours. Gate Out
 * RELEASES it against the truck's own visit.
 *
 * So this screen does not choose what leaves. It shows the truck in front of
 * the clerk and the pick-ups that truck came for, and the clerk confirms the
 * box actually loaded. For an empty pick-up the yard chooses the box, so the
 * number is keyed here for the first time — the booking follows it (§24
 * write-back) and the server checks it at the barrier.
 *
 * No money is taken here, and `POST /gate/transactions` is never called: the
 * release is one `POST /gate/trips` carrying `truckVisitId`, so one arrival
 * stays one visit.
 */
import type { GateFinding, GatePreflight } from '@/lib/api/tos';
import { textOrNull } from '@/lib/api/tos';
import type { TripRow, VisitPickup } from '@/lib/api/gate-trips';
import type { ApiError } from '@/lib/api/problem';
import { DEFAULT_CONDITION, backDateIssue } from '../../eir-in/_components/visit-moves';
import { formatDateTime } from '@/lib/format';

/** The truck, read off its visit. Nothing here is typed by the clerk. */
export interface GateOutTruck {
  truckVisitId: string;
  visitNo: string;
  truckPlate: string;
  trailerPlate: string;
  haulierCode: string;
  driverName: string;
  driverMobile: string;
  truckCategoryCode: string;
}

export const blankGateOutTruck = (): GateOutTruck => ({
  truckVisitId: '', visitNo: '', truckPlate: '', trailerPlate: '',
  haulierCode: '', driverName: '', driverMobile: '', truckCategoryCode: '',
});

/** One planned pick-up, as the clerk works it. */
export interface ReleaseRow {
  key: string;
  pickup: VisitPickup;

  /**
   * The box actually loaded.
   *
   * Pre-filled from the plan when Gate In named one. Where the yard chooses it
   * is blank and keyed here — and it may legitimately differ from what was
   * planned, because the yard gives whichever box of that type is to hand.
   */
  containerNo: string;

  sealNo1: string;
  sealNo2: string;
  conditionCode: string;
  gradeCode: string;
  remarks: string;

  /** What preflight said about letting this box out. */
  known: GatePreflight | null;
  looking: boolean;
  findings: GateFinding[];
  error: ApiError | null;

  /** Set once the Save has released it. */
  releasedEirNo: string | null;
  releasedPdfUrl: string | null;
}

let seq = 0;
export const rowFor = (pickup: VisitPickup): ReleaseRow => ({
  key: `r${++seq}-${pickup.visitPickupId.slice(0, 8)}`,
  pickup,
  containerNo: pickup.containerNo ?? '',
  sealNo1: '', sealNo2: '',
  // AV, as at Gate In: the clerk changes it only when something is wrong (owner, 2026-10-09).
  conditionCode: DEFAULT_CONDITION, gradeCode: '', remarks: '',
  known: null, looking: false, findings: [], error: null,
  releasedEirNo: null, releasedPdfUrl: null,
});

/** The yard picks the box, so Gate In never named one. */
export const yardChooses = (r: ReleaseRow) => !r.pickup.containerNo;

/**
 * What stops this row being released.
 *
 * Only the shape is checked here — whether the box may actually leave is the
 * server's to say, and it says so in `findings`. A BLOCK finding holds the
 * Save, because releasing a box the barrier refused is the one mistake this
 * screen cannot undo.
 */
export function releaseIssues(r: ReleaseRow): string[] {
  const issues: string[] = [];
  if (!r.containerNo.trim()) issues.push('Container no.');
  if (isBlocked(r)) issues.push('A refusal to clear');
  return issues;
}

export const isBlocked = (r: ReleaseRow) => r.findings.some(f => f.severity === 'BLOCK');

/**
 * BACK-DATING A GATE-OUT (owner 2026-12-15).
 *
 * The clerk keys yesterday's paper as readily as the truck in front of them,
 * so the release carries the time the box actually left, not the time it was
 * keyed. The server stamps "now" only when no time is sent, which is what this
 * screen used to do for every release.
 *
 * As at Gate In there is no floor on how far back, only three refusals, all
 * also the server's (POST /gate/trips, rows[i].move.transactionAt):
 *   - in the future (beyond the 5-minute grace)
 *   - before the truck itself came in: a box cannot leave on a truck not yet there
 *   - not later than the box's own last movement (preflight lastMovementAt)
 */
export function gateOutClockIssue(value: string, arrivedAt: string | null, now: Date = new Date()): string | null {
  const plain = backDateIssue(value, now);
  if (plain) return plain;
  if (!arrivedAt) return null;
  const at = new Date(value);
  const came = new Date(arrivedAt);
  if (Number.isNaN(came.getTime()) || at.getTime() >= Math.floor(came.getTime() / 60_000) * 60_000) return null;
  return `The truck came in at ${formatDateTime(arrivedAt)}. A box cannot leave on it before then.`;
}

/** The box's own history: a gate-out must be later than its last movement. */
export function rowClockIssue(r: ReleaseRow, value: string): string | null {
  const last = r.known?.lastMovementAt ?? r.known?.inYard?.lastEventAt;
  if (!last || !value.trim()) return null;
  const at = new Date(value);
  const previous = new Date(last);
  if (Number.isNaN(at.getTime()) || Number.isNaN(previous.getTime()) || at.getTime() > previous.getTime()) return null;
  const earliest = new Date((Math.floor(previous.getTime() / 60_000) + 1) * 60_000);
  return `${r.containerNo || 'This box'} last moved at ${formatDateTime(last)}; the earliest gate-out is ${formatDateTime(earliest.toISOString())}.`;
}

/** One release, as the Save wants it. No truck block: the visit names it. */
export function releaseToTripRow(r: ReleaseRow, branchId: string, transactionAt: string | null): TripRow {
  return {
    bookingContainerId: r.pickup.bookingContainerId,
    move: {
      branchId,
      // The clerk's gate time for the whole truck; null lets the server stamp now.
      transactionAt,
      containerNo: r.containerNo.trim().toUpperCase(),
      direction: 'OUT',
      tripType: 'PICK_UP_CONT',
      conditionCode: textOrNull(r.conditionCode),
      gradeCode: textOrNull(r.gradeCode),
      remarks: textOrNull(r.remarks),
      seals: [
        { sealNo: r.sealNo1, sealType: 'TERMINAL' },
        { sealNo: r.sealNo2, sealType: 'LINE' },
      ]
        .filter(s => s.sealNo.trim())
        .map(s => ({ sealNo: s.sealNo.trim().toUpperCase(), sealType: s.sealType, isIntact: true })),
    },
  };
}
