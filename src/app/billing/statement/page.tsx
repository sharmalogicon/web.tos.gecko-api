"use client";

/**
 * BOOKING STATEMENT — Vector's Cost Sheet, bound.
 *
 * Two views, as the June 2026 screen had them (kept verbatim at
 * /compare/june/statement) and as the desktop has them:
 *
 *   A  a REGISTER of bookings with money still to bill, and
 *   B  one booking's charges as a single grid, with the actions that change them.
 *
 * View B is bound to GET /api/revenue/charges/statement?orderNo=, which answers
 * everything the grid, the sorting, the six filters and the money cards need in
 * one payload — so filtering costs no round trip.
 *
 * The WRITES are a different story. Of the seven things Vector does to a cost
 * sheet, the API has exactly one: waiving per box and charge code, which cannot
 * tell two lines of the same code apart. The rest — price a line, waive a line
 * by id, lock a rate, add a manual charge, apply one to every box, regenerate,
 * send to an invoice — have no endpoint at all. They are built here against the
 * agreed contracts, so the day the API lands nothing in this screen changes,
 * and until then each says exactly what is missing. See
 * docs/STATEMENT_CHARGE_EDIT_FOR_API.md.
 */

import React, { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterPopover, type FilterField } from '@/components/ui/FilterPopover';
import { useToast } from '@/components/ui/Toast';
import { useApi, useApiList, type Paged } from '@/lib/api/use-api';
import { AuditLogSection } from '@/components/audit/AuditLogSection';
import { INVOICES_PATH, INVOICE_STATUS, isVoided, type InvoiceSummary } from '@/lib/api/invoices';
import { formatDateTime } from '@/lib/format';
import { useSession } from '@/lib/auth/session';
import { useFacility } from '@/lib/api/facility';
import { saveBlob } from '@/lib/api/client';
import { formatContainerNo } from '@/lib/api/tos';
import { toCsv } from '@/lib/api/reports';
import { useCommercialVocabulary, type ChargeCode } from '@/lib/api/charge-codes';
import {
  amount, boxesWithoutCharges, CHARGE_STATUS, flattenStatement, isEditableCharge, isUnpriced,
  payerLabel, SETTLED_LABEL, settledGroup, statementPath, whyNotEditable,
  type BookingStatement, type StatementRow,
} from '@/lib/api/charges';
import type { InvoiceTerm } from './_components/SendToMenu';
import { RIGHTS } from '@/lib/auth/rights';
import { AccessPending } from '@/components/ui/AccessPending';
import { ChargeDetailModal } from './_components/ChargeDetailModal';
import { MoneyCards } from './_components/MoneyCards';
import { SendToMenu, type InvoiceSendAction } from './_components/SendToMenu';
import { StatementRegister } from './_components/StatementRegister';
import { StatementSearchBox } from './_components/StatementSearchBox';
import { candidateOf, ChargeAddModal, RegenerateModal, SendToInvoiceModal, WaiveSelectedModal } from './_components/StatementModals';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { BusyOverlay } from '@/components/ui/BusyOverlay';
import { StatementVasModal } from './_components/StatementVasModal';
import { isStatementVas, statementVasPath, vasMoveOf, type StatementVasMenu } from '@/lib/api/statement-vas';

export default function BookingStatementPage() {
  return (
    <Suspense fallback={<div className="gecko-cell-meta" style={{ padding: 24 }}>Loading…</div>}>
      <Statement />
    </Suspense>
  );
}

type SortKey = 'container' | 'movement' | 'chargeCode' | 'term' | 'billTo'
  | 'qty' | 'rate' | 'amount' | 'total' | 'status';

interface Column { key: SortKey; label: string; title?: string; num?: boolean; width: string }

/**
 * Widths are percentages on a fixed layout: a long Thai customer name must not
 * push Total off the right-hand edge, and the grid must never scroll sideways.
 */
const COLUMNS: Column[] = [
  { key: 'container', label: 'Container', width: '12%' },
  { key: 'movement', label: 'Movement', width: '9%' },
  { key: 'chargeCode', label: 'Charge', width: '19%' },
  { key: 'term', label: 'Term', width: '7%' },
  { key: 'billTo', label: 'Bill to', width: '13%' },
  { key: 'qty', label: 'Qty', num: true, width: '5%' },
  { key: 'rate', label: 'Rate', num: true, width: '10%' },
  { key: 'amount', label: 'Amount', num: true, width: '9%' },
  { key: 'total', label: 'Total', title: 'With VAT', num: true, width: '10%' },
  { key: 'status', label: 'Status', width: '11%' },
];

const valueOf = (r: StatementRow, key: SortKey): string | number => {
  const c = r.charge;
  switch (key) {
    case 'container': return r.containerNo ?? '￿';
    case 'movement': return c.movementCode ?? '￿';
    case 'chargeCode': return c.chargeCode;
    case 'term': return c.paymentTermCode;
    case 'billTo': return payerLabel(c.payerCode, c.payerName);
    case 'qty': return c.quantity;
    case 'rate': return c.unitRate ?? -1;
    case 'amount': return c.amount;
    case 'total': return c.total;
    case 'status': return c.status;
  }
};

/** Amount defaults to the lines worth money; the Filter badge ignores defaults. */
const DEFAULTS: Record<string, string> = {
  query: '', container: '', movement: '', settled: '', term: '', chargeType: '', amount: 'earning',
};

