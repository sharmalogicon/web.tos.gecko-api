"use client";
import React, { useCallback, useMemo, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { DEFAULT_TRUCK_CATEGORY, useTruckCategories } from '@/lib/api/lookups';
import { useToast } from '@/components/ui/Toast';
import { apiGet } from '@/lib/api/client';
import { ApiError } from '@/lib/api/problem';
import { useFacility } from '@/lib/api/facility';
import { useSession } from '@/lib/auth/session';
import { AccessPending } from '@/components/ui/AccessPending';
import { RIGHTS } from '@/lib/auth/rights';
import {
  preflightPath,
  type GateFinding, type GatePreflight,
} from '@/lib/api/tos';
import {
  findBoxHold, holdFromProblem, isBoxReserved, overTruckLimit, releaseHeldBox, reserveBox, saveTrip, vasOnStatement,
  type BoxHold, type TripRefusalRow, type TripSaveResult, type VasOption,
} from '@/lib/api/gate-trips';
import { Modal } from '@/components/ui/Modal';
import { TruckVisitCard } from './_components/TruckVisitCard';
import { MoveCard } from './_components/MoveCard';
import { GatePaymentPanel } from './_components/GatePaymentPanel';
import { TypeChangeDialog } from './_components/TypeChangeDialog';
import { SavedTripPanel } from './_components/SavedTripPanel';
import { GateSaveOverlay, useGateSave } from '../_components/useGateSave';
import type { BookableBox } from '../_components/BookingPicker';
import {
  useWalkInOrderTypes, walkInOrderTypeFor, type WalkInBox,
} from '@/lib/api/walk-in';
import { instantFromLocalInput, localInputValue } from '@/lib/format';
import {
  DEFAULT_CONDITION, MODE_LABELS, backDateIssue, beforeLastMoveIssue, blankMove, boxLooksRight,
  canSaveAgain, chargeNote, derivedMode, isPriced, moveToTripRow,
  normaliseBox, priceSigOf, truckPriceSig, vasToCharge,
  type MoveDraft, type QuoteLineLike, type SettledLike, type TruckDetails,
} from './_components/visit-moves';
import { ErrorBanner } from '@/components/ui/ErrorBanner';

/**
 * GATE IN — one truck, every box on it, one Save.
 *
 * RECORD DOES NOT COMMIT. It holds the place the box will fill and prices the
 * row. Nothing is written and no money is taken until Save, which puts the
 * whole truck through in a single call — so a truck can never end up half
 * gated, and a refused box can be fixed without unpicking the others.
 *
 * A PICK-UP IS ANNOUNCED HERE, NOT RELEASED (§25). Its money is taken now, no
 * EIR is written, and the row comes back PLANNED with a coupon. The box is held
 * for this truck for 24 hours and released at Gate Out against the same visit.
 * A truck that comes only to collect still gets its visit here.
 *
 * `POST /gate/transactions` is not called from this screen at all any more.
 */
/**
 * One box as the window quote answers it. `nextMovementCode` is the step being
 * priced — the field whose absence from the old call was the whole bug.
 */
interface QuoteBox {
  bookingContainerId: string | null;
  nextMovementCode: string | null;
  /**
   * The box's stay, which is what storage is priced off. The window has
   * answered these all along; `/window/preview` fills them for a walk-in too
   * since 2026-11-01, where they used to be null.
   */
  inAt?: string | null;
  stayDays?: number | null;
  due?: QuoteLineLike[];
  billedLater?: QuoteLineLike[];
  noPrice?: QuoteLineLike[];
  /** Charges already paid in advance or waived — listed, never totalled. */
  tried?: SettledLike[];
  vasMenu?: VasOption[];
  note?: string | null;
  total?: number;
}

interface WindowQuote {
  boxes?: QuoteBox[];
  total?: number;
  tax?: number;
}

/**
 * The `tried` outcomes that change what the clerk DOES, as opposed to the ones
 * that are the quote's own arithmetic.
 *
 * CUSTOMER_ON_CREDIT: nothing to collect, it goes on the account.
 * CREDIT_LIMIT_REACHED: the customer is normally on credit but is at or over
 * its limit, so this truck pays cash after all \u2014 the one case where a clerk
 * who expects to collect nothing has to collect something.
 */
const MONEY_NOTES = ['CUSTOMER_ON_CREDIT', 'CREDIT_LIMIT_REACHED'];

/**
 * A row the quote can answer for: a booked place, or a walk-in with an order
 * type from its two answers, a customer, a box type and a well-formed number.
 * Anything less is not sent to the quote: it would only come back as a red
 * "could not price" on a row the clerk is still keying.
 */
function canQuote(m: MoveDraft, walkInTypes: Parameters<typeof walkInOrderTypeFor>[0]): boolean {
  if (m.bookingContainerId) return !!m.orderNo;
  return m.isWalkIn && !!walkInOrderTypeFor(walkInTypes, m.trip, m.fullEmpty)
    && !!m.customerCode.trim() && !!m.equipmentTypeCode.trim() && boxLooksRight(m.containerNo);
}

export default function GateInPage() {
  const { canAt, permissionsReady } = useSession();
  const { branch } = useFacility();
  const toast = useToast();
  const branchId = branch?.branchId ?? '';
  /** One right per button (owner 2026-12-26): view opens the page, create saves. */
  const mayView = canAt(RIGHTS.gate.view, branchId);
  const mayRecord = canAt(RIGHTS.gate.create, branchId);
  /** Without the back-date right the gate time stays read-only on "now". */
  const mayBackdate = canAt(RIGHTS.gate.backdate, branchId);
  /**
   * Did the clerk touch the gate time? When not, the Save sends no
   * transactionAt and the server uses its own "now": a form left open for
   * twenty minutes must not read as a back-dated move.
   */
  const [clockChanged, setClockChanged] = useState(false);

  /** One draft per truck. It names the places this clerk is holding. */
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  const [truck, setTruck] = useState<TruckDetails>(() => ({
    plate: '', trailerPlate: '', haulierCode: '', driverName: '',
    driverLicenceNo: '', driverMobile: '', truckCategoryCode: '',
    // The clock on the wall beside the clerk, not UTC.
    transactionAt: localInputValue(),
  }));
  const [moves, setMoves] = useState<MoveDraft[]>([]);
  /**
   * The tenant's walk-in order types, read once when the screen opens.
   *
   * There are at most four — one per Drop off / Pick up × Empty / Full — and
   * the clerk's toggles are answered from this list in memory. A combination
   * the tenant has not set up is a disabled toggle, not a refused Save.
   */
  const { data: walkInTypes } = useWalkInOrderTypes(Boolean(branchId));
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [visit, setVisit] = useState<{ truckVisitId: string; visitNo: string } | null>(null);
  const [result, setResult] = useState<TripSaveResult | null>(null);

  const [truckError, setTruckError] = useState<ApiError | null>(null);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [typeAsk, setTypeAsk] = useState<TripRefusalRow[] | null>(null);
  /** The Save in flight: its overlay text, its one automatic resend, and the clerk's way to stop waiting. */
  const { active: saving, message: savingMessage, run: runSave, cancel: cancelSave, isBusy: saveBusy } = useGateSave();
  /** The payment panel: where a PAYMENT_REQUIRED refusal takes the clerk. */
  const paymentRef = React.useRef<HTMLElement>(null);

  const [payerName, setPayerName] = useState('');

  /**
   * THE TRUCK THAT TURNS UP IS AN 18-WHEELER (owner, 2026-10-08). Starting on
   * "Depot default" meant the clerk set the same value on every truck all day.
   *
   * DERIVED, not written into state: if this depot's code list does not carry
   * `18_WHEEL` the fallback is nothing at all, and the API is never sent a code
   * it would refuse. The clerk choosing anything overrides it, including going
   * back to the depot default.
   */
  const { categories } = useTruckCategories();
  const truckCategoryCode = truck.truckCategoryCode
    || (categories.some(c => c.code === DEFAULT_TRUCK_CATEGORY) ? DEFAULT_TRUCK_CATEGORY : '');
  const [wht, setWht] = useState(false);

  const patchMove = useCallback((key: string, patch: Partial<MoveDraft>) => {
    setMoves(rows => rows.map(m => (m.key === key ? { ...m, ...patch } : m)));
  }, []);

  const takenBoxes = moves.map(m => m.bookingContainerId).filter(Boolean);
  // A truck is ready when it has a plate AND a haulier: every truck at the
  // barrier belongs to someone, and the charge terms follow the haulier
  // (owner, 2026-10-09).
  const truckReady = truck.plate.trim().length > 0 && truck.haulierCode.trim().length > 0;
  const pending = moves.filter(m => !m.result);

  // What the clerk owes, from the rows the quote priced.
  const cashTotal = pending.reduce((n, m) => n + m.quoteTotal, 0);
  const cashTax = pending.reduce((n, m) => n + m.quoteTax, 0);
  // Withholding is 3% of the amount before VAT; the customer pays the rest.
  const whtAmount = wht ? Math.round((cashTotal - cashTax) * 3) / 100 : 0;
  const nett = Math.round((cashTotal - whtAmount) * 100) / 100;

  /**
   * THE SAVE WAITS FOR THE PRICES (KORAKIT 2026-12-18, FBIU0042093).
   *
   * A row starts at ฿0 and gets its price when its quote answers. A Save sent
   * in between carried `payment: null` and gated a box with ฿450 owing. So
   * `cashTotal` is trusted only when every row's last quote answered for the row
   * exactly as it stands (`isPriced`), and no quote is still on its way.
   */
  const truckSig = truckPriceSig(moves, truck.haulierCode, truckCategoryCode);
  /** A row the quote can answer for: a booked place, or a walk-in with enough to quote. */
  const priceable = (m: MoveDraft) => canQuote(m, walkInTypes);
  const allPriced = pending.every(m => !m.pricing && isPriced(m, truckSig));
  /** The button says "Pricing…": a quote is out, or one is about to be asked. */
  const awaitingPrice = pending.some(m => m.pricing || (priceable(m) && !isPriced(m, truckSig)));
  /** A row that cannot be quoted yet: no booking picked, or a walk-in still missing a box or type. */
  const cannotPrice = pending.some(m => !m.pricing && !priceable(m) && !isPriced(m, truckSig));

  const overLimit = overTruckLimit(moves.filter(m => m.trip === 'DROP_OFF_CONT').map(m => m.size))
    || overTruckLimit(moves.filter(m => m.trip === 'PICK_UP_CONT').map(m => m.size));

  const addMove = (trip: MoveDraft['trip']) => {
    const row = blankMove(trip);
    setMoves(rows => [...rows, row]);
    setOpenKey(row.key);
  };

  /**
   * A truck with no paperwork. Opens on Drop off + Empty, which is what nearly
   * every walk-in is — a customer returning an empty — and what BLIND GATE IN
   * used to be before it was replaced (owner 2026-10-12).
   */
  const addWalkIn = () => {
    const row = blankMove('DROP_OFF_CONT', { isWalkIn: true, fullEmpty: 'EMPTY' });
    setMoves(rows => [...rows, row]);
    setOpenKey(row.key);
  };

  /** The row found no booking: it is a walk-in, and keeps whatever was keyed. */
  const makeWalkIn = (key: string) => patchMove(key, {
    isWalkIn: true,
    fullEmpty: moves.find(m => m.key === key)?.fullEmpty ?? 'EMPTY',
  });

  /**
   * The clerk chose a yard box for a walk-in PICK-UP.
   *
   * Its line and type come with it and are not asked for again: the yard is the
   * authority on both, and a second copy on this screen could only disagree.
   */
  const pickWalkInBox = (key: string, box: WalkInBox) => patchMove(key, {
    containerNo: box.containerNo,
    lineCode: box.lineCode,
    equipmentTypeCode: box.equipmentTypeCode ?? '',
    gradeCode: box.gradeCode ?? '',
    conditionCode: box.conditionCode || DEFAULT_CONDITION,
    positionText: box.positionText ?? '',
  });

  /**
   * R5, max boxes per truck: the walk-in rows already on this truck, counted by
   * the order type their answers name.
   *
   * The API refuses the whole Save with `rows` ("takes at most N box(es) per
   * truck"), which arrives after the truck is at the barrier and names no row.
   * Counting here lets the row that is over say so.
   */
  const walkInByOrderType = moves.reduce<Record<string, number>>((n, m) => {
    if (!m.isWalkIn) return n;
    const code = walkInOrderTypeFor(walkInTypes, m.trip, m.fullEmpty)?.orderTypeCode;
    if (code) n[code] = (n[code] ?? 0) + 1;
    return n;
  }, {});

  /**
   * What this row would cost, and what else could be sold on it.
   *
   * One call answers both: the quote returns the VAS menu for the box's next
   * movement, each item priced as if ticked (§23.2a), so the panel needs no
   * second request.
   */
  /**
   * Price the truck.
   *
   * `/window/preview` prices the ORDER TYPE'S FIRST STEP on a dummy booking. For
   * a box already on a booking that is the wrong move: a pick-up sitting at
   * MTY_OUT was priced as the MTY_IN drop-off, which prices at nothing — so the
   * panel showed 0.00, the Save carried no payment, and the desktop charged
   * S-002 280.37 + 19.63 VAT for the same box. Preview is right only for a
   * WALK-IN box, which has no booking and therefore no next step to read.
   *
   * So a booked row is priced through `/window/bookings`, which answers each
   * box at its own `nextMovementCode`. One call per booking on the truck, each
   * naming the others in `sameTruckAs` so the truck's gate charge is counted
   * ONCE across the visit rather than once per booking.
   *
   * It is also the pricing the SAVE uses, so `expectedTotal` now matches what
   * was shown and the Save stops answering 409 "the price changed".
   */
  const priceTruck = useCallback(async (start: MoveDraft[]): Promise<Record<string, VasOption[]>> => {
    /** Each row's VAS menu as the LAST quote answered it, by row key. */
    const menus: Record<string, VasOption[]> = {};
    if (!branchId) return menus;

    // What this quote is FOR, stamped on each row when it answers.
    const sigNow = truckPriceSig(start, truck.haulierCode, truckCategoryCode);
    const quote = async (rows: MoveDraft[]) => {
    const booked = rows.filter(m => m.bookingContainerId && m.orderNo);
    // No booking: a walk-in. Preview is right for it — it has no next step
    // to read, and the order type its two answers name is the first step.
    const walkIns = rows.filter(m => !m.bookingContainerId && canQuote(m, walkInTypes));
    for (const m of [...booked, ...walkIns]) patchMove(m.key, { pricing: true });
    const answered = (m: MoveDraft) => ({ pricing: false, pricedSig: priceSigOf(m, sigNow) });

    const byOrder = new Map<string, MoveDraft[]>();
    for (const m of booked) byOrder.set(m.orderNo, [...(byOrder.get(m.orderNo) ?? []), m]);
    const orderNos = [...byOrder.keys()];

    await Promise.all([
      ...orderNos.map(async orderNo => {
        const group = byOrder.get(orderNo) ?? [];
        const p = new URLSearchParams({ orderNo });
        if (truckCategoryCode) p.set('truckCategoryCode', truckCategoryCode);
        if (truck.haulierCode) p.set('haulierCode', truck.haulierCode);
        for (const m of group) p.append('bookingContainerIds', m.bookingContainerId);
        // The gate charge belongs to the TRUCK, not to each booking on it.
        for (const other of orderNos.filter(o => o !== orderNo)) p.append('sameTruckAs', other);
        for (const v of new Set(group.flatMap(vasToCharge))) p.append('vas', v);
        try {
          const q = await apiGet<WindowQuote>(`/api/revenue/window/bookings?${p}`);
          for (const m of group) {
            const box = (q.boxes ?? []).find(b => b.bookingContainerId === m.bookingContainerId);
            menus[m.key] = box?.vasMenu ?? [];
            // A VAS the statement now carries comes off the clerk's ticks: it is
            // collected from the statement line, never ticked here as well.
            const onStatement = vasOnStatement(box?.vasMenu ?? []);
            patchMove(m.key, {
              ...(onStatement.size > 0 ? { vasTicked: m.vasTicked.filter(c => !onStatement.has(c)) } : {}),
              due: box?.due ?? [],
              billedLater: box?.billedLater ?? [],
              noPrice: box?.noPrice ?? [],
              // SETTLED is "already paid for"; the other two are "who pays".
              // The rest of `tried` is the quote's own working and already shows
              // up as due or no-price lines.
              settled: (box?.tried ?? []).filter(t => t.outcome === 'SETTLED'),
              moneyNotes: (box?.tried ?? []).filter(t => MONEY_NOTES.includes(t.outcome)),
              // Storage the quote worked out and charged nothing for — the box
              // is inside its free days. Kept so the card can say so.
              pricedZero: (box?.tried ?? []).filter(t => t.outcome === 'PRICED_ZERO'),
              inAt: box?.inAt ?? null,
              stayDays: box?.stayDays ?? null,
              vasMenu: box?.vasMenu ?? [],
              quoteNote: box?.note ?? null,
              quoteError: box ? null : 'The quote did not answer for this box.',
              // The box's own total, so a truck of several boxes adds up once.
              quoteTotal: box?.total ?? 0,
              quoteTax: 0,
              // What the server says the next step is — the move being priced.
              movementCode: box?.nextMovementCode || m.movementCode,
              ...answered(m),
            });
          }
          // VAT and the gate charge are answered once per booking, so the
          // booking-level tax is carried on its FIRST box rather than repeated.
          if (group[0]) patchMove(group[0].key, { quoteTax: q.tax ?? 0 });
        } catch (e) {
          const err = e instanceof ApiError ? e : new ApiError(0, 'The Gecko API did not answer.');
          for (const m of group) {
            patchMove(m.key, {
              due: [], billedLater: [], noPrice: [], settled: [], moneyNotes: [], pricedZero: [],
              inAt: null, stayDays: null, quoteTotal: 0, quoteTax: 0,
              quoteError: err.title || err.message,
              ...answered(m),
            });
          }
        }
      }),

      ...walkIns.map(async m => {
        const p = new URLSearchParams({ branchId });
        const add = (k: string, v: string) => { if (v.trim()) p.set(k, v.trim()); };
        // Derived, never a copy held on the row: the toggles are the truth
        // and a stale code here would price the wrong move.
        add('orderTypeCode', walkInOrderTypeFor(walkInTypes, m.trip, m.fullEmpty)?.orderTypeCode ?? m.orderTypeCode);
        add('lineCode', m.lineCode);
        add('customerCode', m.customerCode);
        add('agentCode', m.agentCode);
        add('equipmentTypeCode', m.equipmentTypeCode);
        add('containerNo', normaliseBox(m.containerNo));
        add('truckCategoryCode', truckCategoryCode);
        add('haulierCode', truck.haulierCode);
        for (const v of m.vasTicked) p.append('vas', v);
        try {
          const q = await apiGet<WindowQuote>(`/api/revenue/window/preview?${p}`);
          const box = q.boxes?.[0];
          menus[m.key] = box?.vasMenu ?? [];
          patchMove(m.key, {
            due: box?.due ?? [],
            billedLater: box?.billedLater ?? [],
            noPrice: box?.noPrice ?? [],
            settled: (box?.tried ?? []).filter(t => t.outcome === 'SETTLED'),
            moneyNotes: (box?.tried ?? []).filter(t => MONEY_NOTES.includes(t.outcome)),
            pricedZero: (box?.tried ?? []).filter(t => t.outcome === 'PRICED_ZERO'),
            inAt: box?.inAt ?? null,
            stayDays: box?.stayDays ?? null,
            vasMenu: box?.vasMenu ?? [],
            quoteNote: box?.note ?? null,
            quoteError: null,
            quoteTotal: q.total ?? 0,
            quoteTax: q.tax ?? 0,
            ...answered(m),
          });
        } catch (e) {
          const err = e instanceof ApiError ? e : new ApiError(0, 'The Gecko API did not answer.');
          patchMove(m.key, {
            due: [], billedLater: [], noPrice: [], settled: [], pricedZero: [],
            inAt: null, stayDays: null, quoteTotal: 0, quoteTax: 0,
            quoteError: err.title || err.message,
            ...answered(m),
          });
        }
      }),
    ]);
    };

    /**
     * NO VAS IS PRE-TICKED (owner 2026-12-08, reversing the same morning's
     * pre-tick). `vasTicked` changes only by the clerk's click (toggleVas): the
     * clerk ticks a service when it is done. `isDefault` is a label only.
     */
    await quote(start);
    return menus;
  }, [branchId, patchMove, truck.haulierCode, truckCategoryCode, walkInTypes]);

  /**
   * Re-price one row, with the whole truck — the gate charge and the VAT are
   * answered per booking, so a row cannot be priced on its own without
   * double-counting them.
   *
   * It takes the row rather than reading it from state: `pickBooking` patches
   * the row and then prices it, and reading `moves` there would see the state
   * from BEFORE the patch and price the row that was still empty.
   */
  const priceRow = useCallback(async (key: string, patched?: Partial<MoveDraft>) => {
    const rows = moves.map(m => (m.key === key ? { ...m, ...patched } : m));
    return priceTruck(rows);
  }, [moves, priceTruck]);

  /**
   * A WALK-IN IS PRICED AS SOON AS IT CAN BE QUOTED (2026-12-08), not only on
   * Record. Record collapsed the card the moment it priced, so the VAS panel —
   * and a default like SE009-CA ticked inside it — was never on screen. Quotable
   * means: an order type from the two toggles, a customer, a box type and a
   * well-formed number. Debounced, so typing does not fire a quote per key.
   * A booked row needs none of this: picking the booking prices it.
   */
  const movesRef = React.useRef(moves);
  React.useEffect(() => { movesRef.current = moves; }, [moves]);
  /**
   * ANY ROW WHOSE PRICE IS OUT OF DATE IS PRICED AGAIN, by itself.
   *
   * It covers the walk-in that just became quotable, and every edit that moves
   * a price without a quote of its own: customer, Empty / Full, box, type, the
   * haulier or truck category, a row added or removed. A quote that fails is
   * stamped too (with `quoteError`), so a failing row is not asked again and
   * again. Rows being Recorded are left to Record, which prices them itself.
   */
  const needsPrice = pending
    .filter(m => !m.saving && !m.pricing && priceable(m) && !isPriced(m, truckSig))
    .map(m => priceSigOf(m, truckSig))
    .join(';');
  React.useEffect(() => {
    if (!needsPrice) return;
    const t = setTimeout(() => void priceTruck(movesRef.current), 400);
    return () => clearTimeout(t);
  }, [needsPrice, priceTruck]);

  /** The clerk picked a place off a booking. One choice fills the row. */
  const pickBooking = useCallback(async (key: string, box: BookableBox) => {
    const picked: Partial<MoveDraft> = {
      bookingContainerId: box.bookingContainerId,
      bookingId: box.bookingId,
      orderNo: box.orderNo,
      carrierRef: box.carrierRef ?? '',
      orderTypeCode: box.orderTypeCode,
      bookingTypeCode: box.bookingTypeCode,
      lineCode: box.lineCode,
      customerCode: box.customerCode ?? '',
      agentCode: box.agentCode ?? '',
      equipmentTypeCode: box.equipmentTypeCode ?? '',
      containerNo: box.containerNo ?? '',
      bookedContainerNo: box.containerNo ?? '',
      movementCode: box.nextStep?.movementCode ?? '',
      fullEmpty: box.nextStep?.fullEmpty ?? null,
      size: (box.equipmentTypeCode ?? '').slice(0, 2),
      type: (box.equipmentTypeCode ?? '').slice(2),
      reserved: false,
      placeMessage: null,
    };
    patchMove(key, picked);
    // The patch above has not reached `moves` yet, so the picked values are
    // handed to the pricing directly. Without this the first price is taken on
    // the row as it was BEFORE the booking was chosen — i.e. on nothing.
    await priceRow(key, picked);
  }, [patchMove, priceRow]);

  /**
   * What the barrier already thinks of the box. A read, never a gate.
   *
   * Skipped for a number keyed onto a booking place: the server has not been
   * told of it yet, so the only answer it could give is NO_ASSIGNMENT — about a
   * box that IS on a booking. Record holds the place and checks it properly.
   */
  const look = useCallback(async (key: string) => {
    const row = moves.find(m => m.key === key);
    if (!branchId || !row || !boxLooksRight(row.containerNo)) return;
    if (row.bookingContainerId) return;
    patchMove(key, { looking: true });
    try {
      const answer = await apiGet<GatePreflight>(preflightPath({
        branchId,
        containerNo: normaliseBox(row.containerNo),
        direction: row.trip === 'DROP_OFF_CONT' ? 'IN' : 'OUT',
        truckCategoryCode: truckCategoryCode || null,
        haulierCode: truck.haulierCode || null,
      }));
      patchMove(key, {
        known: answer,
        looking: false,
        // NO_ASSIGNMENT is the ordinary case here: the gate raises the order.
        findings: (answer.findings ?? []).filter(f => f.code !== 'NO_ASSIGNMENT'),
      });
    } catch {
      patchMove(key, { looking: false, known: null });
    }
  }, [branchId, moves, patchMove, truck.haulierCode, truckCategoryCode]);

  const toggleVas = useCallback(async (key: string, chargeCode: string) => {
    const row = moves.find(m => m.key === key);
    if (!row) return;
    const vasTicked = row.vasTicked.includes(chargeCode)
      ? row.vasTicked.filter(c => c !== chargeCode)
      : [...row.vasTicked, chargeCode];
    patchMove(key, { vasTicked });
    // Re-quote with the NEW tick list, handed over directly. `patchMove` has
    // not reached `moves` yet, so pricing off state here would send the list as
    // it was BEFORE the tick — every price one step behind the box, which is
    // exactly how a ticked service was charged only after it was unticked.
    await priceRow(key, { vasTicked });
  }, [moves, patchMove, priceRow]);

  /**
   * RECORD — hold the place, price the row. Nothing is written.
   *
   * Sending the keyed number WITH the place does two jobs: it stops another
   * lane taking the place, and it checks the box against the yard rules now
   * rather than at Save, with the truck already at the barrier (§24.2).
   */
  /**
   * WHO HOLDS THE BOX, from a BOX_RESERVED refusal. The refusal carries the
   * hold; one that came back as words only is asked for it (`/by-box`).
   */
  const learnHold = useCallback(async (key: string, containerNo: string | null, problem: ApiError) => {
    let hold = holdFromProblem(problem, containerNo);
    if (!hold && containerNo && branchId) hold = await findBoxHold(branchId, containerNo, draftId).catch(() => null);
    patchMove(key, { heldElsewhere: hold });
  }, [branchId, draftId, patchMove]);

  const [releasing, setReleasing] = useState<{ key: string; hold: BoxHold } | null>(null);
  const [releaseReason, setReleaseReason] = useState('');
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseError, setReleaseError] = useState<ApiError | null>(null);

  const record = useCallback(async (key: string) => {
    const row = moves.find(m => m.key === key);
    if (!branchId || !row || row.saving || row.result) return;
    patchMove(key, { saving: true, error: null, placeMessage: null, heldElsewhere: null });
    setTruckError(null);
    try {
      // What the hold changed about the row, carried to the pricing directly:
      // the server can hold a DIFFERENT place, and pricing off state here would
      // quote the place we asked for rather than the one we got.
      let held: Partial<MoveDraft> | undefined;
      if (row.bookingContainerId) {
        const r = await reserveBox({
          branchId, draftId,
          bookingContainerId: row.bookingContainerId,
          containerNo: normaliseBox(row.containerNo) || null,
        });
        held = {
          // Carrying on with the place we asked for is how two trucks end up on one.
          bookingContainerId: r.bookingContainerId ?? row.bookingContainerId,
          placeMessage: r.switchedFromBookingContainerId ? r.message : null,
          findings: r.findings ?? [],
        };
        patchMove(key, held);
      }
      const menus = await priceRow(key, held);
      patchMove(key, { saving: false, reserved: true });
      // A row with services to sell stays OPEN, so the clerk sees the VAS ticks
      // (a default already ticked among them) before the Save. One with none
      // collapses, as before.
      if ((menus[key] ?? []).length === 0) setOpenKey(cur => (cur === key ? null : cur));
    } catch (e) {
      const problem = e instanceof ApiError ? e : new ApiError(0, 'The place could not be held.');
      const code = problem.extension<string>('code');
      const refused = problem.extension<GateFinding[]>('findings');
      patchMove(key, {
        saving: false, reserved: false, error: problem,
        findings: Array.isArray(refused) ? refused.filter(f => f.code !== 'NO_ASSIGNMENT') : [],
      });
      // Another clerk's screen holds the box: say whose, and offer Release
      // when the server says this user may (owner 2026-12-15).
      if (isBoxReserved(problem)) void learnHold(key, normaliseBox(row.containerNo) || null, problem);
      // BOX_REFUSED carries the rules the box broke, shown on the row itself.
      // The others are one sentence the clerk acts on.
      if (code !== 'BOX_REFUSED') {
        toast.toast({ variant: 'danger', title: 'The place could not be held', message: problem.message });
      }
      setOpenKey(key);
    }
  }, [branchId, draftId, learnHold, moves, patchMove, priceRow, toast]);

  /**
   * RELEASE ANOTHER CLERK'S HOLD, then Record this row again so the box is
   * held for THIS truck. 404 (already gone) is the same outcome as 204.
   */
  const releaseHold = useCallback(async () => {
    if (!releasing) return;
    const { key, hold } = releasing;
    setReleaseBusy(true);
    setReleaseError(null);
    try {
      await releaseHeldBox(hold.boxReservationId, draftId, releaseReason);
    } catch (e) {
      const problem = e instanceof ApiError ? e : new ApiError(0, 'The hold could not be released.');
      if (problem.status !== 404) {
        // 403 HOLD_RELEASE_FORBIDDEN: the right went since the page loaded — no more button.
        if (problem.extension<string>('code') === 'HOLD_RELEASE_FORBIDDEN' || problem.status === 403) {
          patchMove(key, { heldElsewhere: { ...hold, canRelease: false } });
        }
        setReleaseError(problem);
        setReleaseBusy(false);
        return;
      }
    }
    setReleaseBusy(false);
    setReleasing(null);
    setReleaseReason('');
    toast.toast({ variant: 'success', title: `${hold.containerNo ?? 'The box'} released.` });
    patchMove(key, { heldElsewhere: null, error: null });
    await record(key);
  }, [draftId, patchMove, record, releaseReason, releasing, toast]);

  /**
   * SAVE — the whole truck, in one call, with the money.
   *
   * Every row is read at the barrier before anything is taken: a refusal
   * anywhere refuses the Save entirely, nothing charged and nothing created
   * (§23.1). The Idempotency-Key is minted once per attempt and kept for its
   * retries, so a resend after a timeout returns the same EIRs rather than
   * gating the truck twice.
   */
  const save = useCallback(async (acceptTypeChange = false) => {
    if (!branchId || saving || saveBusy()) return;
    // Never build the body off a price that has not answered: the button says
    // "Pricing…", and this stops a double click or Enter getting round it.
    if (!allPriced) return;
    const rows = moves.filter(m => !m.result);
    if (rows.length === 0) return;
    setSaveError(null);
    setTypeAsk(null);

    /**
     * Agreeing to a type change is a new attempt, so it takes a new key.
     *
     * EVERY OTHER RETRY KEEPS THE KEY IT HAD — and that is what makes "Save
     * again" safe to offer after a crash or a timeout, when nobody can know
     * whether the money moved. The same key replays the first answer instead of
     * charging again. Minting a fresh one here would turn one retry into a
     * second payment, so this line does not get "simplified".
     */
    const key = acceptTypeChange || !idempotencyKey ? crypto.randomUUID() : idempotencyKey;

    /**
     * ONE instant for the whole truck, read off the clerk's box.
     *
     * Computed once here rather than per row, so twelve boxes on one truck
     * cannot end up seconds apart — and null only if the box is unreadable,
     * which `blockedReason` has already refused.
     */
    const gateAt = instantFromLocalInput(truck.transactionAt);
    // The rows' time only when the clerk changed it; null means "now" to the server.
    const rowAt = clockChanged ? gateAt : null;
    setIdempotencyKey(key);

    /**
     * The same body and the same key on every send: an automatic resend (the
     * cash window catching up) is this Save again, not a new one.
     */
    const outcome = await runSave(signal => saveTrip({
      branchId, draftId,
      truck: {
        plate: truck.plate.trim().toUpperCase(),
        trailerPlate: truck.trailerPlate.trim() || null,
        driverName: truck.driverName.trim() || null,
        driverLicence: truck.driverLicenceNo.trim() || null,
        driverMobile: truck.driverMobile.trim() || null,
        arrivedAt: gateAt,
        haulierCode: truck.haulierCode || null,
        truckCategoryCode: truckCategoryCode || null,
      },
      rows: rows.map(m => moveToTripRow(acceptTypeChange ? { ...m, acceptTypeChange: true } : m, branchId, rowAt)),
      // The truck-wide list, kept for an older API. A current one ignores it,
      // because every row now carries its own `vas`.
      vas: [...new Set(rows.flatMap(vasToCharge))],
      payment: cashTotal > 0
        ? {
          // No name: the receipt goes to the first row's customer (§23.1).
          payer: { name: payerName.trim() || null, taxId: null, branchNo: null, address: null },
          payments: [{ channel: 'CASH', amount: nett }],
          expectedTotal: cashTotal,
          withholdingTax: wht,
        }
        : null,
    }, key, signal), {
      money: cashTotal > 0,
      what: cashTotal > 0 ? 'gated the truck and taken the payment' : 'gated the truck',
    });
    if (outcome.kind === 'busy') return;
    // The clerk stopped waiting. The key is kept, so Save again replays.
    if (outcome.kind === 'cancelled') { setSaveError(outcome.error); return; }
    if (outcome.kind === 'ok') {
      const answer = outcome.value;
      setResult(answer);
      if (answer.truckVisitId && answer.visitNo) {
        setVisit({ truckVisitId: answer.truckVisitId, visitNo: answer.visitNo });
      }
      setMoves(cur => cur.map(m => {
        const i = rows.findIndex(r => r.key === m.key);
        if (i < 0) return m;
        const got = answer.rows.find(r => r.index === i);
        return got
          ? {
            ...m, result: got, findings: got.findings ?? [], error: null,
            bookingContainerId: got.bookingContainerId || m.bookingContainerId,
          }
          : m;
      }));
      const gated = answer.rows.filter(r => r.status === 'GATED').length;
      const planned = answer.rows.filter(r => r.status === 'PLANNED').length;
      toast.toast({
        variant: 'success',
        title: answer.visitNo ?? 'Saved',
        message: [gated ? `${gated} gated in` : '', planned ? `${planned} planned for collection` : '']
          .filter(Boolean).join(' · ') || 'Saved.',
      });
      return;
    }
    {
      const e = outcome.error;
      const problem = e instanceof ApiError ? e : new ApiError(0, 'The truck could not be saved.');
      const code = problem.extension<string>('code');
      const refusedRows = problem.extension<TripRefusalRow[]>('rows') ?? [];

      // A box of another type than booked. On an IMPORT full drop-off the
      // booking can follow the box — but only if the clerk says so, because it
      // changes what the customer was quoted.
      if (code === 'TYPE_MISMATCH' && refusedRows.some(r => r.canChange)) {
        setTypeAsk(refusedRows.filter(r => r.canChange));
        return;
      }

      setSaveError(problem);
      /**
       * PAYMENT_REQUIRED, the safety net (API 2026-12-18): cash is due and the
       * Save carried less. Nothing was saved, so the key and the draft are kept.
       * Price the truck again now, and take the clerk to the money.
       */
      if (code === 'PAYMENT_REQUIRED') {
        void priceTruck(movesRef.current);
        paymentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        paymentRef.current?.focus({ preventScroll: true });
      }
      // The box is billed as another size on its last receipt / invoice
      // (INVOICED_AT_OTHER_SIZE): nothing was charged. The refusal names the box,
      // so it goes on that row, with a link to the document to void.
      if (problem.extension<string>('code') === 'INVOICED_AT_OTHER_SIZE') {
        const box = normaliseBox(problem.extension<string>('containerNo') ?? '');
        const row = rows.find(m => !!box && normaliseBox(m.containerNo) === box);
        if (row) patchMove(row.key, { error: problem });
      }
      // BOX_RESERVED on the Save names no row: it is the row whose box the
      // message names. The hold goes on that row, with its Release.
      if (isBoxReserved(problem)) {
        const held = rows.find(m => {
          const box = normaliseBox(m.containerNo);
          return !!box && problem.message.toUpperCase().includes(box);
        });
        if (held) {
          patchMove(held.key, { error: problem });
          void learnHold(held.key, normaliseBox(held.containerNo), problem);
        }
      }
      // Each refusal belongs on its own row, not in one banner the clerk has to
      // match against five boxes. Nothing was charged in any of these.
      /**
       * Each refusal belongs on its own row, not in one banner the clerk has to
       * match against five boxes. Nothing was charged in any of these.
       *
       * A 409 names its rows in `rows`. A 400 does not \u2014 it keys its field
       * errors `rows[2].walkIn.customerCode` \u2014 so the row is found by looking
       * for its own index among those keys. Without this, every walk-in field
       * error landed in the top banner and the row showed nothing at all.
       */
      setMoves(cur => cur.map(m => {
        const i = rows.findIndex(r => r.key === m.key);
        if (i < 0) return m;
        const got = refusedRows.find(r => r.index === i);
        const keyed = Object.keys(problem.fieldErrors).some(k => k.startsWith(`rows[${i}].`));
        if (!got && !keyed) return m;
        return { ...m, findings: got?.findings ?? m.findings, error: problem };
      }));
    }
  }, [allPriced, branchId, cashTotal, clockChanged, draftId, idempotencyKey, learnHold, moves, nett, patchMove, payerName, priceTruck, runSave, saveBusy, saving, toast, truck, wht]);

  const startAnother = () => {
    setMoves([]); setVisit(null); setResult(null); setOpenKey(null);
    setTruckError(null); setSaveError(null); setTypeAsk(null);
    setIdempotencyKey(null); setDraftId(crypto.randomUUID());
    setPayerName(''); setWht(false); setClockChanged(false);
    setTruck({
      plate: '', trailerPlate: '', haulierCode: '', driverName: '',
      driverLicenceNo: '', driverMobile: '', truckCategoryCode: '',
      // The NEXT truck is at the gate now, whatever the last one was dated.
      transactionAt: localInputValue(),
    });
  };

  const mode = derivedMode(moves);
  /**
   * Why the Save is not available yet, in the clerk's words — or null when it is.
   *
   * The walk-in checks are here and not only on the row because the API refuses
   * the WHOLE truck for them (400 on `rows`), and that refusal lands in the top
   * banner naming no row. Better to never send it.
   */
  const blockedReason = useMemo<string | null>(() => {
    if (!truckReady) return null;
    if (pending.length === 0) return null;
    if (overLimit) return null;
    const overCap = Object.entries(walkInByOrderType).find(([code, n]) => {
      const cap = walkInTypes?.find(t => t.orderTypeCode === code)?.maxBoxesPerTruck;
      return cap != null && n > cap;
    });
    if (overCap) {
      const cap = walkInTypes?.find(t => t.orderTypeCode === overCap[0])?.maxBoxesPerTruck;
      return `${overCap[0]} takes at most ${cap} box${cap === 1 ? '' : 'es'} per truck; this truck has ${overCap[1]}.`;
    }
    const clock = backDateIssue(truck.transactionAt);
    if (clock) return clock;
    /**
     * A box cannot move before it last moved. Checked per row because the
     * history is the box's, not the truck's — one clock, and it has to clear
     * every box on it. Best-effort: only the boxes the preflight told us about
     * are visible here, and the server is the authority (GATE_BACKDATE_FOR_API).
     */
    const outOfOrder = pending.map(m => beforeLastMoveIssue(m, truck.transactionAt)).find(Boolean);
    if (outOfOrder) return outOfOrder;
    const walkIns = pending.filter(m => m.isWalkIn);
    if (walkIns.some(m => !m.fullEmpty)) return 'A walk-in row has no Empty / Full answer.';
    if (walkIns.some(m => !m.customerCode)) return 'A walk-in row has no customer, and the booking is raised for one.';
    if (walkIns.some(m => m.trip === 'DROP_OFF_CONT' && !m.lineCode))
      return 'A walk-in drop-off has no shipping line.';
    if (walkIns.some(m => !walkInOrderTypeFor(walkInTypes, m.trip, m.fullEmpty)))
      return 'A walk-in row has no order type for the answers given.';
    if (cannotPrice) return 'A box has no price yet: pick its booking, or key its box number and type.';
    return null;
  }, [truckReady, pending, overLimit, walkInByOrderType, walkInTypes, truck.transactionAt, cannotPrice]);

  const readyToSave = useMemo(
    () => truckReady && pending.length > 0 && !overLimit && !blockedReason && allPriced
      && pending.every(m => m.reserved || !m.bookingContainerId),
    [truckReady, pending, overLimit, blockedReason, allPriced]);

  if (!branchId) {
    return <div className="gecko-card gecko-card-padded gecko-dash-placeholder">
      No depot is assigned to this account, so a gate move cannot be recorded.
    </div>;
  }
  if (!mayView && !permissionsReady) return <AccessPending />;
  if (!mayView) {
    return <div className="gecko-card gecko-card-padded gecko-dash-placeholder">
      You do not have permission to record gate moves at this depot.
    </div>;
  }

  return (
    <div className="gecko-stack gecko-stack-lg gecko-eirin-page">
      {/* THE SAVE IS THE SLOWEST THING ON THIS SCREEN and the only one that
          takes money. It gates every box, raises a walk-in truck’s booking, waits for
          the cash window to catch up, and issues the receipt — seconds, not
          milliseconds. A disabled button alone left the clerk unable to tell
          "working" from "hung", so the page says so and takes the keyboard
          away: a second Save while the first is in flight is the one thing
          nobody wants at a barrier. */}
      {saving && <GateSaveOverlay title="Gating the truck…" message={savingMessage} onCancel={cancelSave} />}

      <div className="gecko-page-header">
        <div className="gecko-page-header-left">
          <h1 className="gecko-page-title">Gate In</h1>
          <p className="gecko-page-subtitle">{branch?.displayName}</p>
        </div>
        <div className="gecko-page-header-right">
          {result && (
            <button className="gecko-btn gecko-btn-primary gecko-btn-sm" onClick={startAnother}>
              <Icon name="plus" size={13} /> Next truck
            </button>
          )}
        </div>
      </div>

      {result && <SavedTripPanel result={result} />}

      <div className="gecko-gate-visit-layout">
        <div className="gecko-stack gecko-stack-lg gecko-min-w-0">
          <TruckVisitCard
            truck={{ ...truck, truckCategoryCode }}
            onChange={patch => {
              if ('transactionAt' in patch) setClockChanged(true);
              setTruck(t => ({ ...t, ...patch }));
            }}
            clockLocked={!mayBackdate}
            // Locked once SAVED, not once a box is added (owner 2026-12-15:
            // "should be able to backdate"). Since the one-POST Save nothing
            // opens the visit before Save, so a draft box is no reason to
            // freeze the truck or its clock. Counting draft rows greyed out the
            // date the moment a clerk keyed a box, i.e. always before they got
            // to it, and every gate-in went in at "now".
            locked={!!result}
            visitNo={visit?.visitNo ?? null}
            modeLabel={MODE_LABELS[mode]}
            fieldError={f => truckError?.forField(f)}
          />

          <div className="gecko-card gecko-card-padded gecko-stack">
            <div className="gecko-row gecko-row-start gecko-row-between">
              <div className="gecko-row gecko-gap-2h">
                <div className="gecko-step-badge">2</div>
                <div>
                  <div className="gecko-card-title">Container moves</div>
                  {moves.length > 0 && (
                    <div className="gecko-card-subtitle">
                      {moves.length} box{moves.length === 1 ? '' : 'es'}
                    </div>
                  )}
                </div>
              </div>
              {/* ERRORS BELONG AT THE TOP (owner, 2026-10-08), beside the
                  heading the clerk is already looking at — not under twenty
                  rows of form, where a refusal was found only by scrolling.
                  Small, because it sits in a header: the detail is one line. */}
              <div className="gecko-gatein-top-errors">
                {overLimit && (
                  <span className="gecko-error-note gecko-error-note-error">
                    <Icon name="alertCircle" size={12} />
                    A truck carries 1 × 40 ft or 2 × 20 ft each way. Take a box off.
                  </span>
                )}
                <ErrorBanner
                  compact
                  error={saveError}
                  fallback="The truck could not be saved."
                  note={chargeNote(saveError)}
                  retry={canSaveAgain(saveError) ? { onClick: () => void save(false), busy: saving } : undefined}
                />
              </div>

              <div className="gecko-row gecko-gap-2">
                {/* Two actions, not a choice. Styling one as primary made it
                    look already chosen, so a clerk could not tell which they
                    had pressed. Equal weight now, each tinted like the row it
                    adds — the button and its result agree. */}
                {/* Adding a box is the gate-in right; a viewer sees none of the three. */}
                {mayRecord && (<>
                <button className="gecko-btn gecko-btn-sm gecko-btn-add-in"
                  disabled={!truckReady || !!result} onClick={() => addMove('DROP_OFF_CONT')}>
                  <Icon name="arrowDown" size={13} /> Add drop-off
                </button>
                <button className="gecko-btn gecko-btn-sm gecko-btn-add-out"
                  disabled={!truckReady || !!result} onClick={() => addMove('PICK_UP_CONT')}>
                  <Icon name="arrowUp" size={13} /> Add pick-up
                </button>
                {/* The truck with no paperwork. It replaced BLIND GATE IN, which
                    is why it sits with the other two rather than in a menu:
                    a walk-in is an ordinary day at a depot gate, not an
                    exception a clerk should have to go looking for. */}
                <button className="gecko-btn gecko-btn-sm gecko-btn-outline"
                  disabled={!truckReady || !!result || !walkInTypes || walkInTypes.length === 0}
                  title={walkInTypes && walkInTypes.length === 0
                    ? 'No walk-in order type is set up. Master data \u2192 Order types \u2192 Rules.'
                    : 'A truck that arrived with no booking'}
                  onClick={addWalkIn}>
                  <Icon name="zap" size={13} /> No booking (walk-in)
                </button>
                </>)}
              </div>
            </div>

            {!truckReady && (
              <div className="gecko-cell-meta">
                {truck.plate.trim() ? 'Choose the transporter (haulier) first.' : 'Key the truck plate first.'}
              </div>
            )}
            {moves.length === 0 && truckReady && (
              <div className="gecko-dash-placeholder">Nothing on this truck yet.</div>
            )}

            <div className="gecko-stack-sm">
              {moves.map((m, i) => (
                <MoveCard
                  key={m.key}
                  move={m}
                  index={i}
                  transactionAt={truck.transactionAt}
                  open={openKey === m.key}
                  branchId={branchId}
                  takenBoxes={takenBoxes}
                  takenSlots={moves.filter(r => r.key !== m.key && r.yardSlotId).map(r => r.yardSlotId)}
                  onPickBooking={box => void pickBooking(m.key, box)}
                  walkInTypes={walkInTypes}
                  draftId={draftId}
                  onPickWalkInBox={box => pickWalkInBox(m.key, box)}
                  walkInOnTruck={walkInByOrderType}
                  onMakeWalkIn={() => makeWalkIn(m.key)}
                  canRecord={truckReady}
                  onToggle={() => setOpenKey(k => (k === m.key ? null : m.key))}
                  onChange={patch => patchMove(m.key, patch)}
                  onRemove={() => setMoves(rows => rows.filter(r => r.key !== m.key))}
                  onLook={() => look(m.key)}
                  onRecord={() => record(m.key)}
                  onReleaseHold={hold => { setReleasing({ key: m.key, hold }); setReleaseReason(''); setReleaseError(null); }}
                  onToggleVas={code => void toggleVas(m.key, code)}
                />
              ))}
            </div>
          </div>
        </div>

        <GatePaymentPanel
          moves={moves}
          visitNo={visit?.visitNo ?? null}
          modeLabel={MODE_LABELS[mode]}
          cashTotal={cashTotal}
          cashTax={cashTax}
          withholdingTax={whtAmount}
          nett={nett}
          wht={wht}
          onWht={setWht}
          payerName={payerName}
          onPayerName={setPayerName}
          saving={saving}
          pricing={!result && awaitingPrice}
          panelRef={paymentRef}
          canSave={readyToSave && !result}
          blockedReason={result ? null : blockedReason}
          saved={!!result}
          onSave={() => void save(false)}
          maySave={mayRecord}
        />
      </div>

      {releasing && (
        <Modal isOpen onClose={() => !releaseBusy && setReleasing(null)} size="sm"
          title={`Release ${releasing.hold.containerNo ?? 'this box'} from ${releasing.hold.heldBy ?? 'another clerk'}'s truck?`}
          footer={
            <>
              <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={releaseBusy}
                onClick={() => setReleasing(null)}>Cancel</button>
              <button type="button" className="gecko-btn gecko-btn-danger gecko-btn-sm" disabled={releaseBusy}
                onClick={() => void releaseHold()}>{releaseBusy ? 'Releasing…' : 'Release'}</button>
            </>
          }>
          <div className="gecko-boxhold-confirm">
            <div>Their screen will lose this box.</div>
            <ErrorBanner error={releaseError} />
            <div className="gecko-form-group">
              <label className="gecko-form-label">Reason (optional)</label>
              <input className="gecko-input" maxLength={400} autoFocus value={releaseReason}
                placeholder="e.g. Their screen was left open" disabled={releaseBusy}
                onChange={e => setReleaseReason(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') void releaseHold(); }} />
            </div>
          </div>
        </Modal>
      )}

      {typeAsk && (
        <TypeChangeDialog
          rows={typeAsk}
          busy={saving}
          onCancel={() => setTypeAsk(null)}
          onAccept={() => void save(true)}
        />
      )}
    </div>
  );
}
