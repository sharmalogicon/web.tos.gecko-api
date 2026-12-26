"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useToast } from '@/components/ui/Toast';
import { SendToInvoiceModal, type InvoiceCandidate } from '../statement/_components/StatementModals';
import { Icon } from '@/components/ui/Icon';
import { PartyName } from '@/components/ui/PartyName';
import { DateField } from '@/components/ui/DateField';
import { PartyPicker, type PartyPickerHandle } from '@/components/ui/PartyPicker';
import type { PartyRole } from '@/lib/api/parties';
import { usePartyName } from '@/lib/api/party-names';
import { ApiError, api, apiDownload, apiGet, saveBlob } from '@/lib/api/client';
import { openPdf } from '@/lib/api/open-pdf';
import { useApi, useApiList } from '@/lib/api/use-api';
import { useServerList } from '@/lib/api/use-server-list';
import { useFacility } from '@/lib/api/facility';
import { useSession } from '@/lib/auth/session';
import { AccessPending } from '@/components/ui/AccessPending';
import { useMovements } from '@/lib/api/lookups';
import { useOrderTypeVocabulary } from '@/lib/api/order-types';
import { formatDate } from '@/lib/format';
import { type Unbilled } from '@/lib/api/charges';
import { RIGHTS } from '@/lib/auth/rights';
import {
  PROGRESS_LABELS, UNBILLED_ORDERS_PATH, UNBILLED_PROGRESS, blankUnbilledQuery, money,
  selectionTotals, unbilledChargesReportPath, unbilledExportPath, unbilledLinesPath, unbilledParams, UNBILLED_LINES_BATCH,
  unbilledOrdersPagePath, unbilledStatementBody, unbilledStatementPath, unbilledSummaryPath, UNBILLED_SELECT_ALL_PAGE,
  type UnbilledDateBy, type UnbilledLine, type UnbilledOrder, type UnbilledOrdersPage, type UnbilledProgress,
  type UnbilledQuery,
} from '@/lib/api/unbilled-orders';
import { ErrorBanner } from '@/components/ui/ErrorBanner';

/**
 * UNBILLED ORDERS — Vector's billing worklist, on §22.
 *
 * Two grids and the relationship between them is the screen: the top lists
 * ORDERS worked and not invoiced; clicking one — or ticking several — shows the
 * CHARGE LINES they would put on an invoice. Ticking is a separate column from
 * clicking, because reading an order and choosing it are different acts, and a
 * clerk reads several before deciding.
 *
 * The lines read is per order (it answers 400 without `OrderNo`), so several
 * ticked orders mean several reads, concatenated.
 */

/**
 * The three filters that are a COMPANY rather than a code typed by hand.
 *
 * They are resolved before every search and they are what the chips above the
 * grid name, so the set lives here rather than being written out three times.
 */
const PARTY_FILTERS = ['agentCode', 'forwarderCode', 'customerCode'] as const;
type PartyFilter = (typeof PARTY_FILTERS)[number];

const FILTER_LABELS: Record<PartyFilter, string> = {
  agentCode: 'Agent',
  forwarderCode: 'Forwarder',
  customerCode: 'Billing customer',
};

interface PartyRow { partyCode: string; nameEn: string }
interface OrderTypeRow { orderTypeCode: string; descriptionEn: string; bookingTypeCode?: string | null; isActive?: boolean }

