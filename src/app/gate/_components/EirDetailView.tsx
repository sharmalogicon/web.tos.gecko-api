"use client";
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { Modal } from '@/components/ui/Modal';
import { PartyName } from '@/components/ui/PartyName';
import { useToast } from '@/components/ui/Toast';
import { useApi, type Paged } from '@/lib/api/use-api';
import { apiDownload, apiSend, saveBlob } from '@/lib/api/client';
import { ApiError } from '@/lib/api/problem';
import { useSession } from '@/lib/auth/session';
import { RIGHTS } from '@/lib/auth/rights';
import { formatContainerNo, formatDateTime, type TruckVisit } from '@/lib/api/tos';
import { formatBaht, visitQuotePath, type VisitQuote } from '@/lib/api/window';
import { codeLabel, useCodeList } from '@/lib/api/lookups';
import { statusLabel } from '@/lib/format';
import { EIR_PRINT_NOTE, openPdf } from '@/lib/api/open-pdf';
import { couponPdfPath, receiptPdfPath } from '@/lib/api/receipts';
import { receiptByNo } from '@/lib/api/cash-bills';
import { RECEIPTS_LIST_PATH, type ReceiptRow } from '@/lib/api/reports';
import { AmendTruckModal } from './AmendTruckModal';
import {
  GATE_API, attachmentsPath, eirPath, formatBytes, formatKg,
  type ContainerHolds, type EirDetail, type GateAttachment, type Survey,
} from '@/lib/api/gate-eir';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { AuditLogSection } from '@/components/audit/AuditLogSection';

/**
 * EIR DETAIL — one gate transaction, live against gecko_tos.
 *
 * The move, its seals, the survey of that move with its damages, the photos,
 * the truck visit it came on, and the holds on the box NOW. The printed EIR is
 * the API's PDF. Each button has its own right at this depot (owner 2026-12-26):
 * print, amend the truck, delete (void).
 */
