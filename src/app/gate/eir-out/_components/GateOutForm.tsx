"use client";
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { PartyName } from '@/components/ui/PartyName';
import { useToast } from '@/components/ui/Toast';
import { openPdf } from '@/lib/api/open-pdf';
import { apiGet } from '@/lib/api/client';
import { ApiError } from '@/lib/api/problem';
import { useFacility } from '@/lib/api/facility';
import { useSession } from '@/lib/auth/session';
import { READ_ONLY_NOTE, RIGHTS } from '@/lib/auth/rights';
import { AccessPending } from '@/components/ui/AccessPending';
import { useConditions } from '@/lib/api/lookups';
import {
  preflightPath, shownFindings,
  type GateFinding, type GatePreflight, type TruckVisit,
} from '@/lib/api/tos';
import {
  cancelPickup, departVisit, isPlanned, saveTrip,
  type TripRefusalRow, type TripSaveResult, type VisitPickup,
} from '@/lib/api/gate-trips';
import { BoxesOnTop } from '@/components/yard/BoxesOnTop';
import { GateField } from '../../_components/GateField';
import { TruckInYardPicker, type OpenVisit } from '../../_components/TruckInYardPicker';
import {
  blankGateOutTruck, gateOutClockIssue, isBlocked, releaseIssues, releaseToTripRow, rowClockIssue, rowFor, yardChooses,
  type GateOutTruck, type ReleaseRow,
} from './gate-out-draft';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { AuditLogSection } from '@/components/audit/AuditLogSection';
import { truckReceipts, useGateOutReceipts } from './gate-out-receipts';
import { DateField } from '@/components/ui/DateField';
import { formatDateTime, instantFromLocalInput, localInputValue } from '@/lib/format';
import { LONG_WAIT_MINUTES } from '../../truck-in-register/_components/truck-in';
import { GateOutReprints, RowCouponLink } from './GateOutReprints';
import { GateSaveOverlay, SAVE_CANCELLED, isCashWindowNotReady, useGateSave } from '../../_components/useGateSave';

type VisitWithPickups = TruckVisit & { pickups?: VisitPickup[] };

const readVisit = (id: string) =>
  apiGet<VisitWithPickups>(`/api/tos/gate/visits/${encodeURIComponent(id)}`);

const NOTHING_WAITING = 'This truck has no box waiting to be released.';

/**
 * GATE OUT — the truck in front of the clerk, and what it came to collect.
 *
 * It does not choose what leaves. Gate In announced each pick-up, took the
 * money and held the box for this truck; here the clerk confirms what was
 * actually loaded and lets it go. So there is no booking search and no payment
 * on this screen — only the truck's own planned pick-ups.
 *
 * The release is ONE `POST /gate/trips` carrying `truckVisitId`, so one arrival
 * stays one visit. `POST /gate/transactions` is not called from here at all.
 *
 * A truck that only dropped off has no pick-ups and simply departs. One that
 * cannot take a box it came for needs a supervisor to cancel that pick-up
 * before it can leave — otherwise the yard goes on holding a box for a truck
 * that has gone.
 */
