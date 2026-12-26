"use client";

/**
 * CUSTOMER CASH BILL — one receipt, laid out as Vector lays it out.
 *
 * In Thailand the receipt IS the tax invoice, so this is the document a cash
 * customer is handed and the one they query weeks later. The desktop reads in
 * three blocks and so does this: who it is made out to, what was charged, and
 * how it was paid.
 *
 * It is NOT the cash window. The window is where money is taken; this is the
 * record of a receipt already issued — reachable from the Booking Statement's
 * receipts list, from a charge line, and by its own URL.
 *
 * Bound to GET /api/revenue/window/receipts/{id}. Print hands over the API's
 * own PDF rather than printing the screen: that PDF is the legal document.
 */

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';
import { useApi } from '@/lib/api/use-api';
import { useSession } from '@/lib/auth/session';
import { RIGHTS } from '@/lib/auth/rights';
import { ApiError, problemOf } from '@/lib/api/problem';
import { amount } from '@/lib/api/charges';
import { formatContainerNo } from '@/lib/api/tos';
import {
  canChangePayer, canDivide, cashInvoicePdfPath, channelLabel, downloadReceiptPdf,
  partsBy, printReceiptsTogether, receiptPath, voidReceipt, type Receipt,
} from '@/lib/api/receipts';
import { SplitReceiptModal, type SplitMode } from '../../_components/SplitReceiptModal';
import { AuditLogSection } from '@/components/audit/AuditLogSection';
import { openPdf } from '@/lib/api/open-pdf';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { RECEIPT_DELETED_REMINDER } from '@/app/billing/_components/VoidReceiptModal';