export function EirDetailView({ id }: { id: string }) {
  const { can, canAt } = useSession();
  const toast = useToast();
  const eir = useApi<EirDetail>(`${GATE_API}/transactions/${id}`);
  const e = eir.data;
  const surveys = useApi<Paged<Survey>>(e ? `${GATE_API}/surveys?gateTransactionId=${e.gateTransactionId}&pageSize=20` : null);
  const photos = useApi<GateAttachment[]>(e ? attachmentsPath('GATE_TRANSACTION', e.gateTransactionId) : null);
  const visit = useApi<TruckVisit>(e ? `${GATE_API}/visits/${e.truckVisitId}` : null);
  const holds = useApi<ContainerHolds>(e && can(RIGHTS.hold.view) ? `/api/tos/containers/${e.containerNo}/holds` : null);
  // What the whole truck visit was charged — cash taken at the window against
  // credit on an account. 404 simply means the visit's moves cost nothing.
  // Labels for the derived visit mode, as the tenant worded them.
  const pudoModes = useCodeList('PICKUP_DROPOFF_MODE');
  const charges = useApi<VisitQuote>(
    e && canAt(RIGHTS.cash.collect, e.branchId) ? visitQuotePath(e.truckVisitId) : null);
  const [voiding, setVoiding] = useState(false);
  /** Bumped after an amend or a void on this screen, so an open audit log re-reads. */
  const [auditKey, setAuditKey] = useState(0);
  const [amending, setAmending] = useState(false);
  /**
   * Amending the truck (plate, driver, haulier) has its own right. A voided
   * EIR is not edited at all: it is history, and the replacement carries the
   * corrected truck.
   */
  const mayAmend = !!e && e.status !== 'VOIDED' && !!visit.data
    && canAt(RIGHTS.gate.truckEdit, e.branchId);
  const [printing, setPrinting] = useState(false);
  /** Which of the other documents is being fetched, if any. */
  const [printingDoc, setPrintingDoc] = useState<'truck-in' | 'coupon' | 'receipt' | null>(null);

  const register = e?.direction === 'OUT' ? '/gate/eir-out' : '/gate/eir-in';
  const mayVoid = !!e && e.status !== 'VOIDED' && canAt(RIGHTS.gate.void, e.branchId);
  /** The EIR and the truck-in form. */
  const mayPrint = !!e && canAt(RIGHTS.gate.print, e.branchId);
  // The receipt and coupon print on their own right: without it the API answers
  // 403, so the button is not offered rather than shown and refused.
  const mayPrintReceipt = !!e && canAt(RIGHTS.receipt.print, e.branchId);

  /**
   * The other two papers a gate clerk hands over.
   *
   * TRUCK-IN FORM is the visit's, not the EIR's — one truck, one form, however
   * many boxes it brought — so it is keyed on truckVisitId.
   *
   * COUPON is the RECEIPT's: it is what a driver spends at the barrier to take
   * a box out, so it only exists where money was taken. The quote answers a
   * receipt NUMBER and the PDF wants an id, so the number is resolved first —
   * the same lookup the receipts register uses.
   *
   * Both are authorised endpoints, so both fetch the bytes with the token and
   * hand over a blob. A plain link would answer 401.
   */
  /**
   * EVERY RECEIPT ON THIS VISIT, NOT THE FIRST ONE.
   *
   * A split receipt is several tax invoices, and the driver leaves with a
   * coupon for each — one slip per receipt, each listing only its own boxes.
   * This was `.find(…)`, which kept the first number and silently dropped the
   * rest: on EIR-KTC-2610-00120 the special-trailer charge printed and the
   * ADMIN FEE did not, while the table above listed both (owner 2026-10-28).
   *
   * Deduplicated, in the order the charges table shows them — the same
   * traversal, so the buttons and the table cannot disagree about which
   * receipt is first.
   */
  /**
   * THE EIR'S OWN WORD AS A FALLBACK (owner, 2026-12-08). A cash drop-off with
   * a receipt showed neither Print receipt nor Coupon: the visit quote named no
   * receipt for it, because its paid charges never got keyed to the truck
   * visit. The EIR itself says which receipt paid for its coupon, so when the
   * quote is silent that number is used — a paid move always has its paper.
   */
  /**
   * LAST RESORT: THE RECEIPTS REGISTER, BY BOOKING (owner, 2026-12-08). On a
   * walk-in drop-off paid at the gate neither the quote nor the coupon named
   * the receipt, yet it exists — and a truck paying for one booking has that
   * booking's number on the receipt. So the register is searched for it, from
   * the day before the move to today, gate-issued and not voided.
   */
  /**
   * THE API'S OWN ANSWER FIRST (asked 2026-12-08, docs/EIR_RECEIPTS_FOR_API.md).
   * Once the EIR carries `receipts`, it is the truth for this move and the
   * three guesses below are not consulted. Undefined = an older API build.
   */
  const apiKnows = Array.isArray(e?.receipts);
  const apiNos = [...new Set((e?.receipts ?? [])
    .filter(r => r.status === 'ISSUED' && r.receiptNo)
    .map(r => r.receiptNo as string))];
  const quoteNamesNone = !(charges.data?.boxes ?? []).some(b => (b.lines ?? []).some(l => l.receiptNo));
  const dayOf = (d: Date) => d.toLocaleDateString('en-CA');   // yyyy-MM-dd, the depot's day
  const searchRegister = !!e && !apiKnows && !e.coupon?.receiptNo && (charges.data !== null || charges.error !== null) && quoteNamesNone
    // Asked on the cash right alone: a clerk who took the money may reprint
    // it, and whether the register answers is the API's call, not a guess here.
    && !!e.orderNo && canAt(RIGHTS.cash.collect, e.branchId);
  const registered = useApi<Paged<ReceiptRow>>(searchRegister && e
    ? `${RECEIPTS_LIST_PATH}?branchId=${encodeURIComponent(e.branchId)}`
      + `&from=${dayOf(new Date(new Date(e.transactionAt).getTime() - 86_400_000))}&to=${dayOf(new Date())}`
      + `&status=ISSUED&issuedFrom=GATE&search=${encodeURIComponent(e.orderNo)}&pageSize=50`
    : null);
  const registerNos = (registered.data?.items ?? [])
    .filter(r => r.orderNo === e?.orderNo)
    .map(r => r.receiptNo);

  const eirReceiptNo = e?.coupon?.receiptNo ?? null;
  const orEirReceipt = (nos: string[]) =>
    nos.length > 0 ? nos : apiKnows ? apiNos : eirReceiptNo ? [eirReceiptNo] : [...new Set(registerNos)];

  const receiptNos = orEirReceipt([...new Set(
    (charges.data?.boxes ?? [])
      .flatMap(b => b.lines ?? [])
      .map(l => l.receiptNo)
      .filter((n): n is string => Boolean(n)),
  )]);

  /**
   * THE RECEIPTS OF THIS GATE TRANSACTION, not of the whole truck.
   *
   * The coupon above is deliberately visit-wide — it is what the driver spends
   * at the barrier, and a truck leaves once. A RECEIPT is a tax invoice for a
   * move, and this screen is one move: printing the receipt for the box in the
   * next bay, from this box's page, would hand the driver the wrong paper.
   * `VisitQuoteBox.gateTransactionId` says which box is which, so it is used.
   *
   * THE FALLBACK IS NOT DECORATION. That field is typed `string | null`, and if
   * the quote ever stops filling it, a strict filter would match nothing and
   * the button would quietly never appear again — a screen that silently loses
   * a feature is the bug that is hardest to notice. So: scope to this
   * transaction when the quote says which transaction its boxes belong to, and
   * fall back to the visit when it says nothing at all.
   */
  const quoteBoxes = charges.data?.boxes ?? [];
  const boxesHere = quoteBoxes.some(b => b.gateTransactionId)
    ? quoteBoxes.filter(b => b.gateTransactionId === e?.gateTransactionId)
    : quoteBoxes;
  // This move's own receipts: the API's list when it sends one, which is
  // already scoped to this gate transaction.
  const receiptNosHere = apiKnows ? apiNos : orEirReceipt([...new Set(
    boxesHere
      .flatMap(b => b.lines ?? [])
      .map(l => l.receiptNo)
      .filter((n): n is string => Boolean(n)),
  )]);

  const printTruckIn = async () => {
    if (!e) return;
    setPrintingDoc('truck-in');
    try {
      await openPdf(`${GATE_API}/visits/${e.truckVisitId}/truck-in.pdf`, `${e.visitNo}-truck-in.pdf`);
    } catch (err: unknown) {
      toast.toast({ variant: 'danger', title: 'Truck-in form not printed',
        message: err instanceof ApiError ? err.title : 'Could not reach the Gecko API.' });
    } finally {
      setPrintingDoc(null);
    }
  };

  /**
   * ONE COUPON PER RECEIPT, AWAITED IN TURN.
   *
   * A failure on one must not cost the others: a 404 means that part simply
   * has no coupon (it was credit, or the coupon was never issued), and the
   * other parts are still owed to the driver. So each is tried, the failures
   * are collected, and ONE toast at the end names what printed and what did
   * not — rather than a toast per receipt, or a silent stop halfway.
   *
   * A 403 is the exception and stops the run: the cash-collect permission is
   * not per receipt, so the second would refuse exactly as the first did.
   *
   * If the browser blocks the second tab, `openPdf` saves the file instead.
   * That is its own deliberate fallback and nothing here second-guesses it:
   * the clerk ends up with the document either way.
   */
  /**
   * ONE FUNCTION FOR BOTH PAPERS. The coupon and the receipt are the same
   * errand — resolve each receipt number to its id, fetch that id's PDF with
   * the token — and differ only in which document and what to call it. Written
   * twice they would drift, and the half that drifts is the half nobody tests.
   */
  const printDocs = async (nos: string[], kind: 'receipt' | 'coupon') => {
    if (nos.length === 0) return;
    setPrintingDoc(kind);
    const pathOf = kind === 'coupon' ? couponPdfPath : receiptPdfPath;
    const suffix = kind === 'coupon' ? '-coupon.pdf' : '.pdf';
    const noun = kind === 'coupon' ? 'coupon' : 'receipt';
    const Noun = kind === 'coupon' ? 'Coupon' : 'Receipt';
    const printed: string[] = [];
    const missing: string[] = [];
    let refused: string | null = null;
    try {
      for (const no of nos) {
        try {
          const receipt = await receiptByNo(no);
          await openPdf(pathOf(receipt.receiptId), `${no}${suffix}`);
          printed.push(no);
        } catch (err: unknown) {
          const api = err instanceof ApiError ? err : null;
          if (api?.status === 404) { missing.push(no); continue; }
          refused = api?.status === 403
            ? `Printing a ${noun} needs the receipt print permission.`
            : api?.title ?? 'Could not reach the Gecko API.';
          break;
        }
      }
    } finally {
      setPrintingDoc(null);
    }

    const list = (xs: string[]) => xs.join(', ');
    if (refused) {
      toast.toast({ variant: 'danger', title: `${Noun}s not printed`, message: refused });
    } else if (printed.length === 0) {
      toast.toast({ variant: 'danger', title: `No ${noun} printed`,
        message: `No ${noun} was issued on ${list(missing)}.` });
    } else if (missing.length > 0) {
      toast.toast({ variant: 'warning', title: `Some ${noun}s printed`,
        message: `Printed ${list(printed)}; no ${noun} on ${list(missing)}.` });
    } else if (printed.length > 1) {
      // Silent for a single document, as it always was — the tab opening IS the
      // feedback. Several is worth saying out loud, because a blocked tab
      // turns into a saved file the clerk has to go and find.
      toast.toast({ variant: 'success', title: `${printed.length} ${noun}s sent to print`,
        message: list(printed) });
    }
  };

  const printEir = async () => {
    if (!e) return;
    setPrinting(true);
    try {
      // Values only, onto the depot's pre-printed stationery — so it OPENS for
      // printing rather than landing in Downloads for someone to find later.
      await openPdf(`${GATE_API}/transactions/${e.gateTransactionId}/eir.pdf`, `${e.eirNo}.pdf`);
    } catch (err: unknown) {
      toast.toast({ variant: 'danger', title: 'EIR not printed', message: err instanceof ApiError ? err.title : 'Could not reach the Gecko API.' });
    } finally {
      setPrinting(false);
    }
  };

  if (eir.error) {
    return (
      <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto' }}>
        <ErrorBanner
          error={eir.error}
          heading={eir.error.status === 404 ? 'No such EIR at your depots' : undefined}
        />
        <Link href="/gate/eir-in" className="gecko-btn gecko-btn-ghost gecko-btn-sm">Back to the register</Link>
      </div>
    );
  }
  if (!e) return <div className="gecko-cell-meta" style={{ padding: 24 }}>Loading the EIR…</div>;

  const surveyRows = surveys.data?.items ?? [];

  /**
   * THE NUMBERS THE DEPOT QUOTES.
   *
   * `orderNo` is Gecko's own filing number — right for the URL, wrong for the
   * heading: nobody at the lane asks for BK-KTC-2610-00185, they ask for the
   * carrier's booking or the B/L. The register has led with these since
   * 2026-10-08 and the detail now agrees with it.
   *
   * Straight off the EIR since 2026-10-28. It briefly came off the truck visit
   * instead, because the summary carried `carrierRef` when the detail did not;
   * the visit is no longer needed for it, so the number no longer waits on a
   * second read to appear.
   */
  const bookingRef = e.carrierRef || e.subBlNo || null;

  /**
   * THE COUPON, in full. `gateAuthorizationId` alone could only ever say
   * yes — which coupon, on what channel, against which receipt was a question
   * the EIR could not answer. `coupon` answers it (API 2026-10-28).
   */
  const coupon = e.coupon ?? null;

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto', paddingBottom: 60 }}>
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <Link href={register} className="gecko-link gecko-cell-meta">← {e.direction === 'OUT' ? 'EIR-Out' : 'EIR-In'} register</Link>
          <div className="gecko-row gecko-row-baseline gecko-stack-md gecko-mt-1">
            <h1 className="gecko-page-title">{e.eirNo}</h1>
            <span className={`gecko-badge gecko-badge-${e.status === 'VOIDED' ? 'error' : 'success'}`}>{statusLabel(e.status)}</span>
            {e.isLate && <span className="gecko-badge gecko-badge-warning">late, on record</span>}
            {e.sealMismatch && <span className="gecko-badge gecko-badge-warning">seal differs</span>}
          </div>
          <div className="gecko-page-subtitle gecko-mt-1">
            Gate-{e.direction.toLowerCase()} · {formatContainerNo(e.containerNo)} · {e.movementCode} · {e.fullEmpty.toLowerCase()} · {formatDateTime(e.transactionAt)}
          </div>
        </div>
        <div className="gecko-toolbar">
          {/* Enabled on a VOIDED EIR too: it prints with a VOID mark, and a
              clerk asked to show why a move was cancelled needs that paper. */}
          {mayPrint && (<>
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={printEir} disabled={printing}>
            <Icon name="print" size={14} /> {printing ? 'Preparing…' : 'Print EIR (pre-printed form)'}
          </button>
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
            onClick={printTruckIn} disabled={printingDoc !== null}
            title="One form for the whole truck visit, however many boxes it brought">
            <Icon name="download" size={14} />
            {printingDoc === 'truck-in' ? 'Preparing…' : 'Truck-in form'}
          </button>
          </>)}
          {/* Only where money was taken: a coupon is what the driver spends at
              the barrier, so a visit that was charged nothing has none.

              THE COUNT IS ON THE BUTTON when the receipt was split, because
              "Coupon" on a button that produces two documents is how the
              second one goes unnoticed. */}
          {/* THE RECEIPT — the tax invoice for this move's money, the same
              document the gate-in screen offers the moment the cash is taken.
              Shown only where this gate transaction actually has one: a free
              move, or one billed to an account, has no receipt to print, and a
              button that always answers "nothing to print" teaches a clerk to
              stop believing the toolbar. */}
          {receiptNosHere.length > 0 && mayPrintReceipt && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              onClick={() => void printDocs(receiptNosHere, 'receipt')} disabled={printingDoc !== null}
              title={receiptNosHere.length === 1
                ? `Tax invoice ${receiptNosHere[0]}`
                : `One receipt per part: ${receiptNosHere.join(', ')}`}>
              <Icon name="print" size={14} />
              {printingDoc === 'receipt'
                ? 'Preparing…'
                : receiptNosHere.length > 1
                  ? `Print receipt ×${receiptNosHere.length}`
                  : 'Print receipt'}
            </button>
          )}
          {receiptNos.length > 0 && mayPrintReceipt && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              onClick={() => void printDocs(receiptNos, 'coupon')} disabled={printingDoc !== null}
              title={receiptNos.length === 1
                ? `The cash bill for receipt ${receiptNos[0]}`
                : `One cash bill per receipt: ${receiptNos.join(', ')}`}>
              <Icon name="print" size={14} />
              {printingDoc === 'coupon'
                ? 'Preparing…'
                : receiptNos.length > 1
                  ? `Coupons (cash bill) ×${receiptNos.length}`
                  : 'Coupon (cash bill)'}
            </button>
          )}
          {/* DELETE, in the clerk's word, in the project's destructive style
              (gecko-btn-danger + the trash icon, as every other delete on the
              system reads). It is still a VOID underneath — the number is kept
              and never reused — which is why the dialog says so before it is
              pressed, and why the EIR stays readable afterwards, badged
              DELETED rather than gone. */}
          {mayVoid && (
            <button className="gecko-btn gecko-btn-danger gecko-btn-sm" onClick={() => setVoiding(true)}>
              <Icon name="trash" size={14} /> Delete EIR
            </button>
          )}
          {/* ONE LINK PER RECEIPT, so a part can be reprinted on its own —
              which is exactly what a clerk needs when the browser blocked the
              second tab and only the first coupon came out. Only shown when
              there is more than one; a single receipt has the button. */}
          {receiptNos.length > 1 && mayPrintReceipt && (
            <div className="gecko-print-note gecko-print-note-left">
              {receiptNosHere.map(no => (
                <button key={`r-${no}`} className="gecko-link gecko-link-button gecko-coupon-reprint"
                  disabled={printingDoc !== null}
                  onClick={() => void printDocs([no], 'receipt')}>
                  Receipt {no}
                </button>
              ))}
              {receiptNos.map(no => (
                <button key={`c-${no}`} className="gecko-link gecko-link-button gecko-coupon-reprint"
                  disabled={printingDoc !== null}
                  onClick={() => void printDocs([no], 'coupon')}>
                  Coupon {no}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {e.status === 'VOIDED' && (
        <div className="gecko-alert gecko-alert-error">
          <Icon name="alertCircle" size={18} />
          <div>
            <div style={{ fontWeight: 600 }}>Deleted {formatDateTime(e.voidedAt)}</div>
            <div>{e.voidReason ?? 'No reason recorded.'} The number is kept and never reused; the move is re-recorded at the gate desk.</div>
          </div>
        </div>
      )}

      {/* The truck first and full width: it is the thing in front of the clerk,
          and everything below is about the box it brought. */}
        <Section title="Truck" action={mayAmend && (
          <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm"
            onClick={() => setAmending(true)}>
            <Icon name="edit" size={14} /> Edit
          </button>
        )}>
          <Facts>
          <Line label="Plate" value={e.truckPlate} />
          <Line label="Visit" value={e.visitNo} />
          <Line label="Trip" value={e.tripType === 'PICK_UP_CONT' ? 'Pick-up' : 'Drop-off'} />
          <Line label="Category" value={e.truckCategoryCode ?? '—'} />
          {/* The VISIT's mode, derived by the server from the moves that stand.
              A voided EIR changes it, which is why it is read, never counted here. */}
          {visit.data?.pickupDropoffMode && (
            <Line label="Visit mode" value={codeLabel(pudoModes.values, visit.data.pickupDropoffMode)} />
          )}
          {visit.data && (
            <>
              {visit.data.trailerPlate && <Line label="Trailer" value={visit.data.trailerPlate} />}
              <Line label="Haulier" value={<PartyName code={visit.data.haulierCode} name={visit.data.haulierName} />} />
              <Line label="Driver" value={visit.data.driverName ?? '—'} />
              {visit.data.driverMobile && <Line label="Mobile" value={visit.data.driverMobile} />}
              <Line label="Arrived / left" value={`${formatDateTime(visit.data.arrivedAt)} / ${formatDateTime(visit.data.gateOutAt)}`} />
              {visit.data.transactions.filter(t => t.gateTransactionId !== e.gateTransactionId).map(t => (
                <Line key={t.gateTransactionId} label="Also on this truck"
                      value={<Link href={eirPath(t.direction, t.gateTransactionId)} className="gecko-link">{t.eirNo} · {formatContainerNo(t.containerNo)}</Link>} />
              ))}
            </>
          )}
          </Facts>
        
        </Section>

      {/* Then the move on the left, the BOX on the right. Seals, reefer and
          weights are one subject and used to be split across two cards and two
          rows, so a clerk checking a reefer read half of it above the fold. */}
      <div className="gecko-grid-2" style={{ gap: 20 }}>
        <Section title="The move">
          <Facts>
          <Line label="Booking" value={
            <>
              <Link href={`/bookings/${e.bookingId}`} className="gecko-link">{bookingRef ?? e.orderNo}</Link>
              {/* Kept, small: it is still the number that files the order. */}
              {bookingRef && <div className="gecko-cell-meta gecko-text-mono">{e.orderNo}</div>}
            </>
          } />
          <Line label="Line" value={<PartyName code={e.lineCode} name={e.lineName} />} />
          {/* WHO THE DEPOT IS SERVING. It was absent from this card until the
              API started sending it: the customer is the booking's, and no
              gate read carried it before 2026-10-28. */}
          <Line label="Customer" value={<PartyName code={e.customerCode} name={e.customerName} />} />
          <Line label="Equipment" value={[e.equipmentTypeCode, e.isoCode].filter(Boolean).join(' · ') || '—'} />
          <Line label="Position" value={e.positionText ?? '—'} />
          <Line label="Recorded" value={formatDateTime(e.recordedAt)} />
          {e.replacesGateTransactionId && (
            <Line label="Reissue of" value={<Link href={eirPath(e.direction, e.replacesGateTransactionId)} className="gecko-link">the deleted EIR</Link>} />
          )}
          {e.remarks && <Line label="Remarks" value={e.remarks} />}
          <Line label="Customs permit" value={e.customsPermitNo ?? '—'} />
          <Line label="Paperless code" value={e.paperlessCode ?? '—'} />
          <Line label="Next location" value={e.nextLocationCode ?? '—'} />
          </Facts>
        
        </Section>

        <Section title="The box">
          <Facts>
          <Line label="Gross" value={formatKg(e.grossWeightKg)} />
          <Line label="Tare" value={formatKg(e.tareWeightKg)} />
          <Line label="VGM" value={e.vgmKg == null ? '—' : `${formatKg(e.vgmKg)}${e.vgmMethod ? ` (${e.vgmMethod})` : ''}`} />
          <Line label="Max gross" value={formatKg(e.maxGrossWeightKg)} />
          <Line label="Cargo" value={formatKg(e.cargoWeightKg)} />
          <Line label="Weight source" value={e.weightSource ?? '—'} />
          {/* Container class IS the grade — there is no separate field. */}
          <Line label="Condition / class" value={[e.conditionCode, e.gradeCode].filter(Boolean).join(' / ') || '—'} />
          <Line label="Material" value={e.materialCode ?? '—'} />
          {e.tempObservedC != null && <Line label="Temperature seen" value={`${e.tempObservedC} °C`} />}
          {(e.ventSetting || e.humidityPct != null || e.gensetNo || e.clipOnNo) && (
            <Line label="Reefer" value={[
              e.ventSetting && `vent ${e.ventSetting}`,
              e.humidityPct != null && `${e.humidityPct}% RH`,
              e.gensetNo && `genset ${e.gensetNo}`,
              e.clipOnNo && `clip-on ${e.clipOnNo}`,
            ].filter(Boolean).join(' · ')} />
          )}
          </Facts>

          {/* The seals belong with the box they are on, not in a card of their
              own two rows further down. */}
          <div className="gecko-eir-seals">
            <div className="gecko-stat-label gecko-mb-1">Seals ({e.seals.length})</div>
            {e.seals.length === 0 ? <div className="gecko-cell-meta">No seal recorded.</div> : (
              <table className="gecko-table gecko-table-compact">
                <thead><tr><th>Seal</th><th>Type</th><th>Intact</th><th>Matches</th></tr></thead>
                <tbody>
                  {e.seals.map(sl => (
                    <tr key={sl.sealNo}>
                      <td className="gecko-mono">{sl.sealNo}</td>
                      <td>{sl.sealType.toLowerCase()}</td>
                      <td>{sl.isIntact ? 'yes' : <span className="gecko-badge gecko-badge-xs gecko-badge-warning">broken</span>}</td>
                      <td>{sl.matchesDeclared == null ? '—' : sl.matchesDeclared ? 'yes' : <span className="gecko-badge gecko-badge-xs gecko-badge-warning">no</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Section>


      </div>

      {charges.data && (
        <Section title="What this truck visit was charged">
          <table className="gecko-table">
            <thead>
              <tr><th>Box</th><th>Charge</th><th className="gecko-num">Amount</th><th className="gecko-num">VAT</th><th className="gecko-num">Total</th><th>Term</th><th>Receipt</th></tr>
            </thead>
            <tbody>
              {charges.data.boxes.flatMap(box => box.lines.map((l, i) => (
                <tr key={`${box.gateTransactionId}-${l.chargeCode}-${i}`}>
                  <td className="gecko-mono">{i === 0 ? formatContainerNo(box.containerNo ?? '') : ''}</td>
                  <td>
                    {l.description || l.chargeCode}
                    {l.isGateCharge && <span className="gecko-badge gecko-badge-xs gecko-badge-gray"> per trip</span>}
                  </td>
                  <td className="gecko-num">{formatBaht(l.amount)}</td>
                  <td className="gecko-num">{formatBaht(l.taxAmount)}</td>
                  <td className="gecko-num">{formatBaht(l.sellingAmount)}</td>
                  <td>
                    <span className={`gecko-badge gecko-badge-xs ${l.paymentTerm === 'CASH' ? 'gecko-badge-success' : 'gecko-badge-warning'}`}>
                      {l.paymentTerm}
                    </span>
                  </td>
                  <td className="gecko-cell-meta">{l.receiptNo ?? l.status}</td>
                </tr>
              )))}
            </tbody>
          </table>
          {/* `Line` is a <tr>. These two were inside a <div>, which is invalid
              HTML and threw a hydration error on every visit to this page —
              "<tr> cannot be a child of <div>". They belong in a table like
              every other fact on the card. */}
          <Facts>
            <Line label="Paid at the window" value={formatBaht(charges.data.paidNow.total)} />
            <Line label="Billed later" value={formatBaht(charges.data.billedLater.total)} />
          </Facts>
        </Section>
      )}

      <Section title="Overrides and cut-off">
          <Facts>
        <Line label="Cut-off applied" value={e.cutoffKindApplied ? `${e.cutoffKindApplied} · ${formatDateTime(e.cutoffAtApplied)}` : '—'} />
        <Line label="Late override" value={e.lateOverrideReason ?? '—'} />
        <Line label="Check-digit override" value={e.checkDigitOverrideReason ?? '—'} />
        {/* WHICH COUPON, NOT WHETHER. This said a bare "yes" until the API
            started sending the coupon itself (2026-10-28): a supervisor asked
            what paid for a move could not answer it from the EIR.

            REVOKED AFTER IT WAS SPENT is a real case — the move still stands,
            and the coupon is marked rather than quietly reported as good.
            `receiptNo` is the receipt holding this box NOW, which after a
            split is not the one `couponRef` names; it is the one to pull from
            the drawer. Null on CREDIT, which has no receipt at all. */}
        <Line label="Paid by coupon" value={
          !coupon
            ? (e.gateAuthorizationId ? 'yes' : '—')
            : <>
              <span className={coupon.revokedAt ? 'gecko-tone-warning' : undefined}>
                <span className="gecko-text-mono">{coupon.couponRef}</span>
                {' · '}
                <span className={`gecko-badge gecko-badge-xs gecko-badge-${coupon.paymentChannel === 'CASH' ? 'success' : 'warning'}`}>
                  {coupon.paymentChannel}
                </span>
              </span>
              <div className="gecko-cell-meta">
                {coupon.receiptNo
                  ? <>on receipt <span className="gecko-text-mono">{coupon.receiptNo}</span></>
                  : coupon.paymentChannel === 'CREDIT'
                    ? 'on account — no receipt'
                    : 'no live receipt — it was deleted'}
              </div>
              {coupon.revokedAt && (
                <div className="gecko-cell-meta gecko-tone-warning">
                  Revoked {formatDateTime(coupon.revokedAt)}, after it was spent at the gate.
                  {coupon.revokeReason ? ` ${coupon.revokeReason}` : ''} The move still stands.
                </div>
              )}
            </>
        } />
          </Facts>
        
      </Section>

      {/* HIDDEN on the owner's call (2026-10-08): Survey, Photos and scans,
          and Holds on this box. The reads that fed them are left in place above
          — they cost one call each and the day these come back it is this block
          that returns, not the plumbing. Restore from
          docs/snapshots/eir-detail.three-column-2026-10-08.tsx */}

      {/* The EIR's own trail, and its truck visit's — the amend above changes
          the visit, and the visit trail is where that and the truck's other
          EIRs and pick-ups are told. */}
      {e && <AuditLogSection path={`${GATE_API}/transactions/${e.gateTransactionId}/audit`} refreshKey={auditKey} />}
      {e && <AuditLogSection title="Truck visit log" path={`${GATE_API}/visits/${e.truckVisitId}/audit`}
        refreshKey={auditKey} showRef />}

      {/* The EIR prints VALUES ONLY onto pre-printed stationery. At "Fit to
          page" every value lands a few millimetres out and the whole form is
          wrong — which nobody notices until a driver is holding it. At the foot
          of the page (owner, 2026-12-08), so the toolbar holds only buttons. */}
      <p className="gecko-print-note-foot">{EIR_PRINT_NOTE}</p>

      {amending && e && visit.data && (
        <AmendTruckModal eir={e} visit={visit.data}
          onClose={() => setAmending(false)}
          onSaved={() => { setAmending(false); visit.reload(); eir.reload(); setAuditKey(k => k + 1); }} />
      )}

      {voiding && (
        <VoidModal eir={e} onClose={() => setVoiding(false)}
                   onVoided={() => { setVoiding(false); eir.reload(); setAuditKey(k => k + 1); }} />
      )}
    </div>
  );
}

function SurveyBlock({ survey: s }: { survey: Survey }) {
  const photos = useApi<GateAttachment[]>(attachmentsPath('SURVEY', s.surveyId));
  return (
    <div className="gecko-stack" style={{ gap: 10 }}>
      <div className="gecko-row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong>{s.surveyType.replace('_', ' ').toLowerCase()}</strong>
        <span className={`gecko-badge gecko-badge-xs gecko-badge-${s.isServiceable ? 'success' : 'error'}`}>{s.isServiceable ? 'serviceable' : 'unserviceable'}</span>
        <span className="gecko-cell-meta">{formatDateTime(s.surveyedAt)} · {s.surveyorName ?? '—'} · condition {s.conditionCode ?? '—'} / grade {s.gradeCode ?? '—'}</span>
        {s.holdsApplied.map(h => <span key={h} className="gecko-badge gecko-badge-xs gecko-badge-warning">{h} applied</span>)}
      </div>
      {s.remarks && <div>{s.remarks}</div>}
      {s.damages.length === 0 ? <div className="gecko-cell-meta">No damage recorded.</div> : (
        <table className="gecko-table">
          <thead><tr><th>#</th><th>Damage</th><th>Location</th><th>Component</th><th>Size (cm)</th><th>Qty</th><th>Remarks</th></tr></thead>
          <tbody>
            {s.damages.map(d => (
              <tr key={d.surveyDamageId}>
                <td>{d.lineNo}</td>
                <td>{d.damageCode}{d.makesUnserviceable && <span className="gecko-badge gecko-badge-xs gecko-badge-error" style={{ marginLeft: 4 }}>unserviceable</span>}
                  <div className="gecko-cell-meta">{d.damageDescription}{d.isPreExisting ? ' · pre-existing' : ''}</div></td>
                <td>{d.locationCode ?? '—'}</td>
                <td>{d.componentCode ?? '—'}</td>
                <td>{d.lengthCm == null && d.widthCm == null ? '—' : `${d.lengthCm ?? '?'} × ${d.widthCm ?? '?'}`}</td>
                <td>{d.quantity}</td>
                <td>{d.remarks ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <AttachmentList rows={photos.data} error={photos.error} empty="No survey photo." />
    </div>
  );
}

function AttachmentList({ rows, error, empty }: { rows: GateAttachment[] | null; error: ApiError | null; empty: string }) {
  if (error) return <div className="gecko-field-error">{error.title}</div>;
  if (!rows) return <div className="gecko-cell-meta">Loading…</div>;
  if (rows.length === 0) return <div className="gecko-cell-meta">{empty}</div>;
  return (
    <div className="gecko-row" style={{ gap: 12, flexWrap: 'wrap' }}>
      {rows.map(a => <AttachmentTile key={a.attachmentId} a={a} />)}
    </div>
  );
}

/** The content endpoint needs the bearer token, so the file is fetched and shown from a blob. */
function AttachmentTile({ a }: { a: GateAttachment }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const isImage = a.contentType.startsWith('image/');
  useEffect(() => {
    if (!isImage) return;
    let gone = false;
    let made: string | null = null;
    apiDownload(`${GATE_API}/attachments/${a.attachmentId}/content`)
      .then(f => { if (!gone) { made = URL.createObjectURL(f.blob); setUrl(made); } })
      .catch(() => { if (!gone) setFailed(true); });
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [a.attachmentId, isImage]);

  const open = async () => {
    const f = await apiDownload(`${GATE_API}/attachments/${a.attachmentId}/content`);
    saveBlob(f.blob, f.filename ?? `${a.attachmentId}${a.contentType === 'application/pdf' ? '.pdf' : ''}`);
  };

  return (
    <button type="button" className="gecko-card" onClick={open} title="Download"
            style={{ width: 160, padding: 8, textAlign: 'left', cursor: 'pointer' }}>
      <div style={{ height: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--gecko-gray-50)', borderRadius: 4, overflow: 'hidden' }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a blob URL, not an optimisable asset */}
        {url ? <img src={url} alt={a.caption ?? 'gate photo'} style={{ maxWidth: '100%', maxHeight: '100%' }} />
          : <Icon name={failed ? 'alertCircle' : 'fileText'} size={28} />}
      </div>
      <div className="gecko-cell-meta" style={{ marginTop: 6 }}>{a.caption ?? a.contentType}</div>
      <div className="gecko-cell-meta">{formatDateTime(a.takenAt ?? a.createdAt)} {formatBytes(a.sizeBytes)}</div>
    </button>
  );
}

function VoidModal({ eir, onClose, onVoided }: { eir: EirDetail; onClose: () => void; onVoided: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);

  const submit = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await apiSend('POST', `${GATE_API}/transactions/${eir.gateTransactionId}/void`, { reason: reason.trim(), rowVersion: eir.rowVersion });
      toast.toast({ variant: 'success', title: `${eir.eirNo} deleted`, message: 'The step it completed is open again. Re-record the move at the gate desk.' });
      onVoided();
    } catch (e: unknown) {
      setFailure(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
    } finally {
      setBusy(false);
    }
  };

  const stale = failure?.status === 409;
  const general = failure && !failure.forField('reason') ? failure : null;

  return (
    <Modal isOpen onClose={onClose} title={`Delete ${eir.eirNo}`}
           subtitle={`${formatContainerNo(eir.containerNo)} · ${eir.movementCode}. The number is kept and never reused; the booking step and the yard go back to how they were.`}
           footer={
             <>
               <button className="gecko-btn gecko-btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
               {stale
                 ? <button className="gecko-btn gecko-btn-primary" onClick={onVoided}>Reload the EIR</button>
                 : <button className="gecko-btn gecko-btn-danger" onClick={submit} disabled={busy || reason.trim().length < 3}>
                     {busy ? 'Deleting…' : <><Icon name="trash" size={15} /> Delete EIR</>}
                   </button>}
             </>
           }>
      <div className="gecko-stack" style={{ gap: 14 }}>
        {general && (
          <div className={`gecko-alert gecko-alert-${stale ? 'warning' : 'error'}`}>
            <Icon name="alertCircle" size={18} />
            <div>
              <div className="gecko-alert-title">{general.title}</div>
              {general.explanation && <div>{general.explanation}</div>}
            </div>
          </div>
        )}
        <div className="gecko-form-group">
          <label className="gecko-form-label">Why is it being deleted? *</label>
          <textarea className="gecko-input" rows={3} maxLength={300} value={reason} onChange={ev => setReason(ev.target.value)}
                    placeholder="e.g. Wrong box keyed at the desk" />
          {failure?.forField('reason') && <div className="gecko-field-error">{failure.forField('reason')}</div>}
        </div>
      </div>
    </Modal>
  );
}

/** A card. `action` puts a control on the title row — the truck's Edit. */
function Section({ title, action, children }: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="gecko-card gecko-card-padded">
      <div className="gecko-row gecko-row-between gecko-mb-2">
        <div className="gecko-stat-label">{title}</div>
        {action}
      </div>
      {children}
    </div>
  );
}

/**
 * One fact about the move.
 *
 * The value carried NO size class, so it inherited the page base and rendered
 * at roughly twice the app's own key-value size — a 20RF the size of a heading
 * next to a 10px label. It is on `gecko-kv-value` now, the same 13px every
 * other detail screen uses, so this page reads like the rest of Gecko.
 */
/**
 * The facts of a move, as a TABLE.
 *
 * They were label/value flex rows, which meant every card set its own column
 * width by eye and none of them lined up — and a label with no width of its own
 * sat straight against its value. A table column is one width for every row in
 * it, decided by the browser, and it is what the rest of Gecko already uses.
 */
function Facts({ children }: { children: React.ReactNode }) {
  return (
    <table className="gecko-table gecko-table-compact gecko-eir-facts">
      <tbody>{children}</tbody>
    </table>
  );
}

function Line({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <tr>
      <th scope="row" className="gecko-eir-fact-label">{label}</th>
      <td className="gecko-eir-fact-value">{value}</td>
    </tr>
  );
}
