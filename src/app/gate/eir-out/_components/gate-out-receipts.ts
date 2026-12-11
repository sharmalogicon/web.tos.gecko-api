import { useCallback, useRef, useState } from 'react';
import { apiGet } from '@/lib/api/client';
import { receiptByNo } from '@/lib/api/cash-bills';
import { preflightPath, type GateCoupon, type GatePreflight } from '@/lib/api/tos';
import type { ReleaseRow } from './gate-out-draft';

/**
 * REPRINTS FOR A TRUCK WAITING TO GO OUT (UI_PROMPT_GATE_OUT_REPRINTS, owner 2026-12-11).
 *
 * A truck in the yard sometimes needs its receipt or coupon slip again before
 * the box is loaded. There is no "receipts of this visit" endpoint, but each
 * pick-up's gate preflight names the coupon it will spend, and a cash coupon's
 * ref is `<receiptNo>-<n>`, so the receipt is the ref without its last `-<digits>`.
 * `AUTO-` coupons are credit and `WAIVE-` ones waived: neither has a receipt.
 *
 * Read-only. It never touches the release rows, so a reprint cannot change
 * what the clerk has keyed for the gate out.
 */

/** What paid for one pick-up box. */
export type BoxPayment =
  | { kind: 'cash'; receiptNo: string; receiptId: string }
  | { kind: 'credit' };

/** One receipt on the truck, with the containers it pays for. */
export interface TruckReceipt { receiptNo: string; receiptId: string; containers: string[] }

/** `CAKTC261200011-1` → `CAKTC261200011`; null for a credit or waived coupon. */
export function receiptNoOf(coupon: GateCoupon | null | undefined): string | null {
  const ref = coupon?.couponRef?.trim().toUpperCase();
  if (!ref || ref.startsWith('AUTO-') || ref.startsWith('WAIVE-')) return null;
  const no = ref.replace(/-\d+$/, '');
  return no && no !== ref ? no : null;
}

const isCredit = (coupon: GateCoupon | null | undefined) =>
  !!coupon?.couponRef?.trim().toUpperCase().startsWith('AUTO-');

/**
 * Resolves the receipts of one truck's pick-ups. `resolve` takes the rows as the
 * visit was read; `learn` takes a preflight the form ran itself (a box keyed
 * where the yard chose it), so that box gets its link without another preflight.
 * A receipt the caller may not open (403) or that no longer exists (404) is left
 * out without a word: the clerk who cannot reprint it is not told about it.
 */
export function useGateOutReceipts(branchId: string, mayCollect: boolean) {
  const [byRow, setByRow] = useState<Record<string, BoxPayment>>({});
  const [loading, setLoading] = useState(false);
  /** The visit being resolved; an answer for an earlier truck is dropped. */
  const visitRef = useRef<string | null>(null);
  /** receiptNo → receiptId (null: not printable), per visit. */
  const idsRef = useRef<Map<string, Promise<string | null>>>(new Map());

  const idOf = useCallback((receiptNo: string) => {
    let id = idsRef.current.get(receiptNo);
    if (!id) {
      // A coupon ref keeps naming the receipt the cash was first taken on; once that
      // receipt is split or voided it is not the paper to hand over, so it is left out.
      id = receiptByNo(receiptNo).then(r => (r.status === 'ISSUED' ? r.receiptId ?? null : null), () => null);
      idsRef.current.set(receiptNo, id);
    }
    return id;
  }, []);

  const paymentOf = useCallback(async (coupon: GateCoupon | null | undefined): Promise<BoxPayment | null> => {
    if (isCredit(coupon)) return { kind: 'credit' };
    const no = receiptNoOf(coupon);
    if (!no || !mayCollect) return null;
    const receiptId = await idOf(no);
    return receiptId ? { kind: 'cash', receiptNo: no, receiptId } : null;
  }, [idOf, mayCollect]);

  const reset = useCallback(() => {
    visitRef.current = null;
    idsRef.current = new Map();
    setByRow({});
    setLoading(false);
  }, []);

  const resolve = useCallback(async (truckVisitId: string, rows: ReleaseRow[]) => {
    visitRef.current = truckVisitId;
    idsRef.current = new Map();
    setByRow({});
    const planned = rows.filter(r => r.containerNo.trim() && !r.releasedEirNo);
    if (!branchId || planned.length === 0) { setLoading(false); return; }
    setLoading(true);
    const found = await Promise.all(planned.map(async r => {
      try {
        const answer = await apiGet<GatePreflight>(preflightPath({
          branchId, containerNo: r.containerNo.trim().toUpperCase(), direction: 'OUT', truckVisitId,
        }));
        return [r.key, await paymentOf(answer.coupon)] as const;
      } catch {
        return [r.key, null] as const;
      }
    }));
    if (visitRef.current !== truckVisitId) return;
    setByRow(Object.fromEntries(found.filter(([, p]) => p !== null)) as Record<string, BoxPayment>);
    setLoading(false);
  }, [branchId, paymentOf]);

  const learn = useCallback(async (truckVisitId: string, rowKey: string, answer: GatePreflight) => {
    const payment = await paymentOf(answer.coupon);
    if (visitRef.current !== truckVisitId) return;
    setByRow(cur => {
      const next = { ...cur };
      if (payment) next[rowKey] = payment; else delete next[rowKey];
      return next;
    });
  }, [paymentOf]);

  return { byRow, loading, resolve, learn, reset };
}

/** The truck's receipts, one entry each, in the order the boxes are listed. */
export function truckReceipts(rows: ReleaseRow[], byRow: Record<string, BoxPayment>): TruckReceipt[] {
  const out = new Map<string, TruckReceipt>();
  for (const r of rows) {
    const p = byRow[r.key];
    if (p?.kind !== 'cash') continue;
    const entry = out.get(p.receiptNo) ?? { receiptNo: p.receiptNo, receiptId: p.receiptId, containers: [] };
    const box = r.containerNo.trim().toUpperCase();
    if (box && !entry.containers.includes(box)) entry.containers.push(box);
    out.set(p.receiptNo, entry);
  }
  return [...out.values()];
}