type Dialog =
  | { kind: 'charge'; row: StatementRow }
  | { kind: 'add'; mode: 'manual' | 'ADD' | 'UPDATE' }
  | { kind: 'waive' }
  | { kind: 'regenerate' }
  /** onlyBoxIds: opened from a box with no charges yet — only that box starts ticked. */
  | { kind: 'vas'; onlyBoxIds?: string[] }
  // 'cash-bill' never reaches a dialog — it leaves for the cash-bill screen.
  | { kind: 'send'; action: InvoiceSendAction };

function Statement() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const orderNo = (params.get('orderNo') ?? '').trim().toUpperCase();

  const [typed, setTyped] = useState(orderNo);
  const [filters, setFilters] = useState<Record<string, string>>(DEFAULTS);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'container', dir: 'asc' });
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState(false);

  const { toast } = useToast();
  const { can, canAt, permissionsReady } = useSession();
  const { branch } = useFacility();

  const statement = useApi<BookingStatement>(orderNo ? statementPath(orderNo) : null);
  const s = orderNo ? statement.data : null;

  /**
   * ONE RIGHT PER BUTTON (src/lib/auth/rights.ts). Billing is depot data, so
   * each button is asked at the booking's own depot (the current one until the
   * statement is read). A clerk is never shown an action the server refuses.
   */
  const at = s?.branchId ?? branch?.branchId ?? null;
  const mayView = can(RIGHTS.charge.view);
  const mayPrint = canAt(RIGHTS.charge.statementPrint, at);
  const mayVas = canAt(RIGHTS.charge.vas, at);
  const mayManual = canAt(RIGHTS.charge.manual, at);
  const mayPrice = canAt(RIGHTS.charge.price, at);
  const mayLock = canAt(RIGHTS.charge.lock, at);
  const mayRegenerate = canAt(RIGHTS.charge.regenerate, at);
  const mayWaive = canAt(RIGHTS.charge.waive, at);
  /** The Actions menu: shown when any of its writes is allowed. */
  const mayActions = mayManual || mayWaive || mayRegenerate;
  /** The row's Edit opens the charge panel: price, waive or lock. */
  const mayEdit = mayPrice || mayWaive || mayLock;
  // Sending an invoice and taking the money are different rights: a cash clerk
  // has one and not the other, so the menu offers only what they may do.
  const mayInvoice = canAt(RIGHTS.invoice.issue, at);
  const mayCashBill = canAt(RIGHTS.cash.collect, at);
  /**
   * The order type's VAS offered on the statement, priced per box (owner
   * 2026-12-15). No options — or an API that predates the menu — and the
   * Add VAS button simply is not there.
   */
  const vasMenu = useApi<StatementVasMenu>(orderNo ? statementVasPath(orderNo) : null);
  const vas = orderNo && !vasMenu.error ? vasMenu.data : null;

  const { data: chargeCodes } = useApiList<ChargeCode>('/api/master/charge-codes?pageSize=300');
  const { data: commercial } = useCommercialVocabulary();
  const typeOf = useMemo(() => {
    const byCode = new Map<string, string>();
    for (const c of chargeCodes ?? []) byCode.set(c.chargeCode, c.chargeType);
    return byCode;
  }, [chargeCodes]);

  const all = useMemo(() => (s ? flattenStatement(s) : []), [s]);
  /**
   * The booking's current boxes with no charge line yet. The grid lists charge
   * lines, so these would otherwise appear nowhere and look missing. Shown
   * under the grid, information only: counts, totals and exports stay
   * charge-line based.
   */
  const uncharged = useMemo(() => (s ? boxesWithoutCharges(s) : []), [s]);
  /** Collapsed while the grid has rows, open when it is empty — until the clerk toggles it. */
  const [unchargedOpen, setUnchargedOpen] = useState<boolean | null>(null);
  const showUncharged = unchargedOpen ?? all.length === 0;
  const cur = s?.receipts[0]?.currencyCode ?? all[0]?.charge.currencyCode ?? 'THB';

  /**
   * THE CREDIT SIDE OF THE SAME BOOKING.
   *
   * The statement carries the receipts — the cash side — but no invoices, so a
   * booking settled on credit showed "TOTAL CREDIT 200 · invoiced and settled"
   * above a card that said "No receipt has been issued". The money was
   * accounted for and the document was nowhere.
   *
   * A second call, because BookingStatementResponse has no `invoices`. Asked
   * for in docs/STATEMENT_INVOICES_FOR_API.md; when it arrives this collapses
   * back into the statement read.
   */
  const invoices = useApi<Paged<InvoiceSummary>>(
    s?.orderNo ? `${INVOICES_PATH}?orderNo=${encodeURIComponent(s.orderNo)}&PageSize=50` : null);
  const invoiceRows = invoices.data?.items ?? [];
  const m = (v: number) => amount(v, cur);
  const movements = useMemo(
    () => [...new Set(all.map(r => r.charge.movementCode).filter((v): v is string => Boolean(v)))].sort(),
    [all]);

  const fields: FilterField[] = useMemo(() => {
    const distinct = (pick: (r: StatementRow) => string | null) =>
      [...new Set(all.map(pick).filter((v): v is string => Boolean(v)))].sort();
    const any = (label: string) => ({ label, value: '' });
    return [
      { type: 'search', key: 'query', placeholder: 'Charge code or name…' },
      {
        type: 'select', key: 'container', label: 'Container',
        options: [any('All containers'), ...distinct(r => r.containerNo).map(v => ({ label: formatContainerNo(v), value: v }))],
      },
      {
        type: 'select', key: 'movement', label: 'Movement',
        options: [any('All movements'), ...movements.map(v => ({ label: v, value: v }))],
      },
      {
        type: 'select', key: 'settled', label: 'Paid',
        options: [any('Paid and unpaid'), ...(['UNPAID', 'PAID', 'WAIVED', 'CANCELLED'] as const)
          .filter(g => all.some(r => settledGroup(r.charge) === g))
          .map(g => ({ label: SETTLED_LABEL[g], value: g }))],
      },
      {
        type: 'select', key: 'term', label: 'Payment term',
        options: [any('All terms'), ...distinct(r => r.charge.paymentTermCode).map(v => ({ label: termLabel(v), value: v }))],
      },
      {
        type: 'select', key: 'chargeType', label: 'Charge type',
        options: [any('All types'), ...[...new Set(all.map(r => typeOf.get(r.charge.chargeCode)).filter((v): v is string => Boolean(v)))]
          .sort().map(v => ({ label: v, value: v }))],
      },
      {
        type: 'select', key: 'amount', label: 'Amount',
        options: [
          { label: 'More than zero', value: 'earning' },
          { label: 'Zero only', value: 'zero' },
          { label: 'Show everything', value: '' },
        ],
      },
    ];
  }, [all, typeOf, movements]);

  const rows = useMemo(() => {
    const q = (filters.query ?? '').trim().toLowerCase();
    const out = all.filter(r => {
      const c = r.charge;
      if (q && !(c.chargeCode.toLowerCase().includes(q) || (c.chargeName ?? '').toLowerCase().includes(q))) return false;
      if (filters.container && r.containerNo !== filters.container) return false;
      if (filters.movement && c.movementCode !== filters.movement) return false;
      if (filters.settled && settledGroup(c) !== filters.settled) return false;
      if (filters.term && c.paymentTermCode !== filters.term) return false;
      if (filters.chargeType && typeOf.get(c.chargeCode) !== filters.chargeType) return false;
      if (filters.amount === 'earning' && !(c.amount > 0)) return false;
      if (filters.amount === 'zero' && c.amount > 0) return false;
      return true;
    });
    return out.sort((a, b) => {
      const va = valueOf(a, sort.key);
      const vb = valueOf(b, sort.key);
      const n = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return sort.dir === 'asc' ? n : -n;
    });
  }, [all, filters, sort, typeOf]);

  // Ticking follows what is on screen: a hidden row that stayed ticked would be
  // waived or invoiced without the clerk ever having seen it.
  const selectable = rows.filter(r => isEditableCharge(r.charge));
  const selected = rows.filter(r => ticked.has(r.charge.chargeId));
  const allTicked = selectable.length > 0 && selectable.every(r => ticked.has(r.charge.chargeId));
  const toggle = (id: string) => setTicked(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const setSelection = (rs: StatementRow[]) => setTicked(new Set(rs.map(r => r.charge.chargeId)));

  const termCounts: Record<InvoiceTerm, number> = {
    CASH: selected.filter(r => r.charge.paymentTermCode === 'CASH').length,
    CREDIT: selected.filter(r => r.charge.paymentTermCode === 'CREDIT').length,
  };
  const selectedTotal = selected.reduce((n, r) => n + r.charge.total, 0);
  const shownTotal = rows.reduce((n, r) => n + r.charge.total, 0);
  const hidden = all.length - rows.length;

  const open = (no: string) => {
    setTicked(new Set());
    setTyped(no);
    router.replace(no ? `${pathname}?orderNo=${encodeURIComponent(no)}` : pathname);
  };
  const submit = (e: React.FormEvent) => { e.preventDefault(); open(typed.trim().toUpperCase()); };

  /**
   * Hand the ticked CASH lines to the Customer Cash Bill screen.
   *
   * That screen is keyed by CUSTOMER, not by booking — one bill can settle
   * charges across several bookings — so the payer of the ticked lines is what
   * goes in the URL, falling back to the booking's customer for lines the API
   * answers with no payer of their own. Lines belonging to a second payer
   * cannot go on the same receipt, so they are left behind and said so.
   */
  /**
   * The ticked lines are on their way to the cash invoice. The next page takes a
   * second or two to come up; this card fills that gap, and goes when this page
   * does.
   */
  const [leaving, setLeaving] = useState<string | null>(null);

  const toCashBill = () => {
    const cash = selected.filter(r => r.charge.paymentTermCode === 'CASH');
    const payerOf = (r: StatementRow) => r.charge.payerCode ?? s?.customerCode ?? '';
    const payers = [...new Set(cash.map(payerOf).filter(Boolean))];
    const payer = payers[0] ?? '';
    if (!payer) {
      toast({ variant: 'warning', title: 'No customer on these lines',
        message: 'A cash bill is made out to a customer; these charges name none.' });
      return;
    }
    const mine = cash.filter(r => payerOf(r) === payer);
    if (payers.length > 1) {
      toast({ variant: 'warning', title: 'One customer per cash bill',
        message: `Billing ${mine.length} of ${cash.length} ticked lines — the rest belong to another payer.` });
    }
    const p = new URLSearchParams({ customerCode: payer, orderNo, charges: mine.map(r => r.charge.chargeId).join(',') });
    setLeaving(`Taking ${mine.length} line${mine.length === 1 ? '' : 's'} to a new cash invoice. Please wait.`);
    router.push(`/billing/cash-bills?${p.toString()}`);
  };

  const click = (key: SortKey) =>
    setSort(prev => ({ key, dir: prev.key === key && prev.dir === 'asc' ? 'desc' : 'asc' }));

  /** Bumped after every write on the statement, so an open audit log re-reads. */
  const [auditKey, setAuditKey] = useState(0);

  /** The statement and its invoices are two reads: one raised or deleted moves both. */
  const reloadAll = () => { statement.reload(); invoices.reload(); vasMenu.reload(); };

  const done = (message: string) => {
    toast({ variant: 'success', title: 'Statement updated', message });
    setTicked(new Set());
    reloadAll();
    setAuditKey(k => k + 1);
  };

  const exportCsv = () => {
    if (!s) return;
    saveBlob(toCsv(
      ['Container', 'Equipment', 'Movement', 'Charge', 'Name', 'Type', 'Bill to', 'Term', 'Payer', 'Qty', 'Rate',
        'Amount', 'VAT', 'Total', 'Quotation', 'Status', 'Receipt', 'Reason', 'Created'],
      rows.map(r => {
        const c = r.charge;
        return [r.containerNo ?? '', r.equipmentTypeCode ?? '', c.movementCode ?? '', c.chargeCode, c.chargeName ?? '',
          typeOf.get(c.chargeCode) ?? '', c.billTo, c.paymentTermCode, payerLabel(c.payerCode, c.payerName),
          c.quantity, c.unitRate, c.amount, c.taxAmount, c.total, c.scheduleNo ?? '', c.status, r.receiptNo ?? '',
          c.waiveReason ?? c.cancelReason ?? '', c.createdAt];
      }),
    ), `statement-${s.orderNo}.csv`);
  };

  const columnCount = COLUMNS.length + 1 + (mayEdit ? 1 : 0);

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto', paddingBottom: 40 }}>
      {/* Closing it keeps the clerk here, ticks intact, to press Send to again. */}
      {leaving && <BusyOverlay title="Publishing to cash invoice…" message={leaving} onClose={() => setLeaving(null)} />}

      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          {orderNo && (
            <button className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-mb-1" onClick={() => open('')}>
              <Icon name="arrowLeft" size={13} /> All statements
            </button>
          )}
          <div className="gecko-row gecko-row-baseline gecko-stack-md">
            <h1 className="gecko-page-title">Booking Statement</h1>
            <span className="gecko-badge gecko-badge-success">LIVE</span>
          </div>
          <div className="gecko-page-subtitle gecko-mt-1">
            {orderNo
              ? 'Every charge on this booking in one table, and the receipts that paid them.'
              : 'The latest bookings and what they bill. Open one to price, waive, add or invoice its lines.'}
          </div>
        </div>
        <div className="gecko-toolbar">
          {orderNo && (
            <>
              {mayPrint && (
                <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={exportCsv} disabled={!s}>
                  <Icon name="download" size={14} /> Export
                </button>
              )}
              {/* `useApi` keeps the rows on screen while it re-reads, so a
                  refresh that changes nothing looked exactly like a refresh
                  that never fired. The button has to say it went. */}
              <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
                onClick={reloadAll} disabled={statement.loading}>
                {statement.loading
                  ? <span className="gecko-spinner gecko-spinner-sm" />
                  : <Icon name="refreshCcw" size={14} />}
                {statement.loading ? 'Refreshing…' : 'Refresh'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* -menus: the order-number box opens a type-ahead, and gecko-card sets
          overflow hidden for its corners — which would slice the list off. */}
      <form className="gecko-card gecko-card-menus" style={{ padding: 14 }} onSubmit={submit}>
        <div className="gecko-row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 320px' }}>
            <StatementSearchBox
              value={typed}
              onChange={setTyped}
              onOpen={open}
              branchId={branch?.branchId ?? ''}
            />
          </div>
          <button type="submit" className="gecko-btn gecko-btn-primary" disabled={!typed.trim()}>
            <Icon name="search" size={16} /> Open
          </button>
        </div>
      </form>

      {/* No revenue.charge.view: said only once the rights are known. */}
      {permissionsReady && !mayView && (
        <div role="status" className="gecko-alert gecko-alert-warning">
          <Icon name="lock" size={16} />
          <span>You do not have permission to view charges.</span>
        </div>
      )}

      {/* VIEW A — the register */}
      {!orderNo && (mayView ? <StatementRegister onOpen={open} /> : !permissionsReady && <AccessPending />)}

      {orderNo && <ErrorBanner error={statement.error} />}

      {/* VIEW B — one booking */}
      {s && (
        <>
          <div className="gecko-card" style={{ padding: 16 }}>
            {/* The booking or B/L number is what a customer rings up about;
                Gecko's order number is how it is filed, so it goes in brackets
                behind it. Until the API carries the first two the order number
                stands alone — the same fallback the registers use. */}
            <div className="gecko-statement-heading">
              <span className="gecko-mono-strong">{s.carrierRef || s.subBlNo || s.orderNo}</span>
              {(s.carrierRef || s.subBlNo) && (
                <span className="gecko-statement-heading-order gecko-mono">({s.orderNo})</span>
              )}
            </div>
            <div className="gecko-cell-meta gecko-mb-3">
              {s.orderTypeCode} · {s.bookingStatus.toLowerCase()} · {payerLabel(s.customerCode, s.customerName)}
              {s.customerName && s.customerCode ? <span className="gecko-mono"> ({s.customerCode})</span> : null}
            </div>
            <MoneyCards rows={all} currency={cur} />
          </div>

          {/* -menus: the card must not clip the toolbar's dropdowns. The
              table below does the corner-clipping instead. */}
          <section className="gecko-table-card gecko-table-card-menus">
            <div className="gecko-table-toolbar">
              <Icon name="filter" size={13} />
              <span>
                Showing <strong>{rows.length}</strong> of {all.length}
                {hidden > 0 && <> · {hidden} hidden{filters.amount === 'earning' ? ' (zero-value)' : ''}</>}
              </span>
              {selected.length > 0 && (
                <span className="gecko-badge gecko-badge-primary">{selected.length} ticked · {m(selectedTotal)}</span>
              )}
              <span className="gecko-table-toolbar-spacer" />
              <span>Shown total <strong className="gecko-mono">{m(shownTotal)}</strong></span>

              {/* Beside the Actions menu that holds "Add a charge". Shown when the
                  order type offers any VAS on the statement; greyed when this
                  user may look but not add. Hidden without revenue.charge.vas. */}
              {mayVas && vas && vas.options.length > 0 && (
                <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={!vas.canChange}
                  title={vas.canChange ? 'Add the order type\'s value-added services to boxes'
                    : 'Adding a VAS needs the statement\'s charge right or the cash counter\'s'}
                  onClick={() => setDialog({ kind: 'vas' })}>
                  <Icon name="plus" size={13} /> Add VAS
                </button>
              )}

              {mayActions && (
                <div className="gecko-sendto">
                  <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => setMenu(v => !v)}>
                    <Icon name="moreHorizontal" size={13} /> Actions <Icon name="chevronDown" size={11} />
                  </button>
                  {menu && (
                    <>
                      <div className="gecko-menu-scrim" onClick={() => setMenu(false)} />
                      <div className="gecko-sendto-menu" role="menu">
                        <MenuItem label="Select all shown" onClick={() => { setSelection(selectable); setMenu(false); }} />
                        <MenuItem label="Unselect all" disabled={selected.length === 0}
                          onClick={() => { setTicked(new Set()); setMenu(false); }} />
                        <MenuItem label="Select the unpriced" onClick={() => {
                          setSelection(selectable.filter(r => isUnpriced({ charge: r.charge, receiptNo: r.receiptNo })));
                          setMenu(false);
                        }} />
                        {mayManual && (
                          <>
                            <div className="gecko-filter-divider" />
                            <MenuItem label="Add a charge by hand" onClick={() => { setDialog({ kind: 'add', mode: 'manual' }); setMenu(false); }} />
                            <MenuItem label="Add a charge to every box" onClick={() => { setDialog({ kind: 'add', mode: 'ADD' }); setMenu(false); }} />
                            <MenuItem label="Update a charge on every box" onClick={() => { setDialog({ kind: 'add', mode: 'UPDATE' }); setMenu(false); }} />
                          </>
                        )}
                        {(mayWaive || mayRegenerate) && <div className="gecko-filter-divider" />}
                        {mayWaive && (
                          <MenuItem label={`Waive the ${selected.length} ticked`} disabled={selected.length === 0}
                            onClick={() => { setDialog({ kind: 'waive' }); setMenu(false); }} />
                        )}
                        {mayRegenerate && (
                          <MenuItem label="Regenerate the cost sheet"
                            onClick={() => { setDialog({ kind: 'regenerate' }); setMenu(false); }} />
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {(mayInvoice || mayCashBill) && (
                <SendToMenu counts={termCounts} disabled={selected.length === 0}
                  allowInvoice={mayInvoice} allowCashBill={mayCashBill}
                  onPick={action => {
                    if (action.kind === 'cash-bill') toCashBill();
                    else setDialog({ kind: 'send', action });
                  }} />
              )}
              <FilterPopover
                fields={fields} values={filters} defaultValues={DEFAULTS} tone="orange"
                onChange={setFilters} onApply={setFilters} onClear={() => setFilters(DEFAULTS)}
              />
            </div>

            <div className="gecko-table-clip">
            <table className="gecko-table gecko-table-compact gecko-table-fixed">
              <thead>
                <tr>
                  <th className="gecko-select-col">
                    <input type="checkbox" className="gecko-checkbox" aria-label="Tick every charge shown"
                      checked={allTicked} disabled={selectable.length === 0}
                      onChange={() => (allTicked ? setTicked(new Set()) : setSelection(selectable))} />
                  </th>
                  {COLUMNS.map(c => (
                    <th key={c.label} title={c.title}
                      className={`gecko-th-sortable${c.num ? ' gecko-num' : ''}`}
                      style={{ width: c.width }}
                      aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                      onClick={() => click(c.key)}>
                      {c.label}
                      <span className={`gecko-sort-icon${sort.key === c.key ? (sort.dir === 'asc' ? ' gecko-sort-asc' : ' gecko-sort-desc') : ''}`} />
                    </th>
                  ))}
                  {mayEdit && <th style={{ width: '5%' }} aria-label="Edit" />}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={columnCount} style={{ padding: 0 }}>
                      <EmptyState icon="search"
                        title={all.length === 0 ? 'Nothing charged on this booking yet' : 'No charge matches the filter'}
                        description={all.length === 0
                          ? (uncharged.length > 0
                            ? 'No charges on this booking yet. Its boxes are listed below.'
                            : 'Charges appear as the boxes are quoted and gated.')
                          : `All ${all.length} charges are filtered out. Clear the filter to see them.`} />
                    </td>
                  </tr>
                )}
                {rows.map(r => {
                  const c = r.charge;
                  const st = CHARGE_STATUS[c.status] ?? CHARGE_STATUS.QUOTED;
                  const unpriced = isUnpriced({ charge: c, receiptNo: r.receiptNo });
                  const reason = c.waiveReason ?? c.cancelReason;
                  const dim = c.status === 'CANCELLED' || c.status === 'WAIVED';
                  const editable = isEditableCharge(c);
                  const isTicked = ticked.has(c.chargeId);
                  return (
                    <tr key={c.chargeId}
                      className={`${dim ? 'gecko-statement-row-muted' : ''}${isTicked ? ' gecko-row-ticked' : ''}`.trim() || undefined}>
                      <td className="gecko-select-col">
                        <input type="checkbox" className="gecko-checkbox" disabled={!editable}
                          aria-label={`Tick ${c.chargeCode}`} title={editable ? undefined : whyNotEditable(c)}
                          checked={isTicked} onChange={() => toggle(c.chargeId)} />
                      </td>
                      <td>
                        {r.containerNo
                          ? <Link href={`/units/unit-inquiry?no=${encodeURIComponent(r.containerNo)}`} className="gecko-mono-strong gecko-link">{formatContainerNo(r.containerNo)}</Link>
                          : <span className="gecko-cell-meta">not yet named</span>}
                        {r.equipmentTypeCode && <div className="gecko-cell-meta gecko-mono">{r.equipmentTypeCode}</div>}
                      </td>
                      <td>
                        <span className="gecko-mono">{c.movementCode ?? '—'}</span>
                        {c.eirNo && <div className="gecko-cell-meta gecko-mono gecko-cell-tight">{c.eirNo}</div>}
                      </td>
                      <td>
                        <div className="gecko-row gecko-stack-xs">
                          <span className="gecko-mono-strong">{c.chargeCode}</span>
                          {c.isLocked && <Icon name="shieldCheck" size={11} aria-label="Rate locked" />}
                          {c.priceKeyed
                            ? <span className="gecko-badge gecko-badge-xs gecko-badge-warning" title={c.overrideReason ?? 'Price keyed on the booking statement'}>Ad-hoc VAS</span>
                            : c.source === 'MANUAL' && (isStatementVas(c)
                              ? <span className="gecko-badge gecko-badge-xs gecko-badge-info" title="Added from the order type's VAS on the booking statement">VAS</span>
                              : <span className="gecko-badge gecko-badge-xs gecko-badge-gray">by hand</span>)}
                        </div>
                        <div className="gecko-cell-meta">{c.chargeName ?? ''}</div>
                        {c.scheduleNo && (
                          <div className="gecko-cell-meta gecko-cell-tight" title="The tariff version that priced it">
                            {c.scheduleNo}{c.scheduleVersionNo ? ` v${c.scheduleVersionNo}` : ''}
                          </div>
                        )}
                      </td>
                      <td><span className="gecko-badge gecko-badge-xs gecko-badge-gray">{termLabel(c.paymentTermCode)}</span></td>
                      <td>
                        <span className="gecko-cell-tight">{payerLabel(c.payerCode, c.payerName)}</span>
                        <span className="gecko-cell-meta">{c.billTo.toLowerCase()}</span>
                      </td>
                      <td className="gecko-num gecko-mono">{c.quantity}</td>
                      <td className="gecko-num gecko-mono">
                        {c.isRateOverridden && !c.priceKeyed && !isStatementVas(c) && c.originalRate !== null && c.originalRate !== undefined && (
                          <div className="gecko-rate-original">{amount(c.originalRate, c.currencyCode)}</div>
                        )}
                        <span className={c.isRateOverridden && !c.priceKeyed ? 'gecko-rate-overridden' : undefined}>
                          {c.unitRate === null ? '—' : amount(c.unitRate, c.currencyCode)}
                        </span>
                      </td>
                      <td className="gecko-num gecko-mono" style={unpriced ? { color: 'var(--gecko-error-600)', fontWeight: 700 } : undefined}>
                        {unpriced ? 'no rate' : amount(c.amount, c.currencyCode)}
                      </td>
                      <td className="gecko-num gecko-mono">
                        <div style={{ fontWeight: 700 }}>{amount(c.total, c.currencyCode)}</div>
                        {c.taxAmount > 0 && <div className="gecko-cell-meta">inc. {amount(c.taxAmount, c.currencyCode)} VAT</div>}
                      </td>
                      <td>
                        <span className={`gecko-badge ${unpriced ? 'gecko-badge-error' : st.badge}`} title={st.hint}>
                          {unpriced ? 'No rate' : st.label}
                        </span>
                        {unpriced && <div className="gecko-cell-meta" style={{ color: 'var(--gecko-error-600)' }}>No tariff prices it</div>}
                        {r.receiptNo && <div className="gecko-cell-meta gecko-mono gecko-cell-tight">{r.receiptNo}</div>}
                        {reason && <div className="gecko-cell-meta gecko-cell-tight" title={reason}>{reason}</div>}
                      </td>
                      {mayEdit && (
                        <td>
                          {editable
                            ? (
                              <button className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon"
                                aria-label={`Edit ${c.chargeCode}`} title="Price it, waive it, or lock the rate"
                                onClick={() => setDialog({ kind: 'charge', row: r })}>
                                <Icon name="edit" size={14} />
                              </button>
                            )
                            : <span className="gecko-cell-meta" title={whyNotEditable(c)}>—</span>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>

            {/* BOXES WITH NO CHARGES YET — information only, under the grid. */}
            {uncharged.length > 0 && (
              <div className="gecko-stmt-uncharged">
                <button type="button" className="gecko-stmt-uncharged-head" aria-expanded={showUncharged}
                  onClick={() => setUnchargedOpen(!showUncharged)}>
                  <Icon name={showUncharged ? 'chevronDown' : 'chevronRight'} size={12} />
                  Boxes with no charges yet ({uncharged.length})
                </button>
                {showUncharged && (
                  <>
                    <div className="gecko-cell-meta gecko-stmt-uncharged-help">
                      Nothing is charged on these boxes yet. Drop-offs may be free. Use Add VAS to add a service.
                    </div>
                    <table className="gecko-table gecko-table-compact gecko-stmt-uncharged-table">
                      <tbody>
                        {uncharged.map(b => {
                          const move = vasMoveOf(vas, b.bookingContainerId!);
                          return (
                            <tr key={b.bookingContainerId}>
                              <td>
                                {b.containerNo
                                  ? <Link href={`/units/unit-inquiry?no=${encodeURIComponent(b.containerNo)}`}
                                      className="gecko-mono-strong gecko-link">{formatContainerNo(b.containerNo)}</Link>
                                  : <span className="gecko-cell-meta gecko-stmt-unnamed">not yet named</span>}
                              </td>
                              <td>
                                {b.equipmentTypeCode
                                  ? <span className="gecko-badge gecko-badge-xs gecko-badge-gray gecko-mono">{b.equipmentTypeCode}</span>
                                  : <span className="gecko-cell-meta">—</span>}
                              </td>
                              <td className="gecko-cell-meta gecko-mono">{move ?? '—'}</td>
                              <td className="gecko-num">
                                {mayVas && vas && vas.options.length > 0 && (
                                  <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={!vas.canChange}
                                    title={vas.canChange ? 'Add the order type\'s value-added services to this box'
                                      : 'Adding a VAS needs the statement\'s charge right or the cash counter\'s'}
                                    onClick={() => setDialog({ kind: 'vas', onlyBoxIds: [b.bookingContainerId!] })}>
                                    <Icon name="plus" size={12} /> Add VAS
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            )}
          </section>

          {/* ONE CARD FOR BOTH DOCUMENTS. Cash leaves a receipt, credit leaves
              an invoice, and a clerk asking "what paper exists for this
              booking?" does not care which kind it is — they are listed
              together, newest first, with the kind as a column. */}
          <section className="gecko-table-card">
            <div className="gecko-stmt-docs-head">
              Receipts &amp; invoices · {s.receipts.length + invoiceRows.length}
              {invoices.error && (
                <span className="gecko-cell-meta"> · invoices could not be read ({invoices.error.title})</span>
              )}
            </div>
            <table className="gecko-table gecko-table-compact gecko-table-fixed">
              <thead>
                <tr>
                  <th style={{ width: '17%' }}>Document</th>
                  <th style={{ width: '10%' }}>Kind</th>
                  <th style={{ width: '15%' }}>Time</th><th>Payer</th>
                  <th className="gecko-num" style={{ width: '12%' }}>Before VAT</th>
                  <th className="gecko-num" style={{ width: '10%' }}>VAT</th>
                  <th className="gecko-num" style={{ width: '12%' }}>Total</th>
                  <th style={{ width: '12%' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {s.receipts.length === 0 && invoiceRows.length === 0 && (
                  <tr><td colSpan={8} className="gecko-cell-meta gecko-stmt-docs-none">
                    No receipt or invoice has been issued on this booking.
                  </td></tr>
                )}

                {s.receipts.map(r => (
                  <tr key={r.receiptId} className={r.status === 'VOIDED' ? 'gecko-statement-row-muted' : undefined}>
                    <td className="gecko-cell-tight">
                      <Link href={`/billing/receipts/${encodeURIComponent(r.receiptId)}`} className="gecko-mono-strong gecko-link">
                        {r.receiptNo}
                      </Link>
                    </td>
                    <td><span className="gecko-badge gecko-badge-xs gecko-badge-success">Receipt</span></td>
                    <td className="gecko-cell-tight">{formatDateTime(r.receiptAt)}</td>
                    <td className="gecko-cell-tight">{r.payerName}</td>
                    <td className="gecko-num gecko-mono">{amount(r.subtotal, r.currencyCode)}</td>
                    <td className="gecko-num gecko-mono">{amount(r.tax, r.currencyCode)}</td>
                    <td className="gecko-num gecko-mono gecko-stmt-docs-total">{amount(r.total, r.currencyCode)}</td>
                    <td>
                      <span className={`gecko-badge ${r.status === 'VOIDED' ? 'gecko-badge-gray' : 'gecko-badge-success'}`}>{r.status === 'VOIDED' ? 'Deleted' : 'Issued'}</span>
                      {r.voidReason && <div className="gecko-cell-meta gecko-cell-tight">{r.voidReason}</div>}
                      {r.replacedByReceiptNo && <div className="gecko-cell-meta gecko-cell-tight">replaced by {r.replacedByReceiptNo}</div>}
                    </td>
                  </tr>
                ))}

                {invoiceRows.map(i => (
                  <tr key={i.invoiceId} className={isVoided(i) ? 'gecko-statement-row-muted' : undefined}>
                    <td className="gecko-cell-tight">
                      <Link href={`/billing/invoices/${encodeURIComponent(i.invoiceId)}`} className="gecko-mono-strong gecko-link">
                        {i.invoiceNo}
                      </Link>
                    </td>
                    <td>
                      {/* A credit note is the same document type refunding one,
                          so it says which it is rather than all reading "Invoice". */}
                      <span className={`gecko-badge gecko-badge-xs ${i.invoiceType === 'CREDIT_NOTE' ? 'gecko-badge-warning' : 'gecko-badge-info'}`}>
                        {i.invoiceType === 'CREDIT_NOTE' ? 'Credit note' : 'Invoice'}
                      </span>
                    </td>
                    <td className="gecko-cell-tight">{formatDateTime(i.issuedAt)}</td>
                    <td className="gecko-cell-tight">{i.payerName ?? i.payerCode ?? '—'}</td>
                    <td className="gecko-num gecko-mono">{amount(i.amount, i.currencyCode)}</td>
                    <td className="gecko-num gecko-mono">{amount(i.tax, i.currencyCode)}</td>
                    <td className="gecko-num gecko-mono gecko-stmt-docs-total">{amount(i.total, i.currencyCode)}</td>
                    <td>
                      <span className={`gecko-badge ${INVOICE_STATUS[i.status]?.badge ?? 'gecko-badge-gray'}`}>
                        {INVOICE_STATUS[i.status]?.label ?? i.status.replace(/_/g, ' ').toLowerCase()}
                      </span>
                      {i.voidReason && <div className="gecko-cell-meta gecko-cell-tight" title={i.voidReason}>{i.voidReason}</div>}
                      <div className="gecko-cell-meta gecko-cell-tight">{i.paymentTermCode.toLowerCase()}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* The booking's money trail: charge lines priced, locked, waived,
              invoiced, across every record on the statement — so with a Ref. */}
          <AuditLogSection path={`/api/revenue/charges/statement/audit?orderNo=${encodeURIComponent(orderNo)}`}
            refreshKey={auditKey} showRef />

          <div className="gecko-row gecko-row-wrap" style={{ gap: 8 }}>
            <Link href="/billing/cash-window" className="gecko-btn gecko-btn-ghost gecko-btn-sm"><Icon name="arrowRight" size={13} /> Cash window</Link>
            <Link href="/billing/unbilled" className="gecko-btn gecko-btn-ghost gecko-btn-sm"><Icon name="clipboardList" size={13} /> Unbilled orders</Link>
          </div>
        </>
      )}

      {/* Dialogs */}
      {dialog?.kind === 'charge' && (
        <ChargeDetailModal key={dialog.row.charge.chargeId} row={dialog.row}
          allow={{ price: mayPrice, waive: mayWaive, lock: mayLock }} onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog?.kind === 'add' && s && (
        <ChargeAddModal mode={dialog.mode} orderNo={s.orderNo} rows={all} chargeCodes={chargeCodes ?? []}
          commercial={commercial ?? null} movements={movements} onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog?.kind === 'vas' && vas && (
        <StatementVasModal menu={vas} onlyBoxIds={dialog.onlyBoxIds} onClose={() => setDialog(null)}
          onChanged={(message, close) => {
            toast({ variant: 'success', title: 'Statement updated', message });
            reloadAll();
            setAuditKey(k => k + 1);
            if (close) setDialog(null);
          }} />
      )}
      {dialog?.kind === 'waive' && (
        <WaiveSelectedModal selected={selected} currency={cur} onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog?.kind === 'regenerate' && s && (
        <RegenerateModal orderNo={s.orderNo} rows={all} onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog?.kind === 'send' && (
        <SendToInvoiceModal kind={dialog.action.kind} term={dialog.action.term}
          selected={selected.map(candidateOf)} currency={cur} onClose={() => setDialog(null)} onDone={done}
          // A 409 means someone else invoiced these lines while the statement
          // sat open: re-read it, keeping the ticks, so the modal narrows to
          // what is genuinely left rather than arguing with a stale list.
          onStale={() => statement.reload()} />
      )}
    </div>
  );
}

function MenuItem({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button className="gecko-sendto-item" role="menuitem" disabled={disabled} onClick={onClick}>
      <span className="gecko-sendto-item-label">{label}</span>
    </button>
  );
}

/** CASH / CREDIT / FREE read better as words than as codes in a narrow column. */
const TERM_WORDS: Record<string, string> = { CASH: 'Cash', CREDIT: 'Credit', FREE: 'Free' };
const termLabel = (code: string) => TERM_WORDS[code] ?? code;