export default function CashBillPage() {
  const params = useParams<{ id: string }>();
  const id = (() => { try { return decodeURIComponent(params.id); } catch { return params.id; } })();

  const { data, error, loading, reload } = useApi<Receipt>(id ? receiptPath(id) : null);
  const { canAt } = useSession();
  const { toast } = useToast();
  const [voiding, setVoiding] = useState(false);
  /** The split dialog, and the mode it opens on: the Split buttons each open their own. */
  const [splitting, setSplitting] = useState<SplitMode | null>(null);
  const [cashInvoice, setCashInvoice] = useState(false);
  /**
   * Bumped after anything on this page that writes an audit line — a void, a
   * payer change or split, and a print (each PDF records a "printed" line) —
   * so an open audit log reads itself again.
   */
  const [auditKey, setAuditKey] = useState(0);
  const touchedAudit = () => setAuditKey(k => k + 1);

  // One right per button (src/lib/auth/rights.ts), asked at the receipt's own depot.
  const at = data?.branchId ?? null;
  const mayVoid = canAt(RIGHTS.receipt.void, at);
  /** Receipt, coupon and cash-invoice print. */
  const mayPrint = canAt(RIGHTS.receipt.print, at);

  const printCashInvoice = async () => {
    if (!r) return;
    setCashInvoice(true);
    try {
      await openPdf(cashInvoicePdfPath(r.receiptId), `${r.receiptNo}-cash-invoice.pdf`);
      touchedAudit();
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      toast({ variant: 'danger', title: 'Cash invoice not printed',
        message: err?.explanation ?? err?.title ?? 'Could not reach the Gecko API.' });
    } finally {
      setCashInvoice(false);
    }
  };
  /** Split / change payer: its own right since 2026-12-26 (was the void right). */
  const maySplit = canAt(RIGHTS.receipt.split, at);
  const r = data;
  const voided = r?.status === 'VOIDED';
  const m = (v: number) => amount(v, r?.currencyCode ?? 'THB');

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 1100, margin: '0 auto', paddingBottom: 48 }}>

      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <nav className="gecko-breadcrumb" aria-label="Breadcrumb">
            {r?.orderNo
              ? <Link href={`/billing/statement?orderNo=${encodeURIComponent(r.orderNo)}`} className="gecko-breadcrumb-item">{r.orderNo}</Link>
              : <Link href="/billing/statement" className="gecko-breadcrumb-item">Booking Statement</Link>}
            <span className="gecko-breadcrumb-sep" />
            <span className="gecko-breadcrumb-current gecko-mono">{r?.receiptNo ?? id}</span>
          </nav>
          <div className="gecko-row gecko-row-baseline gecko-stack-md gecko-mt-1">
            <h1 className="gecko-page-title">Customer Cash Bill</h1>
            {r && (
              <span className={`gecko-badge ${voided ? 'gecko-badge-gray' : 'gecko-badge-success'}`}>
                {voided ? 'Deleted' : 'Issued'}
              </span>
            )}
          </div>
          <div className="gecko-page-subtitle gecko-mt-1">
            The receipt is the tax invoice. This is the record of one already issued.
          </div>
        </div>
        <div className="gecko-toolbar gecko-no-print">
          {r && mayPrint && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
              onClick={() => void downloadReceiptPdf(r.receiptId, r.receiptNo).then(touchedAudit, () => undefined)}>
              <Icon name="print" size={14} /> Receipt PDF
            </button>
          )}
          {/* The cash-invoice overlay for the depot's pre-printed stationery.
              Needs revenue.cash.collect, so it is not offered without it. */}
          {r && mayPrint && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={cashInvoice}
              onClick={() => void printCashInvoice()}>
              {cashInvoice
                ? <span className="gecko-spinner gecko-spinner-sm" />
                : <Icon name="print" size={14} />}
              {cashInvoice ? 'Preparing…' : 'Cash invoice'}
            </button>
          )}
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={reload} disabled={!r}>
            <Icon name="refreshCcw" size={14} /> Refresh
          </button>
          {/* Any issued receipt can be made out to somebody else; only a
              receipt of today can have its lines shared out, so the label says
              which of the two is on offer. */}
          {/* A cash invoice of several boxes is often wanted one receipt per box
              (owner 2026-12-23): offered straight on the receipt, today only. */}
          {r && maySplit && canDivide(r) && partsBy(r.lines, 'CONTAINER') > 1 && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => setSplitting('CONTAINER')}
              title="One receipt per container, same payer; this number stays on the first">
              <Icon name="transferH" size={14} /> Split by container
            </button>
          )}
          {r && maySplit && canDivide(r) && partsBy(r.lines, 'CHARGE_CODE') > 1 && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => setSplitting('CHARGE_CODE')}
              title="One receipt per charge code, same payer; this number stays on the first">
              <Icon name="transferH" size={14} /> Split by charge code
            </button>
          )}
          {r && maySplit && canChangePayer(r) && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => setSplitting('reissue')}
              title={canDivide(r)
                ? 'Share the charges between payers, or change who the whole receipt is made out to'
                : 'Change who this receipt is made out to — it keeps its number'}>
              <Icon name="transferH" size={14} />
              {canDivide(r) ? 'Split / change payer' : 'Change payer'}
            </button>
          )}
          {r && mayVoid && !voided && (
            <button className="gecko-btn gecko-btn-danger gecko-btn-sm" onClick={() => setVoiding(true)}>
              <Icon name="trash" size={14} /> Delete
            </button>
          )}
        </div>
      </div>

      <ErrorBanner
        error={error}
        heading={error?.status === 404 ? 'No such receipt' : undefined}
        detail={error?.status === 404 ? 'It may belong to another branch, or the link is stale.' : undefined}
      />

      {loading && !r && <div className="gecko-card gecko-card-padded gecko-cell-meta">Loading the receipt…</div>}
      {!loading && !r && !error && (
        <div className="gecko-card"><EmptyState icon="invoice" title="Nothing to show" description="This receipt could not be read." /></div>
      )}

      {r && (
        <>
          {voided && (
            <div role="status" className="gecko-alert gecko-alert-warning">
              <Icon name="alertCircle" size={16} />
              <span>
                This receipt was deleted{r.voidedAt ? ` on ${r.voidedAt.slice(0, 10)}` : ''}
                {r.voidReason ? ` — ${r.voidReason}` : ''}.
                {r.replacedByReceiptNo && <> It was replaced by <strong>{r.replacedByReceiptNo}</strong>.</>}
                {!r.replacedByReceiptNo && !(r.splitIntoReceiptNos?.length) && <> {RECEIPT_DELETED_REMINDER}</>}
                {/* A split names several replacements, each its own document. */}
                {(r.splitIntoReceiptNos?.length ?? 0) > 0 && (
                  <span className="gecko-split-trail">
                    It was split into
                    {r.splitIntoReceiptNos!.map(no => (
                      <Link key={no} className="gecko-link gecko-mono" href={`/billing/receipts/by-no/${encodeURIComponent(no)}`}>{no}</Link>
                    ))}
                  </span>
                )}
              </span>
            </div>
          )}

          {r.splitFromReceiptNo && (
            <div role="status" className="gecko-alert gecko-alert-info">
              <Icon name="transferH" size={16} />
              <span>
                This is one part of <strong className="gecko-mono">{r.splitFromReceiptNo}</strong>, a gate
                receipt that was split between its payers. No money moved — only who it is made out to.
              </span>
            </div>
          )}

          {/* ── General information ─────────────────────────────────────── */}
          <section className="gecko-card gecko-card-padded gecko-stack-sm">
            <div className="gecko-stat-label">General information</div>
            <div className="gecko-bill-head">
              <div className="gecko-bill-party">
                <div className="gecko-kv-label">Customer</div>
                <div className="gecko-bill-party-name">{r.payerName ?? 'Walk-in (cash)'}</div>
                {r.payerAddress && <div className="gecko-cell-meta gecko-bill-address">{r.payerAddress}</div>}
                <div className="gecko-cell-meta">
                  {r.payerTaxId && <>Tax ID <span className="gecko-mono">{r.payerTaxId}</span></>}
                  {r.payerBranchNo && <> · Branch <span className="gecko-mono">{r.payerBranchNo}</span></>}
                </div>
              </div>
              <div className="gecko-kv-grid gecko-bill-meta">
                <Kv label="Cash receipt no" value={r.receiptNo} mono />
                <Kv label="Receipt date" value={r.receiptAt.slice(0, 10)} />
                <Kv label="Booking / order" value={r.orderNo ?? '—'} mono
                  href={r.orderNo ? `/billing/statement?orderNo=${encodeURIComponent(r.orderNo)}` : undefined} />
                <Kv label="Depot" value={r.branchCode ?? '—'} />
              </div>
            </div>
          </section>

          {/* ── Charges ─────────────────────────────────────────────────── */}
          <section className="gecko-table-card">
            <div className="gecko-table-toolbar">
              <Icon name="invoice" size={13} />
              <span>Charge details · <strong>{r.lines.length}</strong></span>
              <span className="gecko-table-toolbar-spacer" />
              <span>Total <strong className="gecko-mono">{m(r.total)}</strong></span>
            </div>
            <table className="gecko-table gecko-table-compact gecko-table-fixed">
              <thead>
                <tr>
                  <th style={{ width: '5%' }}>#</th>
                  <th style={{ width: '13%' }}>Charge</th>
                  <th>Description</th>
                  <th style={{ width: '14%' }}>Container</th>
                  <th style={{ width: '10%' }}>Movement</th>
                  <th className="gecko-num" style={{ width: '7%' }}>Qty</th>
                  <th className="gecko-num" style={{ width: '11%' }}>Sell rate</th>
                  <th className="gecko-num" style={{ width: '10%' }}>Tax</th>
                  <th className="gecko-num" style={{ width: '12%' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {r.lines.length === 0 && (
                  <tr><td colSpan={9} className="gecko-cell-meta" style={{ textAlign: 'center', padding: 16 }}>
                    This receipt carries no charge lines.
                  </td></tr>
                )}
                {r.lines.map(l => (
                  <React.Fragment key={l.lineNo}>
                  <tr>
                    <td className="gecko-cell-meta">{l.lineNo}</td>
                    <td className="gecko-mono-strong">{l.chargeCode}</td>
                    <td>
                      <span className="gecko-cell-tight">{l.description ?? '—'}</span>
                      {l.serviceFrom && (
                        <span className="gecko-cell-meta">{l.serviceFrom} → {l.serviceTo ?? '…'}</span>
                      )}
                    </td>
                    <td className="gecko-mono">{l.containerNo ? formatContainerNo(l.containerNo) : '—'}</td>
                    <td className="gecko-mono gecko-cell-meta">{l.movementCode ?? '—'}</td>
                    <td className="gecko-num gecko-mono">
                      {l.quantity}
                      {l.billingUnitCode && <span className="gecko-cell-meta"> {l.billingUnitCode.toLowerCase()}</span>}
                    </td>
                    <td className="gecko-num gecko-mono">{m(l.unitRate)}</td>
                    <td className="gecko-num gecko-mono">{m(l.taxAmount)}</td>
                    <td className="gecko-num gecko-mono" style={{ fontWeight: 700 }}>{m(l.amount + l.taxAmount)}</td>
                  </tr>
                  {/* THE BANDS BEHIND THE LINE, as the printed bill shows them.
                      Reefer power at 10 hours then 471 hours is two prices, and
                      the line above averages them into one rate that matches no
                      row of the tariff. These rows are what the customer checks.
                      Absent on a flat price, and on every line until the API
                      that fills `slabs` reaches Azure — so this renders nothing
                      rather than an empty frame. Tax stays on the line: it is
                      charged on the whole, not per band. */}
                  {/* As returned, one row per tariff range; a ฿0 range is skipped as a safety net. */}
                  {(l.slabs ?? []).filter(s => s.amount !== 0).map((s, i) => (
                    <tr key={`${l.lineNo}-slab-${i}`} className="gecko-slab-row">
                      <td />
                      <td />
                      <td className="gecko-slab-band">
                        <Icon name="chevronRight" size={12} />
                        <span>{s.label
                          ? s.label
                          : <>{s.fromQty}–{s.toQty}{l.billingUnitCode ? ` ${l.billingUnitCode.toLowerCase()}` : ''}</>}</span>
                      </td>
                      <td />
                      <td />
                      <td className="gecko-num gecko-mono gecko-slab-cell">{s.quantity}</td>
                      <td className="gecko-num gecko-mono gecko-slab-cell">{m(s.rate)}</td>
                      <td />
                      <td className="gecko-num gecko-mono gecko-slab-cell">{m(s.amount)}</td>
                    </tr>
                  ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </section>

          <div className="gecko-bill-foot">
            {/* ── How it was paid ───────────────────────────────────────── */}
            <section className="gecko-card gecko-card-padded gecko-stack-sm">
              <div className="gecko-stat-label">Payment</div>
              {r.payments.length === 0 && <div className="gecko-cell-meta">No payment recorded.</div>}
              {r.payments.map((p, i) => (
                <div key={`${p.channel}-${i}`} className="gecko-bill-payment">
                  <div className="gecko-row gecko-row-between">
                    <span><strong>{channelLabel(p.channel)}</strong></span>
                    <span className="gecko-mono">{m(p.amount)}</span>
                  </div>
                  {(p.bankName || p.referenceNo) && (
                    <div className="gecko-cell-meta">
                      {p.bankName}{p.bankName && p.referenceNo ? ' · ' : ''}
                      {p.referenceNo && <span className="gecko-mono">{p.referenceNo}</span>}
                    </div>
                  )}
                  {p.tendered !== null && p.tendered > p.amount && (
                    <div className="gecko-cell-meta">
                      tendered {m(p.tendered)} · change {m(p.change ?? p.tendered - p.amount)}
                    </div>
                  )}
                </div>
              ))}

              {r.coupons.length > 0 && (
                <>
                  <div className="gecko-stat-label gecko-mt-3">Coupons</div>
                  {r.coupons.map(c => (
                    <div key={c.couponRef} className="gecko-row gecko-row-between gecko-cell-meta">
                      <span className="gecko-mono">{c.couponRef}</span>
                      <span>
                        {c.containerNo ? formatContainerNo(c.containerNo) : '—'}
                        {c.movementCode ? ` · ${c.movementCode}` : ''}
                      </span>
                    </div>
                  ))}
                </>
              )}
            </section>

            {/* ── What it comes to ──────────────────────────────────────── */}
            <section className="gecko-card gecko-card-padded">
              <div className="gecko-stat-label gecko-mb-2">Payment details</div>
              <Total label="Selling amount" value={m(r.subtotal)} />
              <Total label="Tax amount" value={m(r.tax)} />
              <Total label="Total amount" value={m(r.total)} rule strong />
              {r.withholdingTaxAmount > 0 && (
                <Total
                  label={`W/H tax${r.withholdingTaxRate ? ` (${r.withholdingTaxRate}%)` : ''}`}
                  value={`− ${m(r.withholdingTaxAmount)}`} />
              )}
              <Total label="Nett amount" value={m(r.nettAmount)} big />
              {r.change > 0 && <Total label="Change given" value={m(r.change)} />}
            </section>
          </div>
        </>
      )}

      {r && <AuditLogSection path={`${receiptPath(r.receiptId)}/audit`} refreshKey={auditKey} />}

      {r && splitting && (
        <SplitReceiptModal receiptId={r.receiptId} initialMode={splitting}
          onClose={() => setSplitting(null)}
          onSplitBy={() => { setSplitting(null); reload(); touchedAudit(); }}
          onDone={made => {
            setSplitting(null);
            // One part is a change of payer IN PLACE — same id, same number —
            // so this page is simply re-read. Several parts keep the original
            // as the first and add new numbers; nothing is voided either way.
            if (made.length === 1) {
              toast({
                variant: 'success',
                title: 'Payer changed',
                message: `${made[0].receiptNo} is now made out to ${made[0].payerName ?? 'the new payer'}.`,
              });
            } else {
              const [first, ...rest] = made;
              toast({
                variant: 'success',
                title: `Split into ${made.length} receipts`,
                message: `${first.receiptNo} kept the first part; new: ${rest.map(x => x.receiptNo).join(' · ')}.`,
              // EACH PART IS ITS OWN TAX INVOICE and the driver leaves with
              // all of them. OFFERED, not fired off: the receipt may have been
              // split to send one part by e-mail, and three tabs nobody asked
              // for is its own kind of wrong. A toast carrying an action lives
              // four times as long, so there is time to take it.
                action: !mayPrint ? undefined : {
                  label: `Print all ${made.length}`,
                  onClick: () => {
                    void (async () => {
                      try {
                        await printReceiptsTogether(made);
                      } catch (e) {
                        toast({ variant: 'danger', title: 'Receipts not printed', message: e instanceof ApiError ? e.explanation ?? e.title : 'Could not reach the Gecko API.' });
                      }
                      touchedAudit();
                    })();
                  },
                },
              });
            }
            reload();
            touchedAudit();
          }} />
      )}

      {r && voiding && (
        <VoidDialog
          receiptNo={r.receiptNo}
          total={m(r.total)}
          onClose={() => setVoiding(false)}
          onDone={() => {
            setVoiding(false);
            toast({ variant: 'success', title: 'Receipt deleted', message: RECEIPT_DELETED_REMINDER });
            reload();
            touchedAudit();
          }}
          receiptId={r.receiptId}
        />
      )}
    </div>
  );
}

function Kv({ label, value, mono, href }: { label: string; value: string; mono?: boolean; href?: string }) {
  return (
    <div className="gecko-kv-row">
      <div className="gecko-kv-label">{label}</div>
      <div className={`gecko-kv-value${mono ? ' gecko-mono' : ''}`}>
        {href ? <Link href={href} className="gecko-link">{value}</Link> : value}
      </div>
    </div>
  );
}

function Total({ label, value, rule, strong, big }: {
  label: string; value: string; rule?: boolean; strong?: boolean; big?: boolean;
}) {
  return (
    <div className={`gecko-invoice-total-row${rule ? ' gecko-invoice-total-rule' : ''}${big ? ' gecko-invoice-total-big' : ''}`}>
      <span>{label}</span>
      <span className={`gecko-mono${strong ? ' gecko-mono-strong' : ''}`}>{value}</span>
    </div>
  );
}

/**
 * Voiding a receipt is not undoing a mistake quietly: the number stays, the
 * reason stays, and the replacement points back at it. So the reason is
 * required and the dialog says what survives.
 */
function VoidDialog({ receiptId, receiptNo, total, onClose, onDone }: {
  receiptId: string; receiptNo: string; total: string; onClose: () => void; onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const ready = reason.trim().length >= 3 && !busy;

  async function go() {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    try {
      await voidReceipt(receiptId, reason.trim());
      onDone();
    } catch (e) {
      setProblem(problemOf(e, 'The receipt could not be deleted.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal isOpen onClose={onClose} size="sm" closeOnBackdrop={false}
      title={`Delete ${receiptNo}?`}
      subtitle={`${total} was taken on it.`}
      footer={
        <>
          <span className="gecko-modal-footer-note gecko-flex-1">{ready ? '' : 'Say why it is being deleted.'}</span>
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="gecko-btn gecko-btn-danger gecko-btn-sm" disabled={!ready} onClick={go}>
            <Icon name="trash" size={13} /> {busy ? 'Deleting…' : 'Delete it'}
          </button>
        </>
      }>
      <div className="gecko-stack">
        <ErrorBanner error={problem} />
        <div className="gecko-alert gecko-alert-warning">
          <Icon name="alertCircle" size={16} />
          <span>
            The receipt stays on record as voided, with this reason and your name. Its charges go
            back to unpaid; take the money again at the cash window to issue a replacement.
          </span>
        </div>
        <div className="gecko-form-group">
          <label className="gecko-form-label gecko-form-label-required" htmlFor="voidReason">Reason</label>
          <textarea id="voidReason" className="gecko-input gecko-textarea" rows={3} maxLength={300} autoFocus
            value={reason} onChange={e => setReason(e.target.value)}
            placeholder="Wrong customer — reissued on the correct one" />
        </div>
      </div>
    </Modal>
  );
}
