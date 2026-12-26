"use client";
import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/EmptyState';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useToast } from '@/components/ui/Toast';
import { useApi, useApiList } from '@/lib/api/use-api';
import { useSession } from '@/lib/auth/session';
import { READ_ONLY_NOTE, RIGHTS } from '@/lib/auth/rights';
import { ApiError } from '@/lib/api/problem';
import { useCommercialVocabulary } from '@/lib/api/charge-codes';
import {
  deleteOrderType, replaceCharges, replaceSteps, ruleErrors, saveRules, updateOrderType, useOrderTypeVocabulary,
  type OrderType, type OrderTypeDetail, type OrderTypeRules, type OrderTypeStep,
} from '@/lib/api/order-types';
import { isPathAvailable } from '@/lib/edition';
import { formatDate, formatDateTime } from '@/lib/format';
import { OrderTypeForm, formFromOrderType, orderTypeErrors, requestFromOrderType, type OrderTypeFormValue } from './_components/OrderTypeForm';
import { StepsEditor, requestFromSteps, rowsFromSteps, stepErrors, type StepRow } from './_components/StepsEditor';
import { ChargesTables } from './_components/ChargesTables';
import { AuditLogSection } from '@/components/audit/AuditLogSection';
import { RulesEditor, RulesSummary, activeRuleCount, rulesDiffer, rulesFrom, walkInShape } from './_components/RulesPanel';
import { chargeRowErrors, requestFromCharges, rowsFromCharges, type ChargeRow } from './_components/charge-rows';
import { ErrorBanner } from '@/components/ui/ErrorBanner';

/**
 * LIVE against gecko_master (commercial.order_type + order_type_movement +
 * order_type_charge). The seed carries SCT's REAL Vector order types
 * ('EXP CY/CY', 'IMP LOLO CR', 'EXP CY-IN (NON-NOMINATING)'…) next to a few
 * invented fixtures — codes are human phrases, so they are URL-encoded and the
 * API turns %2F back into '/'.
 *
 * What the API has and the mock did not:
 *  - THE FIVE GATE RULES ARE PER STEP. The mock carried one `rules` block per
 *    order type; Vector's data proves that wrong — 'EXP CY/CY' checks gross
 *    weight on the empty-out and the laden-in but not on the laden-out, and
 *    'IMP CY/CY' allows a damaged release on every step. Hence the matrix.
 *  - pick-up / drop-off mode and billable / required per step.
 *  - charges belong to the ORDER TYPE, optionally pinned to one step, with a
 *    payer (bill-to role), default-vs-optional, cargo / VAS / raise-at-gate-in.
 *
 * What the mock had and the API does not, so it is gone rather than faked:
 * per-step EDI message lists (COPARN/CODECO…) — EDI is one flag, `skipEdi`;
 * which messages go out is the EDI profile's business, not the order type's —
 * and the click-to-toggle charge checkboxes, which changed nothing anywhere.
 *
 * Editing (one right per button — header mdm.order_type.edit, steps and rules
 * .rules, charges .charges, every store also .save): the header, the steps and the
 * charges are edited one section at a time, each sent with the order type's
 * rowVersion (steps and charges are whole-set replaces). A 409 means someone
 * else saved first — reload, never overwrite. Deactivate is the normal way out;
 * Delete is confirmed. Export is gone: it was a toast, not a file.
 */

/** The API's page-size ceiling (Gecko.Data PagingExtensions.MaxPageSize). */
const MAX_PAGE = 200;

/** The API's words for a lost race — distinct from other 409s. */
const isStale = (e: ApiError | null) => e?.status === 409 && /changed since you loaded/i.test(e.title);

type Step = OrderTypeStep;

// ── Design tokens ─────────────────────────────────────────────────────────────
const SEQ_COLORS = [
  { bg: '#2563EB', light: '#EFF6FF', border: '#BFDBFE' },
  { bg: '#16A34A', light: '#F0FDF4', border: '#BBF7D0' },
  { bg: '#D97706', light: '#FFFBEB', border: '#FDE68A' },
  { bg: '#7C3AED', light: '#F5F3FF', border: '#DDD6FE' },
  { bg: '#DC2626', light: '#FEF2F2', border: '#FECACA' },
];

const DIRECTION: Record<string, { bg: string; text: string; label: string }> = {
  EXPORT:         { bg: '#D1FAE5', text: '#065F46', label: 'EXP' },
  IMPORT:         { bg: '#DBEAFE', text: '#1D4ED8', label: 'IMP' },
  INTRA_TERMINAL: { bg: '#F3F4F6', text: '#374151', label: 'INT' },
  DOMESTIC:       { bg: '#FEF3C7', text: '#92400E', label: 'DOM' },
  TRANSSHIPMENT:  { bg: '#EDE9FE', text: '#6D28D9', label: 'T/S' },
};
const directionOf = (code: string) =>
  DIRECTION[code] ?? { bg: 'var(--gecko-bg-subtle)', text: 'var(--gecko-text-secondary)', label: code.slice(0, 3) };

// Movement codes as seeded in master.movement (Vector's plus the generic set).
const MOVE_ICON: Record<string, string> = {
  MTY_OUT: 'upload', MTY_IN: 'download', FULL_IN: 'download', FULL_OUT: 'upload',
  GIE: 'arrowDown', GIF: 'download', GOE: 'truck', GOF: 'upload',
  STF: 'layers', SURV: 'search', MNRI: 'edit', TRO: 'transferH',
};