export function GateOutForm() {
  const { canAt, permissionsReady } = useSession();
  const { branch, branches } = useFacility();
  const router = useRouter();
  const pathname = usePathname();
  /** The truck the register's Gate Out link names. */
  const linkedVisit = useSearchParams().get('visit');
  const toast = useToast();
  const branchId = branch?.branchId ?? '';
  /** One right per button (owner 2026-12-26): view opens the page, out.create releases. */
  const mayView = canAt(RIGHTS.gate.view, branchId);
  const mayRecord = canAt(RIGHTS.gate.outCreate, branchId);
  /** "Not going": a supervisor cancels the pick-up. */
  const mayCancelPickup = canAt(RIGHTS.gate.pickupCancel, branchId);
  const mayDepart = canAt(RIGHTS.gate.depart, branchId);
  /** Without it the gate-out time stays read-only and the release uses "now". */
  const mayBackdate = canAt(RIGHTS.gate.backdate, branchId);
  const mayPrintEir = canAt(RIGHTS.gate.print, branchId);
  const mayPrintReceipts = canAt(RIGHTS.receipt.print, branchId);
  /** Digging a box out is the yard's job, not the gate's (yard map Phase 3). */
  const canMoveYard = canAt(RIGHTS.yard.move, branchId);
  const { conditions } = useConditions();
  /** Reprints for a truck still in the yard: its receipts, read off each pick-up's coupon. */
  const paid = useGateOutReceipts(branchId, canAt(RIGHTS.cash.collect, branchId));
  const { reset: resetPaid, resolve: resolvePaid, learn: learnPaid } = paid;

  const [truck, setTruck] = useState<GateOutTruck>(blankGateOutTruck);
  const [rows, setRows] = useState<ReleaseRow[]>([]);
  /** Bumped after a release or a pick-up cancel, so an open visit log re-reads. */
  const [auditKey, setAuditKey] = useState(0);
  const [loadingVisit, setLoadingVisit] = useState(false);
  /** The release in flight: its overlay text, its one automatic resend, and the clerk's way to stop waiting. */
  const { active: saving, message: savingMessage, run: runSave, cancel: cancelSave, isBusy: saveBusy } = useGateSave();
  /** Which released EIR is being fetched — the pressed link spins, not all of them. */
  const [printingEir, setPrintingEir] = useState<string | null>(null);

  /**
   * The released EIR, fetched with the token.
   *
   * It was a plain `<a href>` to the URL the release answered with, which 401s:
   * the PDF endpoint is authorised and a browser navigation carries no token.
   * Values only, onto pre-printed stationery — so it opens for printing.
   */
  const printReleasedEir = async (key: string, url: string, eirNo: string | null) => {
    setPrintingEir(key);
    try {
      await openPdf(url, `${eirNo ?? 'eir'}.pdf`);
    } catch (e) {
      toast.toast({
        variant: 'danger', title: 'EIR not printed',
        message: e instanceof ApiError ? e.title : 'Could not reach the Gecko API.',
      });
    } finally {
      setPrintingEir(null);
    }
  };
  const [departing, setDeparting] = useState(false);
  /**
   * The release attempt: its Idempotency-Key AND its draft, minted together and
   * kept together. A resend with the same key but a new draft is a different
   * body to the server, not the same Save again.
   */
  const [attempt, setAttempt] = useState<{ key: string; draftId: string } | null>(null);
  const [result, setResult] = useState<TripSaveResult | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  /**
   * When the boxes left, as the clerk keys it: 'yyyy-MM-ddTHH:mm' in the
   * clerk's own clock. Starts at now for each truck picked; wound back for a
   * gate-out keyed late off paper. One time for the whole release.
   */
  const [gateAt, setGateAt] = useState(() => localInputValue());
  /** Did the clerk change the time? When not, no transactionAt is sent: the server uses "now". */
  const [gateAtChanged, setGateAtChanged] = useState(false);
  /** When this truck came in. A box cannot leave on it before that. */
  const [arrivedAt, setArrivedAt] = useState<string | null>(null);

  /** It came in so long ago that it may have left already; worked out when the truck is read. */
  const [longStay, setLongStay] = useState(false);

  /** Opened from the register's link: after the release, the way back to it is offered. */
  const [fromRegister, setFromRegister] = useState(false);
  const [linkState, setLinkState] = useState<{ loading: boolean; note: string | null; error: ApiError | null }>(
    { loading: false, note: null, error: null });
  /** The link last acted on. `done` = settled for good; otherwise another depot may try it again. */
  const linkTried = useRef<{ id: string; branchId: string; done: boolean } | null>(null);
  /** Each truck chosen or cleared. An answer for an earlier one is dropped. */
  const visitRequest = useRef(0);

  const patchRow = useCallback((key: string, p: Partial<ReleaseRow>) => {
    setRows(rs => rs.map(r => (r.key === key ? { ...r, ...p } : r)));
  }, []);

  const outstanding = rows.filter(r => !r.releasedEirNo);
  const ready = outstanding.filter(r => releaseIssues(r).length === 0);
  const clockIssue = gateOutClockIssue(gateAt, arrivedAt);
  const rowClock = ready.map(r => rowClockIssue(r, gateAt)).find(Boolean) ?? null;
  /** The server names the row's time field (rows[0].move.transactionAt): shown on the one box. */
  const serverClock = error
    ? Object.entries(error.fieldErrors).find(([k]) => /transactionAt$|arrivedAt$/i.test(k))?.[1]?.[0]
    : undefined;
  const timeIssue = serverClock ?? clockIssue ?? rowClock;

  /** So that a refresh does not bring back a truck that is finished with. */
  const dropLink = useCallback(() => {
    setLinkState({ loading: false, note: null, error: null });
    if (linkedVisit) router.replace(pathname, { scroll: false });
  }, [linkedVisit, pathname, router]);

  const noteArrival = useCallback((at: string | null) => {
    setArrivedAt(at);
    setLongStay(!!at && Date.now() - Date.parse(at) > LONG_WAIT_MINUTES * 60_000);
  }, []);

  /** A new truck on the form: who it is, and nothing left over from the last one. */
  const startTruck = useCallback((v: Omit<OpenVisit, 'status' | 'pickupDropoffMode' | 'pickups'>) => {
    setTruck({
      truckVisitId: v.truckVisitId,
      visitNo: v.visitNo,
      truckPlate: v.truckPlate,
      trailerPlate: v.trailerPlate ?? '',
      haulierCode: v.haulierCode ?? '',
      driverName: v.driverName ?? '',
      driverMobile: v.driverMobile ?? '',
      truckCategoryCode: v.truckCategoryCode ?? '',
    });
    setRows([]);
    setResult(null);
    setError(null);
    setAttempt(null);
    resetPaid();
    setGateAt(localInputValue()); setGateAtChanged(false);
    noteArrival(v.arrivedAt ?? v.gateInAt ?? null);
  }, [noteArrival, resetPaid]);

  /** What the truck came to collect, and what it paid, off its own visit. */
  const fillPickups = useCallback((visit: VisitWithPickups) => {
    noteArrival(visit.arrivedAt ?? visit.gateInAt ?? null);
    const planned = (visit.pickups ?? []).filter(isPlanned).map(rowFor);
    setRows(planned);
    void resolvePaid(visit.truckVisitId, planned);
  }, [noteArrival, resolvePaid]);

  /** Pick the truck, then read its visit for the pick-ups it came for. */
  const pickTruck = useCallback(async (v: OpenVisit) => {
    const request = ++visitRequest.current;
    dropLink();
    setFromRegister(false);
    startTruck(v);
    setLoadingVisit(true);
    try {
      const visit = await readVisit(v.truckVisitId);
      if (request === visitRequest.current) fillPickups(visit);
    } catch (e) {
      if (request === visitRequest.current) {
        setError(e instanceof ApiError ? e : new ApiError(0, 'The truck could not be read.'));
      }
    } finally {
      if (request === visitRequest.current) setLoadingVisit(false);
    }
  }, [dropLink, fillPickups, startTruck]);

  /**
   * GATE OUT OPENED ON A TRUCK (owner 2026-12-19): the register links here with
   * `?visit=`. The visit is read BEFORE anything is filled in, so a truck of
   * another depot, or one with nothing left to collect, leaves the form empty.
   * It only fills the form: the clerk still checks the box and presses Release.
   */
  const openLinked = useCallback(async (id: string) => {
    const request = ++visitRequest.current;
    const tried = { id, branchId, done: false };
    linkTried.current = tried;
    setLinkState({ loading: true, note: null, error: null });
    const settle = (note: string | null, problem: ApiError | null = null) =>
      setLinkState({ loading: false, note, error: problem });
    try {
      const visit = await readVisit(id);
      if (request !== visitRequest.current) return;
      if (visit.branchId !== branchId) {
        const where = branches.find(b => b.branchId === visit.branchId)?.displayName;
        settle(`This truck is at another depot${where ? ` (${where})` : ''}. Switch to that depot to release its box.`);
        return;
      }
      tried.done = true;
      if (visit.gateOutAt || !(visit.pickups ?? []).some(isPlanned)) { settle(NOTHING_WAITING); return; }
      settle(null);
      startTruck({ ...visit, truckCategoryCode: visit.truckCategoryCode ?? null });
      setLoadingVisit(false);
      setFromRegister(true);
      fillPickups(visit);
    } catch (e) {
      if (request !== visitRequest.current) return;
      const problem = e instanceof ApiError ? e : new ApiError(0, 'The truck could not be read.');
      // Not found, or an id that is not one: either way there is no such truck to release.
      if (problem.status === 404 || problem.status === 400) settle(NOTHING_WAITING);
      else settle(null, problem);
    }
  }, [branchId, branches, fillPickups, startTruck]);

  // Once per link; again only when the depot changes under a link that was for another one.
  useEffect(() => {
    if (!linkedVisit) { linkTried.current = null; return; }
    if (!branchId || !mayView) return;
    const tried = linkTried.current;
    if (tried?.id === linkedVisit && (tried.done || tried.branchId === branchId)) return;
    void openLinked(linkedVisit);
  }, [branchId, linkedVisit, mayView, openLinked]);

  /**
   * What the barrier makes of the box the clerk keyed.
   *
   * It is the server's call, not this screen's: in this yard, the right load,
   * not held, and the owner the booking's line expects. Shown in red and
   * holding the Save, because a box released against a refusal cannot be put
   * back from here.
   */
  const look = useCallback(async (key: string) => {
    const row = rows.find(r => r.key === key);
    if (!branchId || !row || !row.containerNo.trim()) return;
    patchRow(key, { looking: true });
    try {
      const answer = await apiGet<GatePreflight>(preflightPath({
        branchId,
        containerNo: row.containerNo.trim().toUpperCase(),
        direction: 'OUT',
        truckVisitId: truck.truckVisitId || null,
      }));
      patchRow(key, { known: answer, looking: false, findings: answer.findings ?? [] });
      if (truck.truckVisitId) void learnPaid(truck.truckVisitId, key, answer);
    } catch {
      patchRow(key, { looking: false, known: null });
    }
  }, [branchId, learnPaid, patchRow, rows, truck.truckVisitId]);

  /** Release every row that is ready, in one call. */
  const release = useCallback(async () => {
    if (!branchId || saving || saveBusy() || ready.length === 0 || clockIssue || rowClock) return;
    setError(null);
    const current = attempt ?? { key: crypto.randomUUID(), draftId: crypto.randomUUID() };
    setAttempt(current);
    const outcome = await runSave(signal => saveTrip({
      branchId,
      draftId: current.draftId,
      // The visit, not a truck block: this truck is already inside, and
      // naming it again would open a second visit for one arrival.
      truckVisitId: truck.truckVisitId,
      // The time only when the clerk changed it; null means "now" to the server.
      rows: ready.map(r => releaseToTripRow(r, branchId, gateAtChanged ? instantFromLocalInput(gateAt) : null)),
    }, current.key, signal), { money: false, what: 'released the boxes' });
    if (outcome.kind === 'busy') return;
    // The clerk stopped waiting. The attempt is kept, so Save again replays.
    if (outcome.kind === 'cancelled') { setError(outcome.error); return; }
    if (outcome.kind === 'ok') {
      const answer = outcome.value;
      // Answered: the next release (boxes still to load) is a new attempt.
      setAttempt(null);
      dropLink();
      setResult(answer);
      setAuditKey(k => k + 1);
      setRows(cur => cur.map(r => {
        const i = ready.findIndex(x => x.key === r.key);
        if (i < 0) return r;
        const got = answer.rows.find(x => x.index === i);
        return got
          ? { ...r, releasedEirNo: got.eirNo, releasedPdfUrl: got.eirPdfUrl, findings: got.findings ?? [] }
          : r;
      }));
      toast.toast({
        variant: 'success',
        title: answer.visitNo ?? 'Released',
        message: answer.truckLeftAt
          ? 'Nothing left to collect — the truck is out.'
          : `${answer.rows.filter(r => r.status === 'GATED').length} box(es) released.`,
      });
      return;
    }
    {
      const e = outcome.error;
      const problem = e instanceof ApiError ? e : new ApiError(0, 'The boxes could not be released.');
      const refused = problem.extension<TripRefusalRow[]>('rows') ?? [];
      setError(problem);
      setRows(cur => cur.map(r => {
        const i = ready.findIndex(x => x.key === r.key);
        if (i < 0) return r;
        const got = refused.find(x => x.index === i);
        return got ? { ...r, findings: got.findings ?? [], error: problem } : r;
      }));
    }
  }, [attempt, branchId, clockIssue, dropLink, gateAt, gateAtChanged, ready, rowClock, runSave, saveBusy, saving, toast, truck.truckVisitId]);

  /** The truck leaves. Refused while it still has a box to collect. */
  async function depart() {
    if (!truck.truckVisitId) return;
    setDeparting(true);
    setError(null);
    try {
      await departVisit(truck.truckVisitId);
      toast.toast({ variant: 'success', title: 'Truck out', message: truck.visitNo });
      clear();
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'The truck could not be let out.'));
    } finally {
      setDeparting(false);
    }
  }

  /** A supervisor lets the truck go without the box it came for. */
  async function cancel(row: ReleaseRow) {
    const reason = window.prompt(`Why is ${row.pickup.containerNo ?? 'this pick-up'} not going?`)?.trim();
    if (!reason || !truck.truckVisitId) return;
    try {
      await cancelPickup(truck.truckVisitId, row.pickup.visitPickupId, reason);
      setRows(cur => cur.filter(r => r.key !== row.key));
      setAuditKey(k => k + 1);
      toast.toast({ variant: 'success', title: 'Pick-up cancelled', message: 'The box is free again.' });
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'The pick-up could not be cancelled.'));
    }
  }

  const clear = () => {
    visitRequest.current++;
    setLoadingVisit(false); setFromRegister(false);
    dropLink();
    setTruck(blankGateOutTruck());
    setRows([]); setResult(null); setError(null); setAttempt(null);
    setGateAt(localInputValue()); setGateAtChanged(false); noteArrival(null);
    paid.reset();
  };

  if (!branchId) {
    return <div className="gecko-card gecko-card-padded gecko-dash-placeholder">
      No depot is assigned to this account.
    </div>;
  }
  if (!mayView && !permissionsReady) return <AccessPending />;
  if (!mayView) {
    return <div className="gecko-card gecko-card-padded gecko-dash-placeholder">
      You do not have permission to record gate moves at this depot.
    </div>;
  }

  const picked = !!truck.truckVisitId;
  const allReleased = picked && rows.length > 0 && outstanding.length === 0;

  return (
    <div className="gecko-stack gecko-stack-lg gecko-eirin-page">
      <div className="gecko-page-header">
        <div className="gecko-page-header-left">
          <h1 className="gecko-page-title">Gate Out</h1>
          <p className="gecko-page-subtitle">{branch?.displayName}</p>
        </div>
        <div className="gecko-page-header-right">
          {picked && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={clear}>
              <Icon name="x" size={13} /> Another truck
            </button>
          )}
        </div>
      </div>

      {/* ── 1 · the truck in front of the clerk ─────────────────────────── */}
      {/* -menus: the registration field opens a picker, and a card that clips
          would cut it off at its own edge. */}
      <div className="gecko-card gecko-card-padded gecko-stack gecko-card-menus">
        <div className="gecko-row gecko-row-between gecko-row-start">
          <div className="gecko-row gecko-gap-2h">
            <div className="gecko-step-badge">1</div>
            <div className="gecko-card-title">Truck</div>
          </div>
          {truck.visitNo && (
            <div className="gecko-row gecko-gap-2 gecko-flex-wrap gecko-gateout-head-right">
              <GateOutReprints truckVisitId={truck.truckVisitId} visitNo={truck.visitNo}
                receipts={truckReceipts(rows, paid.byRow)} resolving={loadingVisit || paid.loading}
                onRefresh={() => void paid.resolve(truck.truckVisitId, rows)}
                mayPrintTruckIn={mayPrintEir} mayPrintReceipts={mayPrintReceipts} />
              <div className="gecko-visit-chip">
                <Icon name="truck" size={13} />
                <span className="gecko-text-mono">{truck.visitNo}</span>
              </div>
            </div>
          )}
        </div>

        <div className="gecko-gate-truck-grid">
          <GateField label="Registration no." required>
            <TruckInYardPicker branchId={branchId} value={truck.truckPlate}
              onPick={v => void pickTruck(v)} onClear={clear} />
          </GateField>
          <GateField label="Haulier" frozen>
            <div className="gecko-readonly-value"><PartyName code={truck.haulierCode} resolve /></div>
          </GateField>
          <GateField label="Truck category" frozen>
            <div className="gecko-readonly-value gecko-text-mono">{truck.truckCategoryCode || '—'}</div>
          </GateField>
          <GateField label="Driver" frozen>
            <div className="gecko-readonly-value">{truck.driverName || '—'}</div>
          </GateField>
          {/* Read off the visit the box came in on — the number to ring when a
              truck is holding up a lane. */}
          <GateField label="Mobile" frozen>
            <div className="gecko-readonly-value gecko-text-mono">{truck.driverMobile || '—'}</div>
          </GateField>
          {/* Back-dating (owner 2026-12-15): no floor, 24-hour, the same box as
              Gate In. Fixed once every box on the truck is released. */}
          <GateField label="Gate date &amp; time" required span={2} error={timeIssue ?? undefined}
            hint={!mayBackdate && picked && outstanding.length > 0
              ? 'Saved as the time of release. Dating a move back needs the back-date right.' : undefined}>
            <DateField withTime value={gateAt} disabled={!picked || outstanding.length === 0 || !mayBackdate}
              max={localInputValue().slice(0, 10)} invalid={!!timeIssue}
              aria-label="Gate out date"
              onChange={v => { setGateAt(v); setGateAtChanged(true); setAttempt(null); }} />
            {picked && longStay && outstanding.length > 0 && (
              <div className="gecko-eirin-finding gecko-eirin-finding-override gecko-gateout-longstay">
                <Icon name="alertCircle" size={13} />
                <span>
                  This truck came in {formatDateTime(arrivedAt)}. If it already left, set the real time before you release.
                </span>
              </div>
            )}
          </GateField>
        </div>
        {linkState.loading && <div className="gecko-cell-meta">Reading the truck…</div>}
      </div>

      {linkState.note && <div className="gecko-alert gecko-alert-warning" role="status">{linkState.note}</div>}
      <ErrorBanner error={linkState.error} fallback="The truck could not be read."
        retry={linkedVisit ? { onClick: () => void openLinked(linkedVisit), label: 'Try again' } : undefined} />

      {saving && <GateSaveOverlay title="Releasing the boxes…" message={savingMessage} onCancel={cancelSave} />}
      {/* Save again only where the release never got a clean answer — the same
          attempt replays, so it cannot release a box twice. */}
      <ErrorBanner error={error} fallback="The truck could not be gated out."
        retry={error && outstanding.length > 0
          && (error.code === SAVE_CANCELLED || error.status === 0 || error.status >= 500 || isCashWindowNotReady(error))
          ? { onClick: () => void release(), busy: saving } : undefined} />

      {/* ── 2 · what it came to collect ─────────────────────────────────── */}
      {picked && (
        <div className="gecko-card gecko-card-padded gecko-stack">
          <div className="gecko-row gecko-gap-2h">
            <div className="gecko-step-badge">2</div>
            <div>
              <div className="gecko-card-title">Boxes to collect</div>
              {rows.length > 0 && (
                <div className="gecko-card-subtitle">
                  {outstanding.length} to release of {rows.length}
                </div>
              )}
            </div>
          </div>

          {loadingVisit ? (
            <div className="gecko-dash-placeholder">Reading the truck…</div>
          ) : rows.length === 0 ? (
            <div className="gecko-dash-placeholder">
              This truck came only to drop off — there is nothing to collect.
            </div>
          ) : (
            <div className="gecko-stack-sm">
              {rows.map(r => {
                const done = !!r.releasedEirNo;
                const issues = releaseIssues(r);
                const pay = paid.byRow[r.key];
                return (
                  <div key={r.key}
                    className={`gecko-move-card${done ? ' gecko-move-card-done' : ''}`}>
                    <div className="gecko-move-head">
                      <span className="gecko-move-kind gecko-move-kind-out">
                        <Icon name="arrowUp" size={12} /> Pick-up
                      </span>
                      <span className="gecko-cell-meta gecko-text-mono">{r.pickup.orderNo}</span>
                      <span className="gecko-cell-meta">{r.pickup.equipmentTypeCode}</span>
                      <div className="gecko-move-spacer" />
                      {pay?.kind === 'cash' && mayPrintReceipts ? (
                        <RowCouponLink receiptId={pay.receiptId} receiptNo={pay.receiptNo} />
                      ) : pay?.kind === 'credit' ? (
                        <span className="gecko-gateout-credit">Credit</span>
                      ) : null}
                      {done ? (
                        <span className="gecko-move-eir">
                          <Icon name="shieldCheck" size={13} />
                          <span className="gecko-text-mono">{r.releasedEirNo}</span>
                          {r.releasedPdfUrl && mayPrintEir && (
                            <button className="gecko-link gecko-link-button" disabled={printingEir !== null}
                              onClick={() => void printReleasedEir(r.key, r.releasedPdfUrl!, r.releasedEirNo)}>
                              {printingEir === r.key ? 'preparing…' : 'print'}
                            </button>
                          )}
                        </span>
                      ) : (
                        <span className={`gecko-move-ready${issues.length ? ' gecko-move-ready-no' : ''}`}>
                          {issues.length ? issues.join(' · ') : 'Ready'}
                        </span>
                      )}
                      {!done && mayCancelPickup && (
                        <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm"
                          onClick={() => void cancel(r)}>
                          Not going
                        </button>
                      )}
                    </div>

                    {shownFindings(r.findings).length > 0 && (
                      <div className="gecko-move-notes">
                        {shownFindings(r.findings).map((f, i) => (
                          <div key={`${f.code}-${i}`}
                            className={`gecko-eirin-finding gecko-eirin-finding-${f.severity === 'BLOCK' ? 'block' : f.severity === 'INFO' ? 'info' : 'override'}`}>
                            <Icon name={f.severity === 'INFO' ? 'info' : 'alertCircle'} size={13} />
                            <span>{f.message}</span>
                          </div>
                        ))}
                        {/* THE DIG. The warning above says how many boxes stand
                            on this one; this lists them in the order the yard
                            must lift them, each with a Move for whoever may.
                            Not a blocker: the truck is not turned away for it. */}
                        {r.findings.some(f => f.code === 'BOXES_ON_TOP') && (
                          <BoxesOnTop containerNo={r.containerNo.toUpperCase()} canMove={canMoveYard}
                            onMoved={() => void look(r.key)} />
                        )}
                      </div>
                    )}

                    {!done && (
                      <div className="gecko-move-body">
                        <div className="gecko-gate-grid-4">
                          <GateField label="Container no." required
                            hint={yardChooses(r) ? 'The yard chooses — key the box loaded.' : undefined}
                            error={r.error?.forField('containerNo')}>
                            <input className="gecko-input gecko-text-mono" value={r.containerNo} maxLength={14}
                              onChange={e => patchRow(r.key, {
                                containerNo: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''),
                                findings: [],
                              })}
                              onBlur={() => void look(r.key)} />
                          </GateField>
                          <GateField label="Seal #1">
                            <input className="gecko-input gecko-text-mono" value={r.sealNo1} maxLength={20}
                              onChange={e => patchRow(r.key, { sealNo1: e.target.value.toUpperCase() })} />
                          </GateField>
                          <GateField label="Seal #2">
                            <input className="gecko-input gecko-text-mono" value={r.sealNo2} maxLength={20}
                              aria-label="Seal 2"
                              onChange={e => patchRow(r.key, { sealNo2: e.target.value.toUpperCase() })} />
                          </GateField>
                          <GateField label="Status">
                            <select className="gecko-input" value={r.conditionCode}
                              onChange={e => patchRow(r.key, { conditionCode: e.target.value })}>
                              <option value="">—</option>
                              {conditions.map(c => (
                                <option key={c.conditionCode} value={c.conditionCode}>
                                  {c.conditionCode} - {c.descriptionEn}
                                </option>
                              ))}
                            </select>
                          </GateField>
                          <GateField label="Remarks" span={2}>
                            <input className="gecko-input" value={r.remarks} maxLength={300}
                              onChange={e => patchRow(r.key, { remarks: e.target.value })} />
                          </GateField>
                        </div>
                        {r.looking && <div className="gecko-cell-meta">Checking the box…</div>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="gecko-row gecko-row-between gecko-flex-wrap gecko-gap-2">
            <span className="gecko-cell-meta">
              {rows.some(isBlocked) ? 'A refusal above has to be cleared before the truck can go.' : ''}
            </span>
            <div className="gecko-row gecko-gap-2">
              {result && fromRegister && (
                <Link href="/gate/truck-in-register" className="gecko-btn gecko-btn-outline gecko-btn-sm">
                  Back to waiting trucks
                </Link>
              )}
              {mayDepart && (rows.length === 0 || allReleased || result?.truckLeftAt) && (
                <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={departing}
                  onClick={depart}>
                  <Icon name="truck" size={13} /> {departing ? 'Letting out…' : 'Truck out'}
                </button>
              )}
              {outstanding.length > 0 && !mayRecord && (
                <span className="gecko-cell-meta">{READ_ONLY_NOTE}</span>
              )}
              {outstanding.length > 0 && mayRecord && (
                <button className="gecko-btn gecko-btn-primary gecko-btn-sm"
                  disabled={saving || ready.length === 0 || !!clockIssue || !!rowClock} onClick={release}>
                  <Icon name="check" size={13} />
                  {saving ? 'Releasing…' : `Release ${ready.length} box${ready.length === 1 ? '' : 'es'}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* The truck's visit trail: arrived, each EIR, pick-ups planned and
          cancelled, amended, left. Departing clears the form, and with it this. */}
      {truck.truckVisitId && (
        <AuditLogSection title="Truck visit log" path={`/api/tos/gate/visits/${truck.truckVisitId}/audit`}
          refreshKey={auditKey} showRef />
      )}

      {result?.truckLeftAt && (
        <div className="gecko-card gecko-card-padded gecko-saved-trip">
          <Icon name="shieldCheck" size={18} />
          <span>
            <span className="gecko-text-mono">{result.visitNo}</span> — nothing left to collect. The truck is out.
          </span>
          {' '}
          <Link href="/gate/eir-out-register" className="gecko-link">EIR-Out register</Link>
        </div>
      )}
    </div>
  );
}
