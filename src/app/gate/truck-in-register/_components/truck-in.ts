import type { VisitPickup } from '@/lib/api/gate-trips';
import type { TruckVisit } from '@/lib/api/tos';

/**
 * TRUCK-IN REGISTER (UI_PROMPT_TRUCK_IN_REGISTER, owner 2026-12-11): the trucks
 * that came in to pick up a box. These are the row rules the page and its
 * actions share.
 */

export type TruckInVisit = TruckVisit & { pickups?: VisitPickup[] | null };

export type TruckInTab = 'WAITING' | 'ANY';

export type TruckInStatus = 'WAITING' | 'COLLECTED' | 'CANCELLED' | 'LEFT';

export const pickupsOf = (v: TruckInVisit): VisitPickup[] => v.pickups ?? [];

/**
 * Waiting: still in, with a box to collect. Collected: a box went out on it.
 * Cancelled: every pick-up was cancelled. Anything else (left with nothing
 * planned and nothing released) reads as Left.
 */
export function truckInStatus(v: TruckInVisit): TruckInStatus {
  const ps = pickupsOf(v);
  if (!v.gateOutAt && ps.some(p => p.status === 'PLANNED')) return 'WAITING';
  if (ps.some(p => p.status === 'RELEASED')) return 'COLLECTED';
  if (ps.length > 0 && ps.every(p => p.status === 'CANCELLED')) return 'CANCELLED';
  return 'LEFT';
}

export const STATUS_LABEL: Record<TruckInStatus, string> = {
  WAITING: 'Waiting', COLLECTED: 'Collected', CANCELLED: 'Cancelled', LEFT: 'Left',
};

export const STATUS_BADGE: Record<TruckInStatus, string> = {
  WAITING: 'gecko-badge-info', COLLECTED: 'gecko-badge-success', CANCELLED: 'gecko-badge-error', LEFT: 'gecko-badge-gray',
};

/** When the truck came through the gate; the arrival when the gate-in is not recorded. */
export const inAt = (v: TruckInVisit) => v.gateInAt ?? v.arrivedAt;

/** Gate Out opened on this truck, its boxes filled in. Nothing is released by opening it. */
export const gateOutPath = (truckVisitId: string) => `/gate/eir-out?visit=${encodeURIComponent(truckVisitId)}`;

/** From here a waiting truck may well have left already: Gate Out says so, and the truck list turns amber. */
export const LONG_WAIT_MINUTES = 12 * 60;

/** Minutes the truck has been waiting, or null once it has left. */
export function waitingMinutes(v: TruckInVisit, now: number): number | null {
  if (v.gateOutAt) return null;
  const at = Date.parse(inAt(v));
  return Number.isNaN(at) ? null : Math.max(0, Math.floor((now - at) / 60_000));
}

/** Amber after 2 h, red after 4 h. */
export const waitingTone = (minutes: number) => (minutes >= 240 ? 'late' : minutes >= 120 ? 'long' : 'ok');

export const formatWait = (minutes: number) =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;

/** How one pick-up was paid, as the Payment column says it. */
export type PickupPayment =
  | { kind: 'cash'; receiptNo: string; receiptId: string }
  | { kind: 'credit' }
  | { kind: 'waived' }
  | { kind: 'other'; label: string }
  | { kind: 'none' };

export function paymentOf(p: VisitPickup): PickupPayment {
  const ref = p.couponRef?.toUpperCase() ?? '';
  const channel = p.paymentChannel?.toUpperCase() ?? '';
  if (p.receiptId && p.receiptNo) return { kind: 'cash', receiptNo: p.receiptNo, receiptId: p.receiptId };
  if (channel === 'CREDIT' || ref.startsWith('AUTO-')) return { kind: 'credit' };
  if (channel === 'WAIVED' || ref.startsWith('WAIVE-')) return { kind: 'waived' };
  // A cash coupon whose receipt has since been voided: the channel, nothing to print.
  if (channel) return { kind: 'other', label: channel.toLowerCase() };
  return { kind: 'none' };
}

/** The truck's receipts, one each, in pick-up order, with the boxes each pays for. */
export function receiptsOf(v: TruckInVisit): { receiptId: string; receiptNo: string; containers: string[] }[] {
  const out = new Map<string, { receiptId: string; receiptNo: string; containers: string[] }>();
  for (const p of pickupsOf(v)) {
    const pay = paymentOf(p);
    if (pay.kind !== 'cash') continue;
    const r = out.get(pay.receiptId) ?? { receiptId: pay.receiptId, receiptNo: pay.receiptNo, containers: [] };
    if (p.containerNo && !r.containers.includes(p.containerNo)) r.containers.push(p.containerNo);
    out.set(pay.receiptId, r);
  }
  return [...out.values()];
}