/** The five gate rules, in Vector's column order. */
const RULES: { key: keyof Step; label: string; short: string; hint: string }[] = [
  { key: 'checkSealNo',         label: 'Seal no.',        short: 'Seal',  hint: 'Gate clerk must capture / match the seal number' },
  { key: 'checkGrossWeight',    label: 'Gross weight',    short: 'Wgt',   hint: 'Gross weight required and checked against max gross' },
  { key: 'requireVesselVoyage', label: 'Vessel / voyage', short: 'V/V',   hint: 'The move must name a vessel call' },
  { key: 'allowDamagedRelease', label: 'Damaged release', short: 'DM ok', hint: 'A box flagged damaged may still pass this step' },
  { key: 'skipEdi',             label: 'Skip EDI',        short: 'No EDI', hint: 'No gate message is sent to the line for this step' },
];

const humanize = (code: string | null) => code ? code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase()) : '—';

// ── Flow Connector ────────────────────────────────────────────────────────────
function FlowConnector() {
  return (
    <div style={{ flex: '0 0 48px', position: 'relative', display: 'flex', alignItems: 'center', alignSelf: 'center', height: 40 }}>
      <div style={{ position: 'absolute', left: 0, right: 0, height: 2, background: 'var(--gecko-border)', borderRadius: 1 }} />
      <div style={{
        position: 'absolute', right: -1, width: 0, height: 0,
        borderTop: '5px solid transparent', borderBottom: '5px solid transparent',
        borderLeft: '8px solid var(--gecko-border)',
      }} />
    </div>
  );
}