export default function UnbilledOrdersPage_() {
  const router = useRouter();
  const [invoicing, setInvoicing] = useState(false);
  const toast = useToast();
  const { can, canAt, permissionsReady } = useSession();
  const { branch } = useFacility();
  const branchId = branch?.branchId ?? '';
  // One right per button (src/lib/auth/rights.ts). The screen's own view right
  // is screen only (the API reads the charges on revenue.charge.view); the
  // buttons are asked at the current depot.
  const mayView = can(RIGHTS.unbilled.view);
  const mayExport = canAt(RIGHTS.unbilled.export, branchId);
  const mayCreditInvoice = canAt(RIGHTS.invoice.issue, branchId);
  const mayCashInvoice = canAt(RIGHTS.cash.collect, branchId);

  const [form, setForm] = useState<UnbilledQuery>(blankUnbilledQuery);
  const [applied, setApplied] = useState<UnbilledQuery>(blankUnbilledQuery);
  /**
   * The ticked orders, WITH their rows: a tick on page 1 still counts once the
   * grid shows page 3, and "Select all matching" ticks orders never on screen.
   * The totals strip is summed from these, not from the page.
   */
  const [picked, setPicked] = useState<Map<string, UnbilledOrder>>(new Map());
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  /** What each company box could not be made sense of. Empty is the normal day. */
  const [filterErrors, setFilterErrors] = useState<Partial<Record<PartyFilter, string>>>({});
  const [searching, setSearching] = useState(false);
  /** Set when a send met lines someone else had already invoiced. */
  const [overtaken, setOvertaken] = useState(false);

  const set = (p: Partial<UnbilledQuery>) => setForm(f => ({ ...f, ...p }));

  // The pickers answer what was typed into them and never picked — see search().
  const agentPicker = useRef<PartyPickerHandle>(null);
  const forwarderPicker = useRef<PartyPickerHandle>(null);
  const customerPicker = useRef<PartyPickerHandle>(null);
  const pickers: Record<PartyFilter, React.RefObject<PartyPickerHandle | null>> = {
    agentCode: agentPicker, forwarderCode: forwarderPicker, customerCode: customerPicker,
  };

  const orders = useServerList<UnbilledOrder>(
    UNBILLED_ORDERS_PATH, unbilledParams(applied, branchId), 'orders', !!branchId && mayView);
  const page = orders.data as unknown as UnbilledOrdersPage | null;
  const rows = useMemo(() => orders.rows ?? [], [orders.rows]);

  /**
   * The payer summary keeps its place, and now answers the SAME question as
   * the grid: `applied`, not the whole depot. The path carries the filters, so
   * it re-reads itself on Search, on Reset and on a chip's ✕ with nothing to
   * remember to reload.
   */
  const summary = useApi<Unbilled>(
    branchId && mayView ? unbilledSummaryPath(applied, branchId) : null);

  // The three party filters SEARCH the server (PartyPicker). They were
  // pageSize=200 dropdowns, which stopped partway through the alphabet and left
  // the rest unreachable (owner 2026-10-15).
  const { data: orderTypeRows } = useApiList<OrderTypeRow>('/api/master/order-types?pageSize=200');
  const { movements } = useMovements();
  const vocabulary = useOrderTypeVocabulary();

  const bookingTypes = vocabulary.data?.bookingTypes ?? [];
  // Vector rebinds the order types to the chosen booking type (`BindOrderType`,
  // line 119) — a clerk filtering EXPORT should not be offered import types.
  const orderTypes = (orderTypeRows ?? []).filter(o =>
    o.isActive !== false && (!form.bookingTypeCode || o.bookingTypeCode === form.bookingTypeCode));

  // ── the lines of whatever is being looked at ──────────────────────────────
  const shown = useMemo(
    () => (picked.size > 0 ? [...picked.keys()] : openOrder ? [openOrder] : []),
    [picked, openOrder]);
  /**
   * One piece of state carrying WHAT it was read for, so "still loading" is
   * derived rather than flagged. Flipping a busy bit from inside the effect is
   * a setState during render in disguise, and the compiler refuses it.
   */
  const [loaded, setLoaded] = useState<{ key: string; lines: UnbilledLine[]; error: string | null }>(
    { key: '', lines: [], error: null });
  /** Bumped after an invoice is raised: those lines are INVOICED and must go. */
  const [linesNonce, setLinesNonce] = useState(0);
  const readKey = `${shown.join(',')}|${JSON.stringify(applied)}|${linesNonce}`;
  const shownKey = shown.join(',');

  // Nothing selected is handled at render, not by clearing state here: a
  // setState run straight from an effect makes React render twice for nothing,
  // and the compiler rightly refuses it.
  useEffect(() => {
    if (!branchId || shownKey === '') return;
    let cancelled = false;
    // Batches ONE AFTER ANOTHER, never all at once: the database takes only so
    // many reads at a time, and a page of ticks must not use them all.
    const read = async () => {
      const orders = shownKey.split(',');
      const all: UnbilledLine[][] = [];
      for (let i = 0; i < orders.length && !cancelled; i += UNBILLED_LINES_BATCH) {
        all.push(await apiGet<UnbilledLine[]>(unbilledLinesPath(applied, branchId, orders.slice(i, i + UNBILLED_LINES_BATCH))));
      }
      return all.flat();
    };
    read()
      .then(lines => { if (!cancelled) setLoaded({ key: readKey, lines, error: null }); })
      .catch((e: unknown) => {
        if (cancelled) return;
        setLoaded({
          key: readKey, lines: [],
          error: e instanceof Error ? e.message : 'The charge lines could not be read.',
        });
      });
    return () => { cancelled = true; };
    // The CONTENT of the selection and the filters decide the read.
  }, [readKey, shownKey, branchId, applied]);

  // Stale rows from a previous selection must never show under a new one.
  const fresh = loaded.key === readKey;
  const linesBusy = shownKey !== '' && !fresh;
  const linesError = fresh ? loaded.error : null;
  const visibleLines = fresh ? loaded.lines : [];

  const totals = useMemo(() => selectionTotals([...picked.values()], picked), [picked]);

  /**
   * SELECT ALL N MATCHING — every page, not just this one.
   *
   * The pages are read ONE AFTER ANOTHER at UNBILLED_SELECT_ALL_PAGE a page:
   * the database takes only so many reads at once. Stop (or Esc) ends it and
   * ticks nothing, and a new search ends it too: those orders answered a
   * question nobody is asking any more.
   */
  const [selectingAll, setSelectingAll] = useState<{ read: number; of: number } | null>(null);
  const selectAbort = useRef<AbortController | null>(null);
  const stopSelectingAll = useCallback(() => {
    selectAbort.current?.abort();
    selectAbort.current = null;
    setSelectingAll(null);
  }, []);
  useEffect(() => stopSelectingAll, [applied, branchId, stopSelectingAll]);
  useEffect(() => {
    if (!selectingAll) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') stopSelectingAll(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectingAll, stopSelectingAll]);
  const selectAllMatching = async () => {
    selectAbort.current?.abort();
    const ac = new AbortController();
    selectAbort.current = ac;
    setSelectingAll({ read: 0, of: orders.total });
    const all = new Map<string, UnbilledOrder>();
    try {
      for (let p = 1; ; p++) {
        const pg = await api<UnbilledOrdersPage>(
          unbilledOrdersPagePath(applied, branchId, p, UNBILLED_SELECT_ALL_PAGE), { signal: ac.signal });
        if (ac.signal.aborted) return;
        for (const o of pg.items) all.set(o.orderNo, o);
        setSelectingAll({ read: all.size, of: pg.totalCount });
        if (pg.items.length < UNBILLED_SELECT_ALL_PAGE || p * UNBILLED_SELECT_ALL_PAGE >= pg.totalCount) break;
      }
      setPicked(all);
    } catch (e) {
      if (ac.signal.aborted) return;
      toast.toast({
        variant: 'danger', title: 'Not every order could be ticked',
        message: `${e instanceof ApiError ? (e.explanation ?? e.message) : 'The list could not be read.'} Nothing was ticked; try again.`,
      });
    } finally {
      if (selectAbort.current === ac) { selectAbort.current = null; setSelectingAll(null); }
    }
  };

  /**
   * PRINT STATEMENT — the ticked orders, or everything found when none are.
   * 409: nothing in it is unbilled any more (invoiced meanwhile), so the list
   * is read again rather than left offering what is gone.
   */
  const [stating, setStating] = useState<'pdf' | 'xlsx' | null>(null);
  const printStatement = async (format: 'pdf' | 'xlsx') => {
    setStating(format);
    const body = unbilledStatementBody(applied, branchId, [...picked.keys()]);
    const name = `unbilled-statement-${new Date().toISOString().slice(0, 10)}.${format}`;
    try {
      if (format === 'pdf') await openPdf(unbilledStatementPath('pdf'), name, body);
      else {
        const file = await apiDownload(unbilledStatementPath('xlsx'), body);
        saveBlob(file.blob, file.filename ?? name);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        toast.toast({ variant: 'warning', title: 'Nothing left to print', message: e.explanation ?? e.message });
        setPicked(new Map());
        setLinesNonce(n => n + 1);
        orders.reload();
        summary.reload();
      } else {
        toast.toast({
          variant: 'danger', title: 'The statement could not be made',
          message: e instanceof ApiError ? (e.explanation ?? e.message) : 'Try again.',
        });
      }
    } finally {
      setStating(null);
    }
  };

  /**
   * SEARCH — INCLUDING THE COMPANY A CLERK TYPED AND NEVER PICKED.
   *
   * On 2026-11-01 at GECKO a clerk typed one company into Billing customer,
   * pressed Search, and was given every company in the depot; they then ticked
   * all nine orders and were refused by the invoice modal for mixing payers.
   * The cause was here: a PartyPicker only sets its value when a suggestion is
   * clicked or Enter is pressed, so `customerCode` stayed '' and no
   * `CustomerCode` was sent. The API filters perfectly — the screen never asked
   * it to.
   *
   * So each company box is resolved against the server first. One match is
   * taken, exactly as Enter does. Anything else STOPS the search and says which
   * case it was: a grid of everybody is a worse answer than a question.
   */
  const search = async () => {
    setSearching(true);
    try {
      const next = { ...form };
      const problems: Partial<Record<PartyFilter, string>> = {};
      for (const key of PARTY_FILTERS) {
        const picker = pickers[key].current;
        if (!picker) continue;
        const said = await picker.commit();
        if (said.kind === 'taken') next[key] = said.code;
        else if (said.kind === 'many') problems[key] = 'Pick the company from the list.';
        else if (said.kind === 'none') {
          problems[key] = said.inactive > 0
            ? `Only retired companies match “${said.text}”.`
            : `No company matches “${said.text}”.`;
        }
        else if (said.kind === 'failed') problems[key] = said.message;
      }
      setFilterErrors(problems);
      // The grid keeps showing what it showed: nothing was narrowed, and
      // nothing was quietly widened either.
      if (Object.keys(problems).length > 0) return;
      setForm(next);
      setApplied(next);
      setPicked(new Map());
      setOpenOrder(null);
      setOvertaken(false);
    } finally {
      setSearching(false);
    }
  };

  const reset = () => {
    const blank = blankUnbilledQuery();
    setForm(blank); setApplied(blank); setPicked(new Map()); setOpenOrder(null);
    setFilterErrors({}); setOvertaken(false);
  };

  /** Picking the company answers the question Search asked about it. */
  const clearFilterError = (key: PartyFilter) =>
    setFilterErrors(e => (e[key] === undefined ? e : { ...e, [key]: undefined }));

  /** A chip's ✕: that one filter goes and the grid is read again at once. */
  const clearFilter = (patch: Partial<UnbilledQuery>) => {
    setForm(f => ({ ...f, ...patch }));
    setApplied(a => ({ ...a, ...patch }));
    setPicked(new Map());
    setOpenOrder(null);
  };

  /** What the grid is filtered by — the APPLIED query, never the form. */
  const chips = appliedChips(applied);
  /** The form has moved on from what the grid is showing. */
  const unapplied = (Object.keys(form) as (keyof UnbilledQuery)[]).some(k => form[k] !== applied[k]);

  /**
   * The CASH lines of whatever is shown, and the customer they are owed by.
   *
   * A cash bill is one receipt made out to one customer, so lines from a second
   * payer cannot ride along: the button bills the first payer's lines and says
   * how many it left behind. The charges go in the URL by id, which is what the
   * cash-bill screen ticks.
   */
  const cashBill = useMemo(() => {
    const cash = visibleLines.filter(l => l.paymentTermCode === 'CASH');
    const payers = [...new Set(cash.map(l => l.payerCode).filter((v): v is string => Boolean(v)))];
    const payer = payers[0] ?? '';
    const mine = payer ? cash.filter(l => l.payerCode === payer) : [];
    return { payer, lines: mine, left: cash.length - mine.length, payers: payers.length };
  }, [visibleLines]);

  /**
   * The CREDIT lines of whatever is shown, for `/invoices/send`.
   *
   * One invoice is one payer, one branch, one currency — the API refuses a
   * mixed send outright — so the modal asks WHICH payer and sends only that
   * one's lines, leaving the rest on this list for their own invoice. It used
   * to refuse the clerk instead, which is how 2026-11-01 ended in a dead end.
   */
  const creditLines = useMemo<InvoiceCandidate[]>(
    () => visibleLines.filter(l => l.paymentTermCode === 'CREDIT').map(l => ({
      chargeId: l.chargeId,
      paymentTermCode: l.paymentTermCode,
      total: l.total,
      payerCode: l.payerCode,
      payerName: l.payerName,
      chargeCode: l.chargeCode,
      containerNo: l.containerNo,
      currencyCode: l.currencyCode,
    })),
    [visibleLines]);

  const toggle = (o: UnbilledOrder) => setPicked(cur => {
    const next = new Map(cur);
    if (next.has(o.orderNo)) next.delete(o.orderNo); else next.set(o.orderNo, o);
    return next;
  });

  const [exporting, setExporting] = useState(false);
  const exportXlsx = useCallback(async () => {
    setExporting(true);
    try {
      const file = await apiDownload(unbilledExportPath(applied, branchId));
      saveBlob(file.blob, file.filename ?? `unbilled-orders-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch { /* the toast-free path: the button simply stops spinning */ }
    finally { setExporting(false); }
  }, [applied, branchId]);

  /**
   * The CHARGES report, as a document.
   *
   * It takes the same query the grid is showing, so what prints is what the
   * clerk is looking at — not the whole branch.
   */
  const [reporting, setReporting] = useState<'pdf' | 'xlsx' | null>(null);
  const printReport = useCallback(async (format: 'pdf' | 'xlsx') => {
    setReporting(format);
    try {
      await openPdf(unbilledChargesReportPath(applied, branchId, format),
        `unbilled-charges-${new Date().toISOString().slice(0, 10)}.${format}`);
    } catch { /* the button simply stops spinning */ }
    finally { setReporting(null); }
  }, [applied, branchId]);

  if (!mayView && !permissionsReady) return <AccessPending />;
  if (!mayView) {
    return <div className="gecko-card gecko-card-padded gecko-dash-placeholder">
      You do not have permission to view charges.
    </div>;
  }

  const sailingWins = !!(form.vesselCode.trim() || form.voyage.trim()) && !!(form.from || form.to);

  return (
    <div className="gecko-stack gecko-stack-xl gecko-unbilled-page">
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <div className="gecko-row gecko-row-baseline gecko-stack-md">
            <h1 className="gecko-page-title">Unbilled Orders</h1>
            <span className="gecko-badge gecko-badge-success">LIVE</span>
            <span className="gecko-count-badge">{page ? `${orders.total} orders` : '…'}</span>
          </div>
          <div className="gecko-page-subtitle gecko-mt-1">{branch?.displayName}</div>
        </div>
        <div className="gecko-toolbar">
          {mayExport && (<>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={exportXlsx}
              disabled={!branchId || exporting}
              title="The orders grid as a workbook">
              <Icon name="download" size={13} /> {exporting ? 'Preparing…' : 'Orders (Excel)'}
            </button>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              onClick={() => void printReport('pdf')} disabled={!branchId || reporting !== null}>
              {reporting === 'pdf'
                ? <span className="gecko-spinner gecko-spinner-sm" />
                : <Icon name="print" size={13} />}
              {reporting === 'pdf' ? 'Preparing…' : 'Print report'}
            </button>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              onClick={() => void printReport('xlsx')} disabled={!branchId || reporting !== null}>
              {reporting === 'xlsx'
                ? <span className="gecko-spinner gecko-spinner-sm" />
                : <Icon name="download" size={13} />}
              {reporting === 'xlsx' ? 'Preparing…' : 'Report (Excel)'}
            </button>
          </>)}
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={orders.reload}>
            <Icon name="refresh" size={13} /> Refresh
          </button>
        </div>
      </div>

      {/* ── outstanding, by payer ───────────────────────────────────────── */}
      {summary.data && summary.data.lines > 0 && (
        <div className="gecko-card gecko-card-padded gecko-unbilled-summary">
          <div className="gecko-unbilled-summary-total">
            <div className="gecko-stat-label">Outstanding</div>
            <div className="gecko-unbilled-total">{money(summary.data.total)}</div>
            <div className="gecko-cell-meta">{summary.data.lines} lines</div>
          </div>
          <div className="gecko-unbilled-payers">
            {summary.data.payers.slice(0, 6).map(p => (
              <div key={`${p.billTo}-${p.payerCode}`} className="gecko-unbilled-payer">
                <div className="gecko-unbilled-payer-name">{p.payerName ?? p.payerCode ?? p.billTo}</div>
                <div className="gecko-text-mono">{money(p.total, p.currencyCode)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── the filters ─────────────────────────────────────────────────── */}
      <div className="gecko-card gecko-card-padded gecko-stack">
        <div className="gecko-unbilled-filters">
          <Field label="Agent">
            <Party role="SHIPPING_LINE" value={form.agentCode} ref={agentPicker}
              error={filterErrors.agentCode} onChange={v => { set({ agentCode: v }); clearFilterError('agentCode'); }} />
          </Field>
          <Field label="Forwarder">
            <Party role="FORWARDER" value={form.forwarderCode} ref={forwarderPicker}
              error={filterErrors.forwarderCode} onChange={v => { set({ forwarderCode: v }); clearFilterError('forwarderCode'); }} />
          </Field>
          <Field label="Billing customer">
            <Party role="CUSTOMER" value={form.customerCode} ref={customerPicker}
              error={filterErrors.customerCode} onChange={v => { set({ customerCode: v }); clearFilterError('customerCode'); }} />
          </Field>
          <Field label="Booking - B/L no.">
            <input className="gecko-input" value={form.carrierRef}
              onChange={e => set({ carrierRef: e.target.value.toUpperCase() })} />
          </Field>

          <Field label="Booking type">
            <select className="gecko-input" value={form.bookingTypeCode}
              onChange={e => set({ bookingTypeCode: e.target.value, orderTypeCode: '' })}>
              <option value="">All</option>
              {bookingTypes.map(b => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
            </select>
          </Field>
          <Field label="Order type">
            <select className="gecko-input" value={form.orderTypeCode}
              onChange={e => set({ orderTypeCode: e.target.value })}>
              <option value="">All</option>
              {orderTypes.map(o => (
                <option key={o.orderTypeCode} value={o.orderTypeCode}>{o.orderTypeCode}</option>
              ))}
            </select>
          </Field>
          <Field label="Movement">
            <select className="gecko-input" value={form.movementCode}
              onChange={e => set({ movementCode: e.target.value })}>
              <option value="">All</option>
              {movements.map(m => <option key={m.movementCode} value={m.movementCode}>{m.movementCode}</option>)}
            </select>
          </Field>
          <Field label="Payment term">
            <select className="gecko-input" value={form.paymentTermCode}
              onChange={e => set({ paymentTermCode: e.target.value })}>
              <option value="">All</option>
              <option value="CASH">Cash</option>
              <option value="CREDIT">Credit</option>
            </select>
          </Field>

          <Field label="Vessel">
            <input className="gecko-input gecko-text-mono" value={form.vesselCode}
              onChange={e => set({ vesselCode: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Voyage">
            <input className="gecko-input gecko-text-mono" value={form.voyage}
              onChange={e => set({ voyage: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Charge code">
            <input className="gecko-input gecko-text-mono" value={form.chargeCode}
              onChange={e => set({ chargeCode: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Filter by">
            <select className="gecko-input" value={form.progress}
              onChange={e => set({ progress: e.target.value as UnbilledProgress })}>
              {UNBILLED_PROGRESS.map(p => <option key={p} value={p}>{PROGRESS_LABELS[p]}</option>)}
            </select>
          </Field>

          <Field label="Date by">
            <select className="gecko-input" value={form.dateBy} aria-label="Date by"
              onChange={e => set({ dateBy: e.target.value as UnbilledDateBy })}>
              <option value="MOVEMENT">Movement</option>
              <option value="DEPARTURE">Departure</option>
            </select>
          </Field>
          <Field label="From">
            <DateField value={form.from} max={form.to || undefined} aria-label="From date"
              onChange={v => set({ from: v })} />
          </Field>
          <Field label="To">
            <DateField value={form.to} min={form.from || undefined} aria-label="To date"
              onChange={v => set({ to: v })} />
          </Field>
        </div>

        {sailingWins && (
          <div className="gecko-cell-meta">
            The sailing is the period — the dates are not sent while a vessel or voyage is named.
          </div>
        )}

        <div className="gecko-row gecko-row-end gecko-gap-2">
          {unapplied && (
            <span className="gecko-cell-meta gecko-unbilled-unapplied">Filters changed: press Search.</span>
          )}
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={reset}>Reset</button>
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={!branchId || searching}
            onClick={() => void search()}>
            {searching
              ? <span className="gecko-spinner gecko-spinner-sm" />
              : <Icon name="filter" size={13} />}
            {searching ? 'Looking…' : 'Search'}
          </button>
        </div>
      </div>

      <ErrorBanner error={orders.error} />

      {/* ── what the grid is actually filtered by ─────────────────── */}
      {chips.length > 0 && (
        <div className="gecko-filter-chips">
          <span className="gecko-cell-meta">Filtered by</span>
          {chips.map(c => (
            <span key={c.key} className="gecko-filter-chip">
              <span className="gecko-filter-chip-label">{c.label}:</span>
              <span className="gecko-filter-chip-value">
                {c.partyCode ? <PartyChip code={c.partyCode} /> : c.text}
              </span>
              <button type="button" className="gecko-filter-chip-x" aria-label={`Clear ${c.label}`}
                title={`Clear ${c.label}`} onClick={() => clearFilter(c.clear)}>
                <Icon name="x" size={11} />
              </button>
            </span>
          ))}
          <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={reset}>
            Clear all
          </button>
        </div>
      )}

      {applied.dateBy === 'DEPARTURE' && !applied.vesselCode.trim() && !applied.voyage.trim()
        && (page?.linesWithoutDeparture ?? 0) > 0 && (
        <div className="gecko-error-note gecko-error-note-warning">
          <Icon name="alertCircle" size={13} />
          <div>
            {page?.linesWithoutDeparture} charge line{page?.linesWithoutDeparture === 1 ? '' : 's'} of this period
            belong to no container stay and are not listed. Search by Movement to see them.
          </div>
        </div>
      )}

      {overtaken && (
        <div className="gecko-error-note gecko-error-note-warning">
          <Icon name="alertCircle" size={13} />
          <div>Some lines were invoiced a moment ago; the list is up to date now.</div>
        </div>
      )}

      {/* ── the orders ──────────────────────────────────────────────────── */}
      <div className="gecko-card">
        <div className="gecko-row gecko-row-between gecko-unbilled-head">
          <div className="gecko-card-title">Orders</div>
          <div className="gecko-row gecko-gap-2">
            {selectingAll ? (
              <>
                <span className="gecko-cell-meta" role="status">
                  <span className="gecko-spinner gecko-spinner-sm" /> Ticking {selectingAll.read} of {selectingAll.of}…
                </span>
                <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={stopSelectingAll}
                  title="Stop (Esc) — nothing is ticked">
                  <Icon name="x" size={13} /> Stop
                </button>
              </>
            ) : (
              <>
                <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={rows.length === 0}
                  title="The orders on this page"
                  onClick={() => setPicked(new Map(rows.map(o => [o.orderNo, o])))}>Select all</button>
                {orders.total > rows.length && (
                  <button className="gecko-btn gecko-btn-ghost gecko-btn-sm"
                    onClick={() => void selectAllMatching()}>Select all {orders.total} matching</button>
                )}
              </>
            )}
            <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={picked.size === 0 || !!selectingAll}
              onClick={() => setPicked(new Map())}>Unselect all</button>
          </div>
        </div>

        {orders.loading ? (
          <div className="gecko-dash-placeholder">Looking…</div>
        ) : rows.length === 0 ? (
          <div className="gecko-dash-placeholder">
            <div>Nothing unbilled. Credit lines appear here once their box has moved through the gate.</div>
            {applied.paymentTermCode === 'CASH' && (
              <div className="gecko-cell-meta gecko-mt-1">
                Cash is collected before the barrier, so a cash filter is normally empty.
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="gecko-unbilled-scroll">
              <table className="gecko-table gecko-unbilled-orders">
                <thead>
                  <tr>
                    <th className="gecko-unbilled-tick">Select</th>
                    <th>Booking - B/L no.<div className="gecko-cell-meta">Sub-B/L · Order no.</div></th>
                    <th>Booking date</th>
                    <th>Booking type</th>
                    <th>Order type</th>
                    <th>Agent</th>
                    <th>Customer</th>
                    <th>Vessel / Voy</th>
                    <th>Payment term</th>
                    <th>Billed to</th>
                    <th className="gecko-num">Boxes</th>
                    <th className="gecko-num">Lines</th>
                    <th className="gecko-num">Amount</th>
                    <th className="gecko-num">VAT</th>
                    <th className="gecko-num">Total</th>
                    <th>Progress</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(o => (
                    <tr key={o.orderNo}
                      className={`gecko-row-clickable${openOrder === o.orderNo ? ' gecko-row-open' : ''}`}
                      onClick={() => setOpenOrder(o.orderNo)}>
                      <td className="gecko-unbilled-tick" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" className="gecko-checkbox" checked={picked.has(o.orderNo)}
                          aria-label={`Select ${o.orderNo}`} onChange={() => toggle(o)} />
                      </td>
                      <td className="gecko-text-mono gecko-unbilled-nowrap">
                        {o.carrierRef ?? '—'}
                        {o.subBlNo && <div className="gecko-cell-meta">{o.subBlNo}</div>}
                        <div className="gecko-cell-meta">
                          <Link href={`/bookings/${o.bookingId}`} className="gecko-link"
                            onClick={e => e.stopPropagation()}>{o.orderNo}</Link>
                        </div>
                      </td>
                      <td>{formatDate(o.bookedAt)}</td>
                      <td>{o.bookingTypeCode}</td>
                      <td>{o.orderTypeCode}</td>
                      <td><PartyName code={o.agentCode} name={o.agentName} resolve /></td>
                      <td>{o.customerName ?? o.customerCode ?? '—'}</td>
                      <td className="gecko-text-mono">
                        {o.vesselCode || o.voyage ? [o.vesselCode, o.voyage].filter(Boolean).join(' / ') : '—'}
                      </td>
                      <td>{o.paymentTerms?.join(' · ') || '—'}</td>
                      <td>{o.billTo?.join(' · ') || '—'}</td>
                      <td className="gecko-num">{o.boxes}</td>
                      <td className="gecko-num">{o.lines}</td>
                      <td className="gecko-num gecko-text-mono">{o.amount.toFixed(2)}</td>
                      <td className="gecko-num gecko-text-mono">{o.tax.toFixed(2)}</td>
                      <td className="gecko-num gecko-text-mono">{money(o.total, o.currencyCode)}</td>
                      <td>
                        <span className="gecko-cell-meta">{o.stepsDone}/{o.stepsTotal}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {page && (
                  <tfoot>
                    {/* These come back beside totalCount, so they cover every
                        matching order — not only the rows on this page. */}
                    <tr className="gecko-unbilled-foot">
                      <td colSpan={11}>
                        All {orders.total} matching order{orders.total === 1 ? '' : 's'}
                      </td>
                      <td className="gecko-num">{page.lines}</td>
                      <td className="gecko-num gecko-text-mono">{page.amount.toFixed(2)}</td>
                      <td className="gecko-num gecko-text-mono">{page.tax.toFixed(2)}</td>
                      <td className="gecko-num gecko-text-mono">{money(page.total)}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {orders.footer}
          </>
        )}
      </div>

      {/* ── the charge lines ────────────────────────────────────────────── */}
      <div className="gecko-card">
        <div className="gecko-unbilled-head">
          <div className="gecko-card-title">
            Charge lines
            {shown.length === 1 ? <span className="gecko-text-mono"> · {shown[0]}</span> : null}
            {shown.length > 1 ? <span className="gecko-cell-meta"> · {shown.length} orders</span> : null}
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="gecko-dash-placeholder">
            Click an order to see what it would put on an invoice, or tick several.
          </div>
        ) : linesBusy ? (
          <div className="gecko-dash-placeholder">Looking…</div>
        ) : linesError ? (
          <div className="gecko-alert gecko-alert-error">{linesError}</div>
        ) : visibleLines.length === 0 ? (
          <div className="gecko-dash-placeholder">Nothing invoiceable on this order.</div>
        ) : (
          <div className="gecko-unbilled-scroll">
            <table className="gecko-table">
              <thead>
                <tr>
                  <th>Container no.</th>
                  <th>Size - type</th>
                  <th>Charge code<div className="gecko-cell-meta">Description</div></th>
                  <th>Payment term</th>
                  <th>Billed to</th>
                  <th>Movement<div className="gecko-cell-meta">EIR no.</div></th>
                  <th>Date</th>
                  <th className="gecko-num">Qty</th>
                  <th className="gecko-num">Rate</th>
                  <th className="gecko-num">Amount</th>
                  <th className="gecko-num">VAT</th>
                  <th className="gecko-num">Total</th>
                </tr>
              </thead>
              <tbody>
                {visibleLines.map(l => (
                  <tr key={l.chargeId}>
                    <td className="gecko-text-mono">{l.containerNo ?? '—'}</td>
                    <td>{l.equipmentTypeCode ?? '—'}</td>
                    <td className="gecko-text-mono">
                      {l.chargeCode}
                      {l.isTripCharge && <span className="gecko-trip-badge">per truck</span>}
                      {l.chargeName && <div className="gecko-cell-meta gecko-unbilled-sub">{l.chargeName}</div>}
                    </td>
                    <td>{l.paymentTermCode}</td>
                    <td>{l.payerName ?? l.payerCode ?? l.billTo}</td>
                    <td>
                      {l.movementCode ?? '—'}
                      {l.eirNo && <div className="gecko-cell-meta gecko-text-mono">{l.eirNo}</div>}
                    </td>
                    <td>{formatDate(l.pricedForDate)}</td>
                    <td className="gecko-num">{l.quantity}</td>
                    <td className="gecko-num gecko-text-mono">{l.unitRate?.toFixed(2) ?? '—'}</td>
                    <td className="gecko-num gecko-text-mono">{l.amount.toFixed(2)}</td>
                    <td className="gecko-num gecko-text-mono">{l.taxAmount.toFixed(2)}</td>
                    <td className="gecko-num gecko-text-mono">{l.total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── what the ticked orders would become ─────────────────────────── */}
      <div className="gecko-card gecko-card-padded gecko-unbilled-actions">
        <div className="gecko-row gecko-gap-4 gecko-flex-wrap">
          <Fact label="Orders" value={String(totals.orders)} />
          <Fact label="Boxes" value={String(totals.boxes)} />
          <Fact label="Lines" value={String(totals.lines)} />
          {/* A clerk read AMOUNT 2,962.60 here and ฿3,170.00 in the invoice
              modal and took them for two different selections (GECKO,
              2026-11-01). They are the same money either side of 7% VAT, and
              now they say so. */}
          <Fact label="Amount (excl. VAT)" value={totals.amount.toFixed(2)} />
          <Fact label="VAT" value={totals.tax.toFixed(2)} />
          <Fact label="Total (incl. VAT)" value={money(totals.total, totals.currencyCode)} strong />
        </div>
        <div className="gecko-row gecko-gap-2 gecko-flex-wrap">
          {/* Cash does not go to an invoice at all (API owner, 2026-10-08):
              POST /invoices/send is credit only, and a receipt is final, so
              "Existing cash invoice" was removed rather than left disabled.
              This is the whole cash side now, and it works end to end. */}
          {mayCashInvoice && (
            <button
              className="gecko-btn gecko-btn-primary gecko-btn-sm"
              disabled={cashBill.lines.length === 0}
              title={cashBill.lines.length === 0
                ? 'Tick an order with open CASH charges.'
                : cashBill.payers > 1
                  ? `One customer per receipt — ${cashBill.left} line(s) of another payer are left behind.`
                  : `${cashBill.lines.length} cash line(s) of ${cashBill.payer}`}
              onClick={() => router.push(`/billing/cash-bills?${new URLSearchParams({
                customerCode: cashBill.payer,
                charges: cashBill.lines.map(l => l.chargeId).join(','),
              }).toString()}`)}>
              <Icon name="print" size={13} /> New cash invoice
            </button>
          )}
          {/* CREDIT, now real. `POST /api/revenue/invoices/send` has issued credit
              invoices since 2026-10-07; this page simply never called it and kept
              a disabled placeholder saying it was not built.

              "Existing credit invoice" is GONE rather than disabled: the API
              refuses an invoiceNo outright — InvoiceEndpoints.cs:51, "… is
              issued and final." An invoice is raised once and never appended
              to, exactly as a receipt is. */}
          {mayCreditInvoice && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              disabled={creditLines.length === 0}
              title={creditLines.length === 0
                ? 'Tick an order with open CREDIT charges.'
                : `${creditLines.length} credit line(s) on the shown orders`}
              onClick={() => { setOvertaken(false); setInvoicing(true); }}>
              <Icon name="send" size={13} /> New credit invoice
            </button>
          )}
        </div>
        {mayExport && (
          <div className="gecko-row gecko-gap-2 gecko-flex-wrap gecko-unbilled-statement">
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              disabled={!branchId || stating !== null || rows.length === 0}
              title={picked.size > 0 ? `The ${picked.size} ticked order(s)` : 'Everything found'}
              onClick={() => void printStatement('pdf')}>
              {stating === 'pdf' ? <span className="gecko-spinner gecko-spinner-sm" /> : <Icon name="print" size={13} />}
              {stating === 'pdf' ? 'Preparing…' : 'Print statement'}
            </button>
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              disabled={!branchId || stating !== null || rows.length === 0}
              title={picked.size > 0 ? `The ${picked.size} ticked order(s)` : 'Everything found'}
              onClick={() => void printStatement('xlsx')}>
              {stating === 'xlsx' ? <span className="gecko-spinner gecko-spinner-sm" /> : <Icon name="download" size={13} />}
              {stating === 'xlsx' ? 'Preparing…' : 'Statement (Excel)'}
            </button>
            <span className="gecko-cell-meta">
              {picked.size > 0 ? `${picked.size} ticked order(s). ` : 'Nothing ticked: everything found. '}
              Print before invoicing. The statement is not saved.
            </span>
          </div>
        )}
      </div>

      {invoicing && (
        <SendToInvoiceModal
          kind="new" term="CREDIT" selected={creditLines}
          currency={creditLines[0]?.currencyCode ?? 'THB'}
          onClose={() => setInvoicing(false)}
          onStale={() => {
            // Another clerk, or another tab, invoiced these while this list sat
            // open. Re-read rather than leaving the modal arguing with a grid
            // that is already wrong.
            setOvertaken(true);
            setLinesNonce(n => n + 1);
            orders.reload();
            summary.reload();
          }}
          onDone={message => {
            setInvoicing(false);
            setOvertaken(false);
            toast.toast({ variant: 'success', title: 'Credit invoice issued', message });
            // The lines are INVOICED now, so the worklist they came from has to
            // be re-read or it still offers them — the lines, AND the order rows,
            // footer totals and payer summary (2026-10-19: the row kept its old
            // ฿200 after the invoice, so a billed order looked still unbilled).
            setLinesNonce(n => n + 1);
            orders.reload();
            summary.reload();
          }} />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="gecko-form-group">
      <label className="gecko-form-label">{label}</label>
      {children}
    </div>
  );
}

/** A party filter: empty is "all", and clearing the picker goes back to it. */
function Party({ role, value, onChange, error, ref }: {
  role: PartyRole; value: string; onChange: (v: string) => void;
  /** What Search could not make of the text left in the box. */
  error?: string;
  ref?: React.Ref<PartyPickerHandle>;
}) {
  return (
    <PartyPicker role={role} value={value || null} nameFirst placeholder="All — search to narrow…"
      error={error} ref={ref} onChange={code => onChange(code ?? '')} />
  );
}

/** One applied filter, as a chip: what it is, what it says, and what clears it. */
interface Chip {
  key: string;
  label: string;
  /** A company, looked up for its name. */
  partyCode?: string;
  /** Anything else, already in words. */
  text?: string;
  clear: Partial<UnbilledQuery>;
}

/** Back to "all" for one filter — which for Filter by is ALL, not ''. */
const blankValue = (key: keyof UnbilledQuery): Partial<UnbilledQuery> =>
  key === 'progress' ? { progress: 'ALL' }
    : key === 'dateBy' ? { dateBy: 'MOVEMENT' }
      : ({ [key]: '' } as Partial<UnbilledQuery>);

/**
 * THE APPLIED QUERY, IN ONE LINE OF CHIPS.
 *
 * The filter panel shows what the clerk is about to ask for; this shows what
 * the grid in front of them is actually answering. The two are not always the
 * same thing, and when a search silently drops a filter — which is what went
 * wrong on 2026-11-01 — the difference is the only way to see it.
 */
function appliedChips(q: UnbilledQuery): Chip[] {
  const out: Chip[] = [];
  const push = (key: keyof UnbilledQuery, label: string, chip: Partial<Chip>) =>
    out.push({ key, label, clear: blankValue(key), ...chip });

  for (const key of PARTY_FILTERS) {
    if (q[key]) push(key, FILTER_LABELS[key], { partyCode: q[key] });
  }
  const plain = (key: keyof UnbilledQuery, label: string) => {
    const v = String(q[key] ?? '').trim();
    if (v) push(key, label, { text: v });
  };
  plain('carrierRef', 'Booking - B/L no.');
  plain('bookingTypeCode', 'Booking type');
  plain('orderTypeCode', 'Order type');
  plain('movementCode', 'Movement');
  if (q.paymentTermCode) {
    push('paymentTermCode', 'Payment term', {
      text: q.paymentTermCode === 'CASH' ? 'Cash'
        : q.paymentTermCode === 'CREDIT' ? 'Credit' : q.paymentTermCode,
    });
  }
  plain('vesselCode', 'Vessel');
  plain('voyage', 'Voyage');
  plain('chargeCode', 'Charge code');
  if (q.progress !== 'ALL') push('progress', 'Filter by', { text: PROGRESS_LABELS[q.progress] });
  // The sailing REPLACES the dates rather than narrowing them, so only the pair
  // the query actually sends is chipped — see unbilledParams().
  if (!q.vesselCode.trim() && !q.voyage.trim()) {
    if (q.dateBy === 'DEPARTURE') push('dateBy', 'Date by', { text: 'Departure' });
    if (q.from) push('from', 'From', { text: formatDate(q.from) });
    if (q.to) push('to', 'To', { text: formatDate(q.to) });
  }
  return out;
}

/** A company chip reads as a name, with the code behind it for the phone. */
function PartyChip({ code }: { code: string }) {
  const name = usePartyName(code)?.trim();
  return <>{name && name.toUpperCase() !== code.toUpperCase() ? `${name} (${code})` : code}</>;
}

function Fact({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <div className="gecko-stat-label">{label}</div>
      <div className={`gecko-text-mono${strong ? ' gecko-unbilled-total' : ''}`}>{value}</div>
    </div>
  );
}