// ── Movement Node ─────────────────────────────────────────────────────────────
function MovementNode({ step, chargeCount, isSelected, onClick }: {
  step: Step; chargeCount: number; isSelected: boolean; onClick: () => void;
}) {
  const col = SEQ_COLORS[(step.sequenceNo - 1) % SEQ_COLORS.length];
  const on = RULES.filter(r => step[r.key]);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={isSelected}
      style={{
        width: 196, flexShrink: 0, cursor: 'pointer', overflow: 'hidden', textAlign: 'left', padding: 0,
        fontFamily: 'inherit', borderRadius: 14, border: `2px solid ${isSelected ? col.bg : 'var(--gecko-border)'}`,
        background: isSelected ? col.light : 'var(--gecko-bg-surface)',
        boxShadow: isSelected ? `0 0 0 4px ${col.bg}1A, 0 8px 24px ${col.bg}18` : '0 1px 3px rgba(0,0,0,0.07)',
        transition: 'all 160ms ease',
      }}
    >
      <div style={{ height: 4, background: col.bg }} />

      <div className="gecko-row gecko-row-between" style={{ padding: '12px 14px 0' }}>
        <div style={{
          width: 28, height: 28, borderRadius: 8, fontSize: 14, fontWeight: 800, background: col.bg, color: '#fff',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>{step.sequenceNo}</div>
        <div className="gecko-row" style={{ gap: 4 }}>
          {step.pudoMode && <span className="gecko-badge gecko-badge-xs gecko-badge-gray">{step.pudoMode}</span>}
          {!step.isBillable && <span className="gecko-badge gecko-badge-xs gecko-badge-warning" title="This step raises no charge">no bill</span>}
          {!step.isRequired && <span className="gecko-badge gecko-badge-xs gecko-badge-gray">optional</span>}
        </div>
      </div>

      <div className="gecko-row" style={{ padding: '10px 14px', gap: 10 }}>
        <div style={{ width: 34, height: 34, borderRadius: 9, flexShrink: 0, border: `1.5px solid ${col.border}`, background: col.light, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={MOVE_ICON[step.movementCode] ?? 'activity'} size={15} style={{ color: col.bg }} />
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontFamily: 'var(--gecko-font-mono)', fontSize: 11, fontWeight: 800, color: 'var(--gecko-text-primary)', lineHeight: 1.2 }}>{step.movementCode}</div>
          <div style={{ fontSize: 10, color: 'var(--gecko-text-secondary)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{step.movementDescription}</div>
        </div>
      </div>

      <div style={{ padding: '0 14px 8px', display: 'flex', flexWrap: 'wrap', gap: 3, minHeight: 18 }}>
        {on.length === 0
          ? <span style={{ fontSize: 9, color: 'var(--gecko-text-disabled)' }}>no gate checks</span>
          : on.map(r => (
            <span key={r.key} title={r.hint} style={{ fontSize: 9, fontWeight: 700, padding: '2px 5px', borderRadius: 3, background: col.light, color: col.bg, border: `1px solid ${col.border}` }}>{r.short}</span>
          ))}
      </div>

      <div className="gecko-row" style={{ padding: '8px 14px 12px', borderTop: '1px solid var(--gecko-border)', gap: 4, fontSize: 10, fontWeight: 600, color: isSelected ? col.bg : 'var(--gecko-text-secondary)' }}>
        <Icon name="fileText" size={10} />
        {chargeCount} step charge{chargeCount !== 1 ? 's' : ''}
      </div>
    </button>
  );
}

// ── Gate rules matrix ─────────────────────────────────────────────────────────
function RulesMatrix({ steps, selectedSeq, onSelect }: {
  steps: Step[]; selectedSeq: number | null; onSelect: (seq: number) => void;
}) {
  return (
    <table className="gecko-table gecko-table-compact">
      <thead>
        <tr>
          <th style={{ width: 44 }}>#</th>
          <th>Step</th>
          <th style={{ width: 90 }}>Mode</th>
          {RULES.map(r => <th key={r.key} title={r.hint} style={{ width: 96, textAlign: 'center' }}>{r.label}</th>)}
          <th style={{ width: 70, textAlign: 'center' }}>Billable</th>
        </tr>
      </thead>
      <tbody>
        {steps.map(s => {
          const col = SEQ_COLORS[(s.sequenceNo - 1) % SEQ_COLORS.length];
          return (
            <tr key={s.orderTypeMovementId} onClick={() => onSelect(s.sequenceNo)}
              style={{ cursor: 'pointer', background: selectedSeq === s.sequenceNo ? col.light : undefined }}>
              <td><span style={{ fontWeight: 800, color: col.bg }}>{s.sequenceNo}</span></td>
              <td>
                <span style={{ fontFamily: 'var(--gecko-font-mono)', fontWeight: 700 }}>{s.movementCode}</span>
                <span className="gecko-cell-meta" style={{ marginLeft: 8 }}>{s.movementDescription}</span>
              </td>
              <td className="gecko-page-subtitle">{humanize(s.pudoMode)}</td>
              {RULES.map(r => (
                <td key={r.key} style={{ textAlign: 'center' }}>
                  {s[r.key]
                    ? <Icon name="check" size={14} style={{ color: 'var(--gecko-success-600)' }} />
                    : <span style={{ color: 'var(--gecko-text-disabled)' }}>—</span>}
                </td>
              ))}
              <td style={{ textAlign: 'center' }}>
                {s.isBillable
                  ? <Icon name="check" size={14} style={{ color: 'var(--gecko-success-600)' }} />
                  : <span style={{ color: 'var(--gecko-warning-700)', fontSize: 11, fontWeight: 600 }}>no</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function OrderTypeMasterPage() {
  const [search, setSearch] = useState('');
  const [direction, setDirection] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const { can } = useSession();
  const { toast } = useToast();
  // One right per button (mdm.order_type.*).
  const canCreate = can(RIGHTS.orderType.create) && can(RIGHTS.orderType.save) && can(RIGHTS.orderType.rules);
  const canEditHeader = can(RIGHTS.orderType.edit);
  const canSave = can(RIGHTS.orderType.save);
  const canDelete = can(RIGHTS.orderType.delete);
  const canRules = can(RIGHTS.orderType.rules);
  const canCharges = can(RIGHTS.orderType.charges) && canSave;

  const listPath = useMemo(() => {
    const params = new URLSearchParams({ pageSize: String(MAX_PAGE) });
    if (includeInactive) params.set('includeInactive', 'true');
    return `/api/master/order-types?${params.toString()}`;
  }, [includeInactive]);
  const { data: all, error, loading, reload, totalCount } = useApiList<OrderType>(listPath);

  const directions = useMemo(() => [...new Set((all ?? []).map(o => o.directionCode))].sort(), [all]);

  // The chip counts what the depot HAS, not what the list happens to be
  // showing: a deleted order type is history, and counting 39 of them among
  // "types" would make a depot with 8 look like a depot with 47.
  const liveCount = (all ?? []).filter(o => !o.isDeleted).length;
  const goneCount = (all ?? []).length - liveCount;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (all ?? []).filter(o =>
      (!direction || o.directionCode === direction) &&
      (!q || o.orderTypeCode.toLowerCase().includes(q) || o.descriptionEn.toLowerCase().includes(q)
        || (o.descriptionLocal ?? '').includes(search.trim())));
  }, [all, search, direction]);

  // The shown order type: the one picked, or the first in the list when none is
  // picked (or the pick was filtered out / deleted). Derived, not set in an effect.
  const activeCode = selectedCode && filtered.some(o => o.orderTypeCode === selectedCode)
    ? selectedCode
    : filtered[0]?.orderTypeCode ?? null;

  const detailPath = activeCode ? `/api/master/order-types/${encodeURIComponent(activeCode)}` : null;
  const { data: detail, error: detailError, loading: detailLoading, reload: reloadDetail } = useApi<OrderTypeDetail>(detailPath);
  // useApi keeps the previous answer while the next one loads; never show one order type's steps under another's name.
  const current = detail && detail.orderType.orderTypeCode === activeCode ? detail : null;

  const steps = current?.movements ?? [];
  const charges = current?.charges ?? [];
  const selectedStep = selectedSeq !== null ? steps.find(s => s.sequenceNo === selectedSeq)?.movementCode ?? null : null;
  const ot = current?.orderType;
  const dir = ot ? directionOf(ot.directionCode) : null;

  // ── editing: one section at a time ──────────────────────────────────────
  const { data: vocabulary } = useOrderTypeVocabulary();
  const { data: commercial } = useCommercialVocabulary();
  const [mode, setMode] = useState<'view' | 'header' | 'steps' | 'rules'>('view');
  const [form, setForm] = useState<OrderTypeFormValue | null>(null);
  const [stepRows, setStepRows] = useState<StepRow[]>([]);
  const [ruleForm, setRuleForm] = useState<OrderTypeRules | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /**
   * A DELETED ORDER TYPE IS READ ONLY, and this one flag is the whole of it.
   *
   * Every edit on this screen — the header's Edit / Deactivate / Delete, "Edit
   * rules", "Edit steps & gate rules" — is already behind `canEdit`, so adding
   * the deleted test here closes all five at once rather than five times over.
   * The API answers 404 to each of those writes, so a button that survived
   * would do nothing but produce a puzzling failure.
   */
  const canEdit = mode === 'view' && !!vocabulary && !!commercial && !ot?.isDeleted;

  const begin = (next: 'header' | 'steps' | 'rules') => {
    if (!current) return;
    setForm(formFromOrderType(current.orderType));
    setStepRows(rowsFromSteps(current.movements));
    setRuleForm(rulesFrom(current.orderType.rules));
    setSubmitted(false);
    setActionError(null);
    setMode(next);
  };
  const cancel = () => { setMode('view'); setActionError(null); };

  const run = async (work: () => Promise<unknown>, done: string) => {
    if (!current) return;
    setBusy(true);
    setActionError(null);
    try {
      await work();
      toast({ variant: 'success', title: done, message: current.orderType.orderTypeCode });
      setMode('view');
      reloadDetail();
      reload();
    } catch (e) {
      setActionError(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
    } finally {
      setBusy(false);
    }
  };

  // Memoised because the charge rows and their errors are derived from it.
  const savedStepCodes = useMemo(() => [...steps].sort((a, b) => a.sequenceNo - b.sequenceNo).map(m => m.movementCode), [steps]);
  const savedRules = useMemo(() => rulesFrom(ot?.rules), [ot?.rules]);
  const ruleCount = activeRuleCount(savedRules);
  const walkIn = useMemo(() => walkInShape(steps, vocabulary), [steps, vocabulary]);
  const headerErrors = submitted && form ? orderTypeErrors(form) : {};
  const stepRowErrors = submitted ? stepErrors(stepRows, savedRules.isWalkIn) : {};
  const ruleFormErrors = submitted && ruleForm ? ruleErrors(ruleForm, steps.length, walkIn.ok) : {};

  // Derived from the API's own answer, not copied into state: a charge is saved
  // the moment the dialog closes, so a second copy could only go stale against
  // the reload that follows.
  const chargeRows = useMemo<ChargeRow[]>(() => rowsFromCharges(charges), [charges]);
  // A charge pinned to a step that has since been removed is the one error the
  // clerk cannot see in the dialog, because it was legal when it was saved.
  const chargeErrors = useMemo(() => chargeRowErrors(chargeRows, savedStepCodes), [chargeRows, savedStepCodes]);

  const saveHeader = () => {
    if (!current || !form) return;
    setSubmitted(true);
    if (Object.keys(orderTypeErrors(form)).length > 0) return;
    run(() => updateOrderType(current.orderType.orderTypeCode, requestFromOrderType(form, current.orderType.rowVersion)), 'Order type saved');
  };
  const saveSteps = () => {
    if (!current) return;
    setSubmitted(true);
    if (Object.keys(stepErrors(stepRows, savedRules.isWalkIn)).length > 0) return;
    run(() => replaceSteps(current.orderType.orderTypeCode, requestFromSteps(stepRows), current.orderType.rowVersion), 'Gate steps saved');
  };
  /**
   * The Rules panel saves on its own — a PUT of the order type carrying `rules`
   * beside the header's unchanged fields. The header's own Save leaves `rules`
   * out entirely, so neither form can wipe what the other holds.
   */
  const saveRulesPanel = () => {
    if (!current || !ruleForm) return;
    setSubmitted(true);
    if (Object.keys(ruleErrors(ruleForm, steps.length, walkInShape(steps, vocabulary).ok)).length > 0) return;
    run(
      () => saveRules(
        current.orderType.orderTypeCode,
        requestFromOrderType(formFromOrderType(current.orderType), current.orderType.rowVersion),
        ruleForm,
      ),
      'Rules saved',
    );
  };
  /**
   * One charge changed, so the whole set goes back: the API has no per-charge
   * endpoint, `PUT …/charges` replaces the lot, and anything left out of it is
   * deleted. The dialog has already validated the row it touched.
   */
  const saveCharges = (rows: ChargeRow[], done: string) => {
    if (!current) return;
    run(() => replaceCharges(current.orderType.orderTypeCode, requestFromCharges(rows), current.orderType.rowVersion), done);
  };
  const toggleActive = () => {
    if (!current) return;
    const next = { ...formFromOrderType(current.orderType), isActive: !current.orderType.isActive };
    run(() => updateOrderType(current.orderType.orderTypeCode, requestFromOrderType(next, current.orderType.rowVersion)),
      next.isActive ? 'Order type reactivated' : 'Order type deactivated');
  };
  const remove = async () => {
    if (!current) return;
    setConfirmDelete(false);
    const code = current.orderType.orderTypeCode;
    setBusy(true);
    setActionError(null);
    try {
      await deleteOrderType(code, current.orderType.rowVersion);
      toast({ variant: 'success', title: 'Order type deleted', message: code });
      setSelectedCode(null);
      reload();
    } catch (e) {
      setActionError(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
    } finally {
      setBusy(false);
    }
  };

  const select = (code: string) => { setSelectedCode(code); setSelectedSeq(null); setMode('view'); setActionError(null); };
  const toggleSeq = (seq: number) => setSelectedSeq(prev => (prev === seq ? null : seq));

  return (
    <div className="gecko-stack" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto', gap: 20, paddingBottom: 40 }}>

      {/* Page header */}
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <div className="gecko-row gecko-row-baseline gecko-stack-md">
            <h1 className="gecko-page-title">Order Types</h1>
            <span className="gecko-count-badge">
              {loading && !all ? '…' : (
                <>
                  {liveCount} types
                  {goneCount > 0 && <span className="gecko-count-gone"> · {goneCount} deleted</span>}
                </>
              )}
            </span>
          </div>
          <div className="gecko-page-subtitle gecko-mt-1">
            What the depot is asked to do. Each order type expands into gate steps, and each step carries the checks the gate enforces.
          </div>
        </div>
        <div className="gecko-toolbar">
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={reload}>
            <Icon name="refreshCcw" size={15} /> Refresh
          </button>
          {canCreate && isPathAvailable('/masters/order-types/new') && (
            <Link href="/masters/order-types/new" className="gecko-btn gecko-btn-primary gecko-btn-sm"><Icon name="plus" size={15} /> New Order Type</Link>
          )}
        </div>
      </div>

      <ErrorBanner
        error={error}
        tone="warning"
        action={error?.status === 401 ? <Link href="/login" className="gecko-link">Sign in</Link> : undefined}
      />

      {totalCount > (all?.length ?? 0) && (
        <div role="status" className="gecko-alert gecko-alert-info gecko-row">
          <Icon name="alertCircle" size={16} />
          <span>Showing the first {all?.length} of {totalCount} order types — search to find the rest.</span>
        </div>
      )}

      <div className="gecko-row gecko-row-start" style={{ gap: 20 }}>

        {/* LEFT: Order type list */}
        <div className="gecko-flex-shrink-0" style={{ width: 264, background: 'var(--gecko-bg-surface)', border: '1px solid var(--gecko-border)', borderRadius: 12, overflow: 'hidden', position: 'sticky', top: 80 }}>
          <div className="gecko-stack" style={{ padding: '14px 14px 10px', borderBottom: '1px solid var(--gecko-border)', gap: 8 }}>
            <div style={{ position: 'relative' }}>
              <Icon name="search" size={13} style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: 'var(--gecko-text-disabled)', pointerEvents: 'none' }} />
              <input
                className="gecko-input gecko-input-sm"
                placeholder="Search code or description…"
                aria-label="Search order types"
                value={search}
                onChange={e => setSearch(e.target.value)}
                style={{ paddingLeft: 28 }}
              />
            </div>
            <div className="gecko-row gecko-row-wrap" style={{ gap: 4 }}>
              {['', ...directions].map(d => (
                <button key={d || 'all'} type="button" onClick={() => setDirection(d)}
                  className={`gecko-btn gecko-btn-sm ${direction === d ? 'gecko-btn-primary' : 'gecko-btn-ghost'}`}>
                  {d ? directionOf(d).label : 'All'}
                </button>
              ))}
            </div>
            <label className="gecko-row gecko-cell-meta" style={{ gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" className="gecko-checkbox" checked={includeInactive} onChange={e => setIncludeInactive(e.target.checked)} />
              Show inactive &amp; deleted
            </label>
          </div>
          <div style={{ maxHeight: 600, overflowY: 'auto' }}>
            {loading && !all ? (
              <div className="gecko-cell-meta" style={{ padding: 20, textAlign: 'center' }}>Loading order types…</div>
            ) : filtered.length === 0 ? (
              <div className="gecko-cell-meta" style={{ padding: 20, textAlign: 'center' }}>
                {all && all.length === 0 ? 'No order types yet.' : 'Nothing matches.'}
              </div>
            ) : filtered.map(o => {
              const b = directionOf(o.directionCode);
              const active = o.orderTypeCode === activeCode;
              // Deleted outranks inactive: a deleted order type is nearly
              // always inactive too, and it has to read as deleted rather than
              // fade to the 0.55 opacity that only means "switched off".
              const gone = !!o.isDeleted;
              return (
                <button
                  key={o.orderTypeId}
                  type="button"
                  onClick={() => select(o.orderTypeCode)}
                  className={`gecko-ot-item${active ? ' gecko-ot-item-on' : ''}`
                    + (gone ? ' gecko-ot-item-gone' : (o.isActive ? '' : ' gecko-ot-item-off'))}
                >
                  <div className="gecko-ot-item-head">
                    <span className={`gecko-ot-item-code${gone ? ' gecko-ot-item-code-gone' : (active ? ' gecko-ot-item-code-on' : '')}`}>
                      {o.orderTypeCode}
                    </span>
                    {/* The direction's two colours are computed per direction,
                        which is the one case the house rule leaves inline. */}
                    <span className="gecko-ot-item-dir" style={{ background: b.bg, color: b.text }}>{b.label}</span>
                  </div>
                  <div className={`gecko-cell-meta gecko-ot-item-desc${gone ? ' gecko-ot-item-desc-gone' : ''}`}>{o.descriptionEn}</div>
                  <div className="gecko-ot-item-meta">
                    <span>{o.serviceCode ?? '—'}</span>
                    <span>·</span>
                    <span>{humanize(o.cargoClassCode)}</span>
                    {/* A SWAP order type: its boxes stand in the yard but are
                        left out of the inventory, the map and the counts. Worth
                        saying in the list, because nothing else on the row
                        explains why those boxes are missing from the figures. */}
                    {o.showInInventory === false && <span className="gecko-ot-item-noinv">Not in inventory</span>}
                    {o.rules?.isSwap && <span className="gecko-ot-item-noinv">Swap</span>}
                    {gone
                      ? <span className="gecko-ot-item-tag gecko-ot-item-tag-gone">deleted {formatDate(o.deletedAt)}</span>
                      : !o.isActive && <span className="gecko-ot-item-tag">inactive</span>}
                  </div>
                </button>
              );
            })}
          </div>
          {all && all.length > 0 && (
            <div className="gecko-cell-meta" style={{ padding: '8px 14px', borderTop: '1px solid var(--gecko-border)' }}>
              {filtered.length} of {all.length}
            </div>
          )}
        </div>

        {/* RIGHT: Detail area */}
        <div className="gecko-flex-1 gecko-stack gecko-stack-lg" style={{ minWidth: 0 }}>

          <ErrorBanner error={detailError} tone="warning" />

          {!ot ? (
            <div className="gecko-card" style={{ borderRadius: 14, padding: 32, textAlign: 'center', color: 'var(--gecko-text-secondary)' }}>
              {activeCode && detailLoading ? `Loading ${activeCode}…` : 'Pick an order type on the left.'}
            </div>
          ) : (
            <>
              {/* Order type header */}
              <div className="gecko-card" style={{ borderRadius: 14, padding: '20px 24px' }}>
                <div className="gecko-row gecko-mb-3" style={{ gap: 12 }}>
                  <h2 className={ot.isDeleted ? 'gecko-ot-title-gone' : undefined}
                    style={{ margin: 0, fontFamily: 'var(--gecko-font-mono)', fontSize: 20, fontWeight: 800, color: ot.isDeleted ? undefined : 'var(--gecko-text-primary)' }}>{ot.orderTypeCode}</h2>
                  {dir && <span style={{ fontSize: 10, fontWeight: 700, padding: '3px 8px', borderRadius: 4, background: dir.bg, color: dir.text }}>{humanize(ot.directionCode)}</span>}
                  {ot.serviceCode && <span className="gecko-badge gecko-badge-xs gecko-badge-gray">{ot.serviceCode}</span>}
                  <div className="gecko-row gecko-ml-auto">
                    {/* Deleted replaces Active/Inactive rather than joining it:
                        a deleted order type's isActive is whatever it was on
                        the day it went, and is no longer anything a depot acts on. */}
                    {ot.isDeleted
                      ? <span className="gecko-badge gecko-badge-error">Deleted {formatDateTime(ot.deletedAt)}</span>
                      : <span className={`gecko-status-dot gecko-status-dot-${ot.isActive ? 'active' : 'neutral'}`}>{ot.isActive ? 'Active' : 'Inactive'}</span>}
                    {canEdit && (
                      <>
                        {canEditHeader && (
                          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => begin('header')} disabled={busy}>
                            <Icon name="edit" size={14} /> Edit
                          </button>
                        )}
                        {/* Deactivating is an edit that saves at once: .edit and .save. */}
                        {canEditHeader && canSave && (
                          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={toggleActive} disabled={busy}>
                            <Icon name={ot.isActive ? 'eyeOff' : 'check'} size={14} /> {ot.isActive ? 'Deactivate' : 'Reactivate'}
                          </button>
                        )}
                        {canDelete && (
                          <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={() => setConfirmDelete(true)} disabled={busy}>
                            <Icon name="trash" size={14} /> Delete
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                {/* Said where the buttons would have been, so the absence is
                    explained rather than merely noticed. The last sentence is
                    the one a depot actually worries about: deleting an order
                    type does not reach back into the bookings made on it. */}
                {ot.isDeleted && (
                  <div role="status" className="gecko-ot-gone-note">
                    <Icon name="alertTriangle" size={16} />
                    <span>
                      This order type was deleted on {formatDateTime(ot.deletedAt)}. It is shown for reference only
                      and cannot be edited. Bookings made before keep their own steps.
                    </span>
                  </div>
                )}
                {mode === 'header' && form && vocabulary ? (
                  <div className="gecko-stack gecko-stack-md gecko-mt-4">
                    <fieldset className="gecko-readonly-fieldset" disabled={!canSave}>
                      <OrderTypeForm value={form} onChange={setForm} vocabulary={vocabulary} localErrors={headerErrors} apiError={actionError} mode="edit" />
                    </fieldset>
                    <div className="gecko-row gecko-row-right">
                      {!canSave && <span className="gecko-cell-meta">{READ_ONLY_NOTE}</span>}
                      <button className="gecko-btn gecko-btn-outline" onClick={cancel} disabled={busy}>{canSave ? 'Cancel' : 'Close'}</button>
                      {canSave && (
                        <button className="gecko-btn gecko-btn-primary" onClick={saveHeader} disabled={busy}>
                          <Icon name="save" size={16} /> {busy ? 'Saving…' : 'Save changes'}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div style={{ fontSize: 14, color: 'var(--gecko-text-secondary)' }}>{ot.descriptionEn}</div>
                    {ot.descriptionLocal && <div className="gecko-cell-meta gecko-mt-1">{ot.descriptionLocal}</div>}
                    <div className="gecko-row gecko-row-wrap gecko-mt-4" style={{ gap: 20, fontSize: 12 }}>
                      <div><span className="gecko-eyebrow">Cargo class</span><div>{humanize(ot.cargoClassCode)}</div></div>
                      <div><span className="gecko-eyebrow">Booking type</span><div>{humanize(ot.bookingTypeCode)}</div></div>
                      <div><span className="gecko-eyebrow">Steps</span><div>{steps.length}</div></div>
                      <div><span className="gecko-eyebrow">Charges</span><div>{charges.length}</div></div>
                      <div>
                        <span className="gecko-eyebrow">Rules</span>
                        <div>
                          {ruleCount > 0
                            ? <span className="gecko-badge gecko-badge-primary gecko-badge-xs">{ruleCount} active</span>
                            : 0}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {actionError && (
                <div role="alert" className="gecko-alert gecko-alert-error gecko-row">
                  <Icon name="alertCircle" size={16} />
                  <span>
                    {isStale(actionError)
                      ? 'Someone else saved this order type while you were working. Reload to see their change, then make yours again.'
                      : actionError.status === 400 && Object.keys(actionError.fieldErrors).length > 0
                        ? 'Some values were refused — see the marked fields and rows.'
                        : actionError.explanation ? `${actionError.title} ${actionError.explanation}` : actionError.message}
                  </span>
                  {isStale(actionError) && (
                    <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => { cancel(); reloadDetail(); }}>
                      <Icon name="refresh" size={14} /> Reload
                    </button>
                  )}
                </div>
              )}

              {/* Rules — order-type-wide, as opposed to the per-step gate flags below */}
              <div className="gecko-table-card gecko-ot-rules-card">
                <div className="gecko-ot-rules-head">
                  <Icon name="shieldCheck" size={16} className="gecko-ot-rules-icon" />
                  <span className="gecko-ot-rules-title">Rules</span>
                  <span className="gecko-page-subtitle">— what the gate does with a truck on this order type</span>
                  {savedRules.isWalkIn && walkIn.chip && (
                    <span className="gecko-badge gecko-badge-info">Walk-in · {walkIn.chip}</span>
                  )}
                  {/* The order-type-wide rules are stored by PUT /order-types/{code}: .rules to open, and the
                      API's .edit for that call; Save inside needs .save. */}
                  {canEdit && canRules && canEditHeader && (
                    <button className="gecko-btn gecko-btn-outline gecko-btn-sm gecko-ml-auto"
                      onClick={() => begin('rules')} disabled={busy}>
                      <Icon name="edit" size={14} /> Edit rules
                    </button>
                  )}
                </div>
                <div className="gecko-ot-rules-body">
                  {mode === 'rules' && ruleForm ? (
                    <div className="gecko-stack gecko-stack-md">
                      <fieldset className="gecko-readonly-fieldset" disabled={!canSave}>
                        <RulesEditor value={ruleForm} onChange={setRuleForm} steps={steps} vocabulary={vocabulary ?? null}
                          localErrors={ruleFormErrors} apiError={actionError} />
                      </fieldset>
                      <div className="gecko-row gecko-row-right">
                        {!canSave && <span className="gecko-cell-meta">{READ_ONLY_NOTE}</span>}
                        <button className="gecko-btn gecko-btn-outline" onClick={cancel} disabled={busy}>{canSave ? 'Cancel' : 'Close'}</button>
                        <SaveRefusal error={actionError} what="rules" />
                        {canSave && (
                          <button className="gecko-btn gecko-btn-primary" onClick={saveRulesPanel}
                            disabled={busy || !rulesDiffer(ruleForm, savedRules)}>
                            <Icon name="save" size={16} /> {busy ? 'Saving…' : 'Save rules'}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <RulesSummary rules={savedRules} walkInChip={walkIn.chip} />
                  )}
                </div>
              </div>

              {/* Workflow canvas */}
              <div className="gecko-table-card" style={{ borderRadius: 14 }}>
                <div className="gecko-row" style={{ padding: '14px 20px', borderBottom: '1px solid var(--gecko-border)', gap: 10 }}>
                  <Icon name="activity" size={16} style={{ color: 'var(--gecko-primary-600)' }} />
                  <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--gecko-text-primary)' }}>Gate steps</span>
                  <span className="gecko-page-subtitle">— walked in order; a box cannot skip a required step</span>
                  {selectedSeq !== null && mode === 'view' && (
                    <button onClick={() => setSelectedSeq(null)} className="gecko-row gecko-ml-auto gecko-cell-meta"
                      style={{ background: 'none', border: 'none', cursor: 'pointer', gap: 4, fontFamily: 'inherit' }}>
                      <Icon name="x" size={13} /> Clear selection
                    </button>
                  )}
                  {canEdit && canRules && (
                    <button className="gecko-btn gecko-btn-outline gecko-btn-sm gecko-ml-auto" onClick={() => begin('steps')} disabled={busy}>
                      <Icon name="edit" size={14} /> Edit steps &amp; gate rules
                    </button>
                  )}
                </div>
                <div style={{ padding: '24px 24px 20px', overflowX: 'auto' }}>
                  {mode === 'steps' && vocabulary ? (
                    <div className="gecko-stack gecko-stack-md">
                      <fieldset className="gecko-readonly-fieldset" disabled={!canSave}>
                        <StepsEditor rows={stepRows} onChange={setStepRows} vocabulary={vocabulary} localErrors={stepRowErrors} apiError={actionError} requiresVesselSchedule={ot?.requiresVesselSchedule ?? true} />
                      </fieldset>
                      {/* THE REFUSAL, BESIDE THE BUTTON THAT CAUSED IT.
                          The page-level banner sits above the Rules card, two
                          screens up from here: a clerk who pressed Save steps
                          at the bottom of a long order type saw nothing happen
                          and pressed it again. */}
                      <SaveRefusal error={actionError} what="steps" />
                      <div className="gecko-row gecko-row-right">
                        {!canSave && <span className="gecko-cell-meta">{READ_ONLY_NOTE}</span>}
                        <button className="gecko-btn gecko-btn-outline" onClick={cancel} disabled={busy}>{canSave ? 'Cancel' : 'Close'}</button>
                        {canSave && (
                          <button className="gecko-btn gecko-btn-primary" onClick={saveSteps} disabled={busy}>
                            <Icon name="save" size={16} /> {busy ? 'Saving…' : 'Save steps'}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : steps.length === 0 ? (
                    <div className="gecko-cell-meta" style={{ textAlign: 'center' }}>No steps defined — the gate cannot process this order type yet.</div>
                  ) : (
                    <div className="gecko-row" style={{ minWidth: 'max-content' }}>
                      {steps.map((s, idx) => (
                        <React.Fragment key={s.orderTypeMovementId}>
                          <MovementNode
                            step={s}
                            chargeCount={charges.filter(c => c.movementCode === s.movementCode).length}
                            isSelected={selectedSeq === s.sequenceNo}
                            onClick={() => toggleSeq(s.sequenceNo)}
                          />
                          {idx < steps.length - 1 && <FlowConnector />}
                        </React.Fragment>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Gate rules, per step */}
              {steps.length > 0 && mode !== 'steps' && (
                <div className="gecko-table-card" style={{ borderRadius: 14 }}>
                  <div className="gecko-row" style={{ padding: '14px 20px', borderBottom: '1px solid var(--gecko-border)', gap: 10 }}>
                    <Icon name="shieldCheck" size={16} style={{ color: 'var(--gecko-primary-600)' }} />
                    <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--gecko-text-primary)' }}>Gate rules</span>
                    <span className="gecko-page-subtitle">— set per step, not per order type: the same box is weighed at one gate and not at the next</span>
                  </div>
                  <RulesMatrix steps={steps} selectedSeq={selectedSeq} onSelect={toggleSeq} />
                </div>
              )}

              {/* Charges */}
              <div className="gecko-table-card" style={{ borderRadius: 14 }}>
                <div className="gecko-row" style={{ padding: '14px 20px', borderBottom: '1px solid var(--gecko-border)', gap: 10 }}>
                  <Icon name="fileText" size={16} style={{ color: 'var(--gecko-primary-600)' }} />
                  <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--gecko-text-primary)' }}>Charges raised</span>
                  <span className="gecko-page-subtitle">
                    {selectedStep ? `— on ${selectedStep}, plus those on every step` : '— the price comes from the tariff; this says who pays and when'}
                  </span>
                </div>
                <div className="gecko-card-padded">
                  {charges.length === 0 && !canCharges ? (
                    <EmptyState
                      icon="invoice"
                      title="No charges configured"
                      description="Nothing is raised automatically for this order type — every charge will come from the tariff at invoicing, or be added by hand."
                    />
                  ) : vocabulary && commercial ? (
                    <ChargesTables
                      rows={chargeRows}
                      vocabulary={vocabulary}
                      commercial={commercial}
                      stepCodes={savedStepCodes}
                      selectedStep={selectedStep}
                      canManage={canCharges && mode === 'view'}
                      busy={busy}
                      errors={chargeErrors}
                      onChange={saveCharges}
                    />
                  ) : (
                    <div className="gecko-cell-meta">Loading the charge codes…</div>
                  )}
                </div>
              </div>

              {/* Settings, steps and charges — who changed what. A save of any
                  of them re-reads the order type, which re-reads this. */}
              <AuditLogSection path={detailPath && `${detailPath}/audit`} refreshKey={current} lineDiff />
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={remove}
        variant="danger"
        title={`Delete ${ot?.orderTypeCode ?? 'order type'}?`}
        message="It disappears from every list, with its steps and charges. Bookings already made keep the steps they copied, and the history keeps every version. To stop using it without deleting it, Deactivate instead."
        confirmLabel="Delete order type"
      />
    </div>
  );
}

/**
 * WHAT THE SERVER REFUSED, where the clerk is looking.
 *
 * The page keeps one banner for the order type as a whole, near the top. A
 * panel's own Save is often two screens below it, and a refusal nobody sees is
 * a Save that looks like it did nothing — which is how the same steps get sent
 * three times.
 */
function SaveRefusal({ error, what }: { error: ApiError | null; what: string }) {
  if (!error) return null;
  return (
    <div role="alert" className="gecko-alert gecko-alert-error gecko-row">
      <Icon name="alertCircle" size={14} />
      <span>
        {isStale(error)
          ? `Someone else saved this order type while you were working — reload, then save the ${what} again.`
          : error.status === 400 && Object.keys(error.fieldErrors).length > 0
            ? `The ${what} were refused — see the marked rows above.`
            : error.explanation ? `${error.title} ${error.explanation}` : error.message}
      </span>
    </div>
  );
}
