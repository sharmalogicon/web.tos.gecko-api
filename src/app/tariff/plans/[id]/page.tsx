"use client";
import React, { useCallback, useMemo, useState, use } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { PartyName } from '@/components/ui/PartyName';
import { useToast } from '@/components/ui/Toast';
import { EmptyState } from '@/components/ui/EmptyState';
import { Fact } from '@/components/ui/Fact';
import { FreeTimeMatrix } from '../../_components/FreeTimeMatrix';
import {
  freeTimeDraftsOf, rateDraftsOf, storageRate, toFreeTimeItem, toRateItem,
  type FreeTimeDraft, type RateDraft,
} from '../../_components/tariff-drafts';
import { FilterPopover, type FilterField } from '@/components/ui/FilterPopover';
import { RateDialog } from '../../_components/RateDialog';
import { ReviseDialog, type ReviseValues } from '../../_components/ReviseDialog';
import { AskDialog, type AskRequest } from '../../_components/AskDialog';
import { useApi } from '@/lib/api/use-api';
import { useTariffCatalogs } from '@/lib/api/tariff-catalogs';
import { apiSend } from '@/lib/api/client';
import { ApiError } from '@/lib/api/problem';
import { useSession } from '@/lib/auth/session';
import { RIGHTS } from '@/lib/auth/rights';
import {
  axis, conditionText, downloadTariffTemplate, formatDate, formatMoment, isTimeCharge, money, partySummary,
  SCOPE_RANK_LABEL, STATUS_TONE, tierLabel, TYPE_TONE,
  type FreeTimeSet, type Rate, type RateSet, type Schedule,
} from '@/lib/api/revenue';
import { ExcelImportPanel } from '../../_components/ExcelImportPanel';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { AuditLog } from '@/components/audit/AuditLog';
import { isReasonCancelled, useChangeReason } from '../../_components/ChangeReason';

/**
 * LIVE against gecko_revenue. One version of one price agreement.
 *
 * What changed when this stopped being a mock:
 *   * Rates are NOT nested under order type and movement. A rate row carries
 *     optional axes (order type, movement, equipment type, size, cargo, truck)
 *     and the most specific match wins — Vector mixes 11 axis combinations
 *     inside one quotation, so a fixed hierarchy cannot load real data.
 *   * "Test a move" calls the REAL resolver (POST /api/revenue/price) instead of
 *     a copy of the pricing logic in the browser. Two implementations of
 *     precedence would drift, and the one the customer gets billed by is the
 *     server's.
 *   * Approval progress shows what the API records — submitted, approved,
 *     rejected, by whom — not invented workflow steps.
 */

type Tab = 'overview' | 'charges' | 'storage' | 'activity' | 'audit';

export default function TariffScheduleDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { toast } = useToast();
  const { can, user } = useSession();
  const searchParams = useSearchParams();
  // ?tab=excel is an old deep link from the new-quotation screen. Excel is no
  // longer a tab — the import card sits on Overview — so it simply lands there.
  const requested = searchParams.get('tab');
  const [tab, setTab] = useState<Tab>(
    requested === 'charges' || requested === 'storage' || requested === 'activity' || requested === 'audit' ? requested : 'overview');
  const [busy, setBusy] = useState<string | null>(null);
  /** Bumped by "Import from Excel": the Overview's Excel panel opens its file picker. */
  const [pickRequest, setPickRequest] = useState(0);
  const [exporting, setExporting] = useState(false);

  const schedule = useApi<Schedule>(`/api/revenue/tariffs/${id}`);
  const rateSet = useApi<RateSet>(`/api/revenue/tariffs/${id}/rates`);
  const freeTime = useApi<FreeTimeSet>(`/api/revenue/tariffs/${id}/free-time`);

  const s = schedule.data;
  const rates = rateSet.data?.rates ?? [];
  const moveCharges = useMemo(() => rates.filter(r => !isTimeCharge(r)), [rates]);
  const timeCharges = useMemo(() => rates.filter(r => isTimeCharge(r)), [rates]);

  // Mapped once per load: the matrix takes drafts, so one component renders
  // both the editor's grid and this read-only one.
  const freeTimeDrafts = useMemo(() => freeTimeDraftsOf(freeTime.data?.rules ?? []), [freeTime.data]);

  // A rate carries only the charge CODE, so the descriptions come from the
  // master list — the same one the editor's dropdown reads.
  const { catalogs } = useTariffCatalogs('TOS');
  const describe = useCallback(
    (code: string) => catalogs.charges.find(c => c.chargeCode === code)?.descriptionEn ?? '',
    [catalogs]);

  const reloadAll = () => { schedule.reload(); rateSet.reload(); freeTime.reload(); };

  /** An APPROVED tariff edited in place asks why before each save (owner 2026-11-14). */
  const { withReason, dialog: reasonDialog } = useChangeReason();

  // ── editing the priced rows, in the dialog that creates them ─────────────
  //
  // The rate set is written as a WHOLE: PUT /tariffs/{id}/rates replaces it. So
  // every save sends every row, with the one the clerk touched swapped in — a
  // PUT built from anything less deletes the rows it left out.
  const [editing, setEditing] = useState<RateDraft | null>(null);
  const [rateErrors, setRateErrors] = useState<Record<string, string[]> | undefined>(undefined);
  const [rateBusy, setRateBusy] = useState<string | null>(null);
  /** One dialog serves every question this screen asks. */
  const [ask, setAsk] = useState<AskRequest | null>(null);

  /** The id of the row being edited, so the replacement lands in its place. */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** The revision dialog: three fields, so it is its own component, not an Ask. */
  const [askRevise, setAskRevise] = useState(false);
  /**
   * ADDING STORAGE, from the tab that shows it.
   *
   * The charge picker narrows to the depot's storage codes — S-110 empty,
   * S-111 full and their credit twins — because a list of every charge in the
   * tariff is how "add storage" became a thing people asked how to do. If the
   * depot types its charge types differently, the full list is shown rather
   * than an empty one: a narrowed list that narrows to nothing is a dead end.
   */
  const [pickingStorage, setPickingStorage] = useState(false);
  /** The free days, edited here rather than only inside Edit charges. */
  const [freeEdit, setFreeEdit] = useState<FreeTimeDraft[] | null>(null);
  const [freeBusy, setFreeBusy] = useState(false);
  const [freeError, setFreeError] = useState<string | null>(null);

  const putRates = useCallback(async (next: RateDraft[], undo: () => void) => {
    const converted = next.map(toRateItem);
    const bad = converted.find(c => c.problem);
    if (bad) {
      setRateErrors({ tiers: [bad.problem!] });
      return false;
    }
    try {
      await withReason(s, reason => apiSend('PUT', `/api/revenue/tariffs/${id}/rates`, {
        rowVersion: rateSet.data?.rowVersion ?? s?.rowVersion,
        rates: converted.map(c => c.item),
        reason,
      }));
      setRateErrors(undefined);
      reloadAll();
      return true;
    } catch (e) {
      // Closed the reason dialog: nothing was sent, so nothing to report.
      if (isReasonCancelled(e)) { undo(); return false; }
      const error = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      // The server keys its refusals per row; the dialog shows the one it is on.
      const mine = editingId
        ? Object.fromEntries(Object.entries(error.fieldErrors ?? {})
            .map(([k, v]) => [k.replace(/^rates\[\d+\]\./, ''), v]))
        : undefined;
      setRateErrors(mine && Object.keys(mine).length > 0 ? mine : { tiers: [error.message] });
      undo();
      return false;
    }
  }, [id, rateSet.data, s, editingId, withReason]);

  async function saveRate(saved: RateDraft) {
    setRateBusy(editingId);
    const current = rateDraftsOf(rates);
    // rateDraftsOf mints fresh keys, so the row is found by its position.
    const index = editingId ? rates.findIndex(r => r.tosRateId === editingId) : -1;
    const next = index >= 0
      ? current.map((d, i) => (i === index ? { ...saved, key: d.key } : d))
      : [...current, saved];
    const ok = await putRates(next, () => {});
    setRateBusy(null);
    if (ok) { setEditing(null); setEditingId(null); }
  }

  /**
   * The charge picker, narrowed to storage. Falling back to every charge when
   * the depot names its types differently keeps a narrowed list from narrowing
   * to nothing — which would be a worse dead end than the one being fixed.
   */
  const storageCatalogs = useMemo(() => {
    const only = catalogs.charges.filter(c => (c.chargeType ?? '').toUpperCase().includes('STORAGE'));
    return only.length > 0 ? { ...catalogs, charges: only } : catalogs;
  }, [catalogs]);

  /** Add a storage row: the dialog opens already shaped like one. */
  const addStorage = () => {
    setEditingId(null);
    setRateErrors(undefined);
    setPickingStorage(true);
    setEditing(storageRate());
  };

  /**
   * THE FREE DAYS, SAVED FROM THIS TAB.
   *
   * Storage is days in the yard MINUS the free days, so pricing one without
   * the other is half an answer — and the free days used to be reachable only
   * from inside Edit charges, two screens from the tiers they govern.
   */
  async function saveFreeTime(rules: FreeTimeDraft[]) {
    setFreeBusy(true);
    setFreeError(null);
    try {
      await withReason(s, reason => apiSend('PUT', `/api/revenue/tariffs/${id}/free-time`, {
        rowVersion: freeTime.data?.rowVersion ?? s?.rowVersion,
        // An empty cell is not a rule: it means "take STANDARD's free days".
        rules: rules.filter(f => f.freeUnits.trim() !== '').map(toFreeTimeItem),
        reason,
      }));
      setFreeEdit(null);
      reloadAll();
    } catch (e) {
      if (isReasonCancelled(e)) return;
      const error = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      setFreeError(error.forField('rules') ?? error.message);
    } finally {
      setFreeBusy(false);
    }
  }

  async function deleteRate(r: Rate) {
    setRateBusy(r.tosRateId);
    const keep = rates.filter(x => x.tosRateId !== r.tosRateId);
    await putRates(rateDraftsOf(keep), () => {});
    setRateBusy(null);
  }


  async function act(action: 'submit' | 'approve' | 'reject' | 'withdraw', reason?: string) {
    if (!s) return;
    setBusy(action);
    try {
      await apiSend('POST', `/api/revenue/tariffs/${s.scheduleId}/${action}`, { rowVersion: s.rowVersion, reason });
      toast({ variant: 'success', title: `Tariff ${action === 'submit' ? 'submitted' : `${action}ed`}`, message: `${s.scheduleNo} v${s.versionNo}` });
      reloadAll();
    } catch (e) {
      const error = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      toast({ variant: 'danger', title: `Could not ${action}`, message: error.message });
    } finally {
      setBusy(null);
    }
  }

  /**
   * Approve a DRAFT in one press.
   *
   * The API only approves a PENDING tariff, so this is submit-then-approve. It
   * is two calls because that is the shape of the API, not because a clerk
   * should have to think about it — but the submit is checked, so a tariff the
   * server refuses is never silently left half way, sitting in PENDING with
   * nobody told.
   *
   * Someone who may manage a tariff but not approve one still gets the plain
   * "Submit for approval" instead.
   */
  async function approveDraft() {
    if (!s) return;
    setBusy('approve');
    try {
      const pending = await apiSend<Schedule>('POST', `/api/revenue/tariffs/${s.scheduleId}/submit`, { rowVersion: s.rowVersion });
      await apiSend('POST', `/api/revenue/tariffs/${s.scheduleId}/approve`, { rowVersion: pending.rowVersion });
      toast({ variant: 'success', title: 'Tariff approved', message: `${s.scheduleNo} v${s.versionNo} — prices are live.` });
      reloadAll();
    } catch (e) {
      const error = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      toast({ variant: 'danger', title: 'Could not approve', message: error.message });
      // It may have reached PENDING before the approve was refused; the reload
      // shows whichever state it is really in rather than what we assumed.
      reloadAll();
    } finally {
      setBusy(null);
    }
  }


  /**
   * A new version of an APPROVED tariff: the API copies its rates, tiers,
   * conditions, condition values and free-time rules into a fresh DRAFT
   * (PLAN §4.1 — an approved price is never edited). It must start later than
   * the version it replaces, so the default offered is the day after this one
   * stops being in force.
   *
   * The end date and the name go with it. Both are on the API's contract and
   * neither used to be sent, so every revision came out open-ended and had to
   * be corrected afterwards.
   */
  async function revise(values: ReviseValues) {
    if (!s) return;
    setBusy('revise');
    try {
      const created = await apiSend<Schedule>('POST', `/api/revenue/tariffs/${s.scheduleId}/revise`, {
        rowVersion: s.rowVersion,
        effectiveFrom: values.effectiveFrom,
        // '' is the clerk leaving it open-ended; the API wants null, not ''.
        effectiveTo: values.effectiveTo || null,
        name: values.name,
      });

      /**
       * A COPY THAT CAME BACK EMPTY IS NOT A SUCCESS.
       *
       * The old flow said "0 rate row(s) copied" in a green toast and then
       * navigated to a draft with nothing in it, which reads as the feature
       * being broken rather than as something to report. If this version had
       * rows and the new one has none, say so in red and name the numbers.
       */
      const expected = rates.length;
      if (expected > 0 && created.rateCount === 0) {
        toast({
          variant: 'danger',
          title: `v${created.versionNo} was created EMPTY`,
          message: `${expected} priced row(s) should have come across and none did. `
            + 'Do not submit this draft — send this message on so it can be looked at.',
        });
      } else {
        toast({
          variant: 'success',
          title: `v${created.versionNo} drafted`,
          message: `${created.rateCount} priced row(s) copied — edit and submit.`,
        });
      }
      setAskRevise(false);
      router.push(`/tariff/plans/${created.scheduleId}`);
    } catch (e) {
      const error = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      toast({
        variant: 'danger',
        title: 'Could not start a new version',
        message: error.forField('effectiveFrom') ?? error.forField('effectiveTo') ?? error.explanation ?? error.message,
      });
    } finally {
      setBusy(null);
    }
  }

  if (schedule.loading && !s) {
    return <div className="gecko-card gecko-row" style={{ justifyContent: 'center', padding: 48, margin: 24, color: 'var(--gecko-text-secondary)' }}>Loading tariff…</div>;
  }

  if (!s) {
    return (
      <div style={{ padding: 24 }}>
        <EmptyState
          icon="alertCircle"
          title={schedule.error?.status === 404 ? 'No such tariff version' : 'Could not load this tariff'}
          description={schedule.error?.status === 404
            ? 'Tariffs are addressed by their schedule id now. Open one from the list.'
            : schedule.error?.message}
          action={<Link href="/tariff/plans" className="gecko-btn gecko-btn-primary gecko-btn-sm">Back to schedules</Link>}
        />
      </div>
    );
  }

  const tone = TYPE_TONE[s.scheduleType];
  /**
   * ONE RIGHT PER BUTTON (src/lib/auth/rights.ts). Tariffs are tenant-wide,
   * so `can()`. A draft is changed on `.edit`, an approved tariff on
   * `.edit_approved`; both also need `.save`, because every change here is
   * stored the moment it is made.
   */
  const editRight = s.status === 'APPROVED' ? RIGHTS.tariff.editApproved : RIGHTS.tariff.edit;
  const canEdit = can(editRight);
  const canSave = can(RIGHTS.tariff.save);
  /** This version may still be changed, and this user may change it. */
  const editableHere = !!s?.isEditable && canEdit && canSave;
  const canApprove = can(RIGHTS.tariff.approve);
  /** Submit and withdraw. */
  const canSubmit = can(RIGHTS.tariff.submit);
  /** New, copy, revise. */
  const canCreate = can(RIGHTS.tariff.create);
  const canExport = can(RIGHTS.tariff.export);
  const isOpen = s.status === 'DRAFT' || s.status === 'PENDING';
  const canImport = can(RIGHTS.import.manage);
  /** The Excel import works on drafts; the panel on Overview is where it runs. */
  const importReady = s.status === 'DRAFT' && editableHere && canImport;

  /**
   * THIS TARIFF AS AN EXCEL WORKBOOK, any status — the same file the import
   * reads back, saved under the server's name (e.g. SPECIAL-20221719-v2.xlsx).
   */
  const exportExcel = async () => {
    setExporting(true);
    try {
      await downloadTariffTemplate(s.scheduleId, `${s.scheduleNo.replace(/\//g, '-')}-v${s.versionNo}.xlsx`);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      toast({ variant: 'danger', title: err.title, message: err.detail ?? undefined });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 'calc(100vh - 60px)', background: 'var(--gecko-bg-canvas)' }}>

      {/* Sticky header */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 20,
        background: 'var(--gecko-bg-surface)',
        borderBottom: '1px solid var(--gecko-border)',
        padding: '14px 24px',
        display: 'flex', alignItems: 'center', gap: 16,
      }}>
        <Link href="/tariff/plans" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon" aria-label="Back to schedules">
          <Icon name="arrowLeft" size={16} />
        </Link>

        <div className="gecko-flex-1">
          <div className="gecko-row gecko-row-wrap" style={{ gap: 10 }}>
            <span className="gecko-id-link">{s.scheduleNo}</span>
            <span className="gecko-cell-meta">v{s.versionNo}</span>
            <span className={`gecko-pill gecko-pill-${STATUS_TONE[s.status] ?? 'neutral'}`}>{s.status}</span>
            <span className={`gecko-pill gecko-pill-${STATUS_TONE[s.lifecycle] ?? 'neutral'}`}>{s.lifecycle}</span>
            <span className={`gecko-pill gecko-pill-${tone.tone}`}>
              <Icon name={tone.icon} size={11} style={{ marginBottom: -1, marginRight: 4 }} /> {tone.label}
            </span>
            {/* FROZEN IS ABOUT THE PRICE HAVING BEEN IN FORCE, not about
                approval. A tariff approved today that starts in January has
                priced nothing yet, so it is still edited in place — same
                number, same version, still approved. One that has been in
                force since last month is another matter: changing it would
                rewrite what customers were already charged, and that is what
                a new version is for. */}
            {!s.isEditable
              ? <span style={{ fontSize: 11, color: 'var(--gecko-text-disabled)', fontStyle: 'italic' }}>frozen — a change is a new version</span>
              : s.status === 'APPROVED' && (
                <span className="gecko-tariff-live-edit">
                  Approved, starts {formatDate(s.effectiveFrom)} — edits apply to this version directly.
                </span>
              )}
          </div>
          <div className="gecko-row gecko-row-baseline gecko-row-wrap gecko-mt-1" style={{ gap: 12 }}>
            <h1 className="gecko-page-title">{s.name}</h1>
            <span style={{ fontSize: 12, color: 'var(--gecko-text-secondary)', fontFamily: 'var(--gecko-font-mono)' }}>{partySummary(s)}</span>
          </div>
        </div>

        {/* Workflow actions — the API refuses anything illegal, this only hides what is pointless */}
        <div className="gecko-row">
          <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={reloadAll} aria-label="Reload">
            <Icon name="refreshCcw" size={14} />
          </button>
          {canExport && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={exporting} onClick={() => void exportExcel()}>
              <Icon name="download" size={14} /> {exporting ? 'Preparing…' : 'Export to Excel'}
            </button>
          )}
          {canImport && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={!importReady}
              title={importReady ? 'Upload a workbook into this draft, check the preview, then apply'
                : s.status !== 'DRAFT' ? 'Make a new version to change prices; Excel import works on drafts.'
                : `Changing this draft needs ${editRight} and ${RIGHTS.tariff.save}`}
              onClick={() => { setTab('overview'); setPickRequest(n => n + 1); }}>
              <Icon name="upload" size={14} /> Import from Excel
            </button>
          )}
          {/* Opens on the edit right; the editor saves only with .save. */}
          {s.isEditable && canEdit && (
            <Link href={`/tariff/plans/${s.scheduleId}/edit`} className="gecko-btn gecko-btn-outline gecko-btn-sm">
              <Icon name="edit" size={14} /> Edit charges
            </Link>
          )}
          {s.status === 'DRAFT' && canSubmit && !canApprove && (
            <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy !== null} onClick={() => act('submit')}>
              <Icon name="send" size={14} /> {busy === 'submit' ? 'Submitting…' : 'Submit for approval'}
            </button>
          )}
          {/* Someone who can approve does not need to submit to themselves. */}
          {s.status === 'DRAFT' && canApprove && (
            <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy !== null} onClick={approveDraft}>
              <Icon name="check" size={14} /> {busy === 'approve' ? 'Approving…' : 'Approve'}
            </button>
          )}
          {s.status === 'PENDING' && canApprove && (
            <>
              <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy !== null}
                onClick={() => setAsk({
                  kind: 'reason', danger: true,
                  title: 'Reject this tariff',
                  subtitle: `${s.scheduleNo} v${s.versionNo} goes back to whoever submitted it.`,
                  label: 'Why is it rejected?',
                  placeholder: 'The lift rate is wrong for 40HC',
                  confirmLabel: 'Reject',
                  onConfirm: r => act('reject', r),
                })}>
                <Icon name="x" size={14} /> Reject
              </button>
              <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy !== null} onClick={() => act('approve')}>
                <Icon name="check" size={14} /> {busy === 'approve' ? 'Approving…' : 'Approve'}
              </button>
            </>
          )}
          {isOpen && canSubmit && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy !== null}
              onClick={() => setAsk({
                kind: 'reason',
                title: 'Withdraw this tariff',
                subtitle: 'It stops being considered. A new version can be started later.',
                label: 'Why withdraw it?',
                placeholder: 'Superseded by the new contract',
                confirmLabel: 'Withdraw',
                onConfirm: r => act('withdraw', r),
              })}>
              <Icon name="cornerUpLeft" size={14} /> Withdraw
            </button>
          )}
          {/* A future tariff is EDITED, not revised: offering both would ask
              the clerk to choose between two words for the same intention,
              and the wrong choice leaves a stray version behind. */}
          {s.status === 'APPROVED' && !s.isEditable && canCreate && (
            <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy !== null}
              onClick={() => setAskRevise(true)}>
              <Icon name="copy" size={14} /> {busy === 'revise' ? 'Copying…' : 'New version'}
            </button>
          )}
        </div>
      </div>

      {/* Validity strip */}
      <div style={{ background: 'var(--gecko-bg-surface)', borderBottom: '1px solid var(--gecko-border)', padding: '16px 24px' }}>
        <div className="gecko-fact-strip" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto' }}>
          <Fact icon="calendar" tone="primary" value={formatDate(s.effectiveFrom)} label="Effective from (branch-local)" />
          <Fact icon="clock" tone="warning"
            value={s.effectiveUntil ? formatDate(s.effectiveUntil) : 'Open-ended'}
            label={s.effectiveTo === null && s.effectiveUntil !== null ? 'Ends when the next version starts' : 'Effective until'} />
          <Fact icon="dollarSign" tone="info" value={String(s.rateCount)}
            label={`Priced rows · ${moveCharges.length} move · ${timeCharges.length} time`} />
          <Fact icon="layers" tone="success" value={String(s.scopeRank)}
            label={SCOPE_RANK_LABEL[s.scopeRank] ?? 'Precedence rank'} />
        </div>
      </div>

      {/* Tabs */}
      <div style={{ background: 'var(--gecko-bg-surface)', borderBottom: '1px solid var(--gecko-border)', padding: '0 24px' }}>
        <div className="gecko-tabs">
          {([
            { id: 'overview', label: 'Overview', icon: 'info' },
            { id: 'charges', label: `Move charges (${moveCharges.length})`, icon: 'truck' },
            { id: 'storage', label: `Storage & time (${timeCharges.length})`, icon: 'clock' },
            { id: 'activity', label: 'Activity', icon: 'activity' },
            { id: 'audit', label: 'Audit log', icon: 'clock' },
          ] as { id: Tab; label: string; icon: string }[]).map(t => (
            <button key={t.id} className={`gecko-tab ${tab === t.id ? 'gecko-tab-active' : ''}`} onClick={() => setTab(t.id)}>
              <Icon name={t.icon} size={13} /> {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      <div className="gecko-stack gecko-stack-lg" style={{ flex: 1, padding: 24, maxWidth: 'var(--gecko-container-max)', width: '100%', margin: '0 auto' }}>

        {tab !== 'overview' && <ErrorBanner error={rateSet.error} tone="warning" />}

        {tab === 'overview' && (
          <>
            {/* Excel is no longer a tab. The import belongs with the tariff it
                fills, and only while that version can still take one — a freshly
                created draft lands here with nothing priced, which is exactly
                when a clerk wants to drop the customer's workbook in. */}
            {editableHere && canImport && (
              <ExcelImportPanel scheduleId={s.scheduleId} scheduleNo={s.scheduleNo} versionNo={s.versionNo}
                editable onApplied={reloadAll} pickRequest={pickRequest}
                confirmWith={send => withReason(s, send)} />
            )}
            {/* Parties on the left, storage free days beside them — the shape of
                Vector's Customer Rate Profile, in our cards. */}
            <div className="gecko-tariff-header-split">
            <Card title="Parties & scope" icon="users"
              subtitle={s.scheduleType === 'PUBLIC'
                ? 'A public list applies to every customer with no contract of their own.'
                : 'Every party named here must match the shipment for this tariff to be a candidate.'}>
              <div className="gecko-grid-3" style={{ gap: 14 }}>
                <Field label="Schedule type" value={
                  <span className={`gecko-pill gecko-pill-${tone.tone}`} style={{ fontSize: 11 }}>
                    <Icon name={tone.icon} size={11} style={{ marginBottom: -1, marginRight: 4 }} /> {tone.label}
                  </span>} />
                <Field label="Precedence" value={`rank ${s.scopeRank} — ${SCOPE_RANK_LABEL[s.scopeRank] ?? ''}`} />
                <Field label="Branch" value={s.branchId ? <span className="gecko-text-mono" style={{ fontSize: 12 }}>{s.branchId.slice(0, 8)}…</span> : 'All branches'} />
              </div>
              {s.scheduleType !== 'PUBLIC' && (
                <div className="gecko-grid-4" style={{ gap: 14, marginTop: 14 }}>
                  <PartyChip label="Agent / line" code={s.agentPartyCode} />
                  <PartyChip label="Forwarder" code={s.forwarderPartyCode} />
                  <PartyChip label="Customer" code={s.customerPartyCode} />
                  <PartyChip label="Booking (spot)" code={s.bookingRef} />
                </div>
              )}
              <div className="gecko-grid-4" style={{ gap: 14, marginTop: 14 }}>
                <Field label="Currency" value={s.currencyCode} />
                <Field label="Prices include tax" value={s.pricesIncludeTax ? 'Yes — VAT-inclusive list' : 'No'} />
                <Field label="Damaged empty storage" value={s.waiveDamagedEmptyStorage ? 'Waived' : 'Charged'} />
                <Field label="Version" value={`v${s.versionNo} of lineage ${s.lineageId.slice(0, 8)}…`} />
              </div>
              {s.remarks && (
                <div style={{ marginTop: 14 }}>
                  <Field label="Remarks" value={<span style={{ fontWeight: 400 }}>{s.remarks}</span>} />
                </div>
              )}
            </Card>
            <Card title="Storage free days" icon="calendar"
              subtitle="Days free before storage starts to price. Free days come off before the tiers are counted.">
              <FreeTimeMatrix rules={freeTimeDrafts} readOnly />
            </Card>
            </div>

            {s.status === 'REJECTED' && s.rejectionReason && (
              <div role="alert" className="gecko-alert gecko-alert-error gecko-row" style={{ gap: 10 }}>
                <Icon name="alertCircle" size={16} />
                <span><strong>Rejected:</strong> {s.rejectionReason}</span>
              </div>
            )}

            <Card title="What the gate will charge" icon="dollarSign"
              subtitle="Charge codes priced in this version. Anything not here falls through to the public tariff, per charge.">
              {rates.length === 0 ? (
                <div className="gecko-cell-meta">No rates on this version yet.</div>
              ) : (
                <div className="gecko-row gecko-row-wrap">
                  {[...new Set(rates.map(r => r.chargeCode))].sort().map(code => (
                    <span key={code} className="gecko-pill gecko-pill-primary gecko-charge-pill">
                      <strong className="gecko-text-mono">{code}</strong>
                      {describe(code) && <span className="gecko-charge-pill-name">- {describe(code)}</span>}
                      <span className="gecko-charge-pill-count">
                        {rates.filter(r => r.chargeCode === code).length} row(s)
                      </span>
                    </span>
                  ))}
                </div>
              )}
            </Card>
          </>
        )}

        {tab === 'charges' && (
          <RateTable rates={moveCharges} currency={s.currencyCode} describe={describe}
            emptyNote="No per-move charges priced here."
            editable={editableHere} busyKey={rateBusy}
            onEdit={r => { setEditingId(r.tosRateId); setEditing(rateDraftsOf([r])[0]); setRateErrors(undefined); }}
            onDelete={r => setAsk({
              kind: 'confirm', danger: true,
              title: `Remove ${r.chargeCode}?`,
              subtitle: `${describe(r.chargeCode) || 'This priced row'} comes off ${s.scheduleNo} v${s.versionNo}.`,
              confirmLabel: 'Remove the row',
              onConfirm: () => deleteRate(r),
            })} />
        )}
        {tab === 'storage' && (
          <div className="gecko-stack">
            {/* WHAT THIS TAB IS FOR, in the words a clerk would use for it.
                Storage was always priceable here — an ordinary rate, by the
                day, in tiers — and nothing on the screen said so, so people
                asked how to add it. */}
            <div className="gecko-cell-meta">
              Storage is charged when the box goes out: days in the yard − free days, priced by these
              tiers. A customer with no storage row here is charged at STANDARD.
            </div>

            <Card title="Storage free days" icon="calendar"
              subtitle="Days free before storage starts to price. Free days come off before the tiers are counted."
              right={editableHere && (freeEdit
                ? (
                  <div className="gecko-row gecko-gap-1">
                    <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={freeBusy}
                      onClick={() => { setFreeEdit(null); setFreeError(null); }}>Cancel</button>
                    <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={freeBusy}
                      onClick={() => void saveFreeTime(freeEdit)}>
                      <Icon name="check" size={13} /> {freeBusy ? 'Saving…' : 'Save free days'}
                    </button>
                  </div>
                )
                : (
                  <button className="gecko-btn gecko-btn-outline gecko-btn-sm"
                    onClick={() => setFreeEdit(freeTimeDrafts)}>
                    <Icon name="edit" size={13} /> Edit free days
                  </button>
                ))}>
              <FreeTimeMatrix
                rules={freeEdit ?? freeTimeDrafts}
                readOnly={!freeEdit}
                onChange={freeEdit ? setFreeEdit : undefined}
                error={freeError} />
              {freeEdit && (
                <div className="gecko-cell-meta gecko-mt-1">
                  Leave a cell empty to use STANDARD&rsquo;s free days (7).
                </div>
              )}
            </Card>

            {editableHere && (
              <div className="gecko-row gecko-row-end">
                <button className="gecko-btn gecko-btn-primary gecko-btn-sm" onClick={addStorage}>
                  <Icon name="plus" size={13} /> Add storage charge
                </button>
              </div>
            )}

            <RateTable rates={timeCharges} currency={s.currencyCode} describe={describe}
              emptyNote={editableHere
                ? <>No storage priced yet —{' '}
                  <button type="button" className="gecko-link gecko-link-button" onClick={addStorage}>
                    Add storage charge
                  </button>
                </>
                : 'No storage or time-based charges priced here.'}
              editable={editableHere} busyKey={rateBusy}
            onEdit={r => { setEditingId(r.tosRateId); setEditing(rateDraftsOf([r])[0]); setRateErrors(undefined); }}
            onDelete={r => setAsk({
              kind: 'confirm', danger: true,
              title: `Remove ${r.chargeCode}?`,
              subtitle: `${describe(r.chargeCode) || 'This priced row'} comes off ${s.scheduleNo} v${s.versionNo}.`,
              confirmLabel: 'Remove the row',
              onConfirm: () => deleteRate(r),
            })} />
          </div>
        )}

        {/* This version's own trail — a revision is its own version, and its
            first line says which one it started from. Every write on this
            screen re-reads the tariff, which re-reads this. */}
        {tab === 'audit' && (
          <AuditLog path={`/api/revenue/tariffs/${s.scheduleId}/audit`} refreshKey={s} lineDiff />
        )}
        {tab === 'activity' && (
          <Card title="Approval trail" icon="activity" subtitle="What the API recorded — system versioning keeps every earlier state of the row.">
            <div>
              <TrailRow icon="filePlus" tone="neutral" what="Version created" when={null}
                detail={`v${s.versionNo}${s.versionNo > 1 ? ' — a copy of the previous version, opened as a draft' : ''}`} />
              <TrailRow icon="send" tone="warning" what="Submitted for approval" when={s.submittedAt} />
              {s.status === 'REJECTED'
                ? <TrailRow icon="x" tone="error" what="Rejected" when={null} detail={s.rejectionReason ?? undefined} />
                : <TrailRow icon="check" tone="success" what="Approved — prices live and frozen" when={s.approvedAt}
                    detail={s.approvedBy ? `by user ${s.approvedBy.slice(0, 8)}…${s.approvedBy === user?.userId ? ' (you)' : ''}` : undefined} />}
              <TrailRow icon="clock" tone="info" what={`In force: ${s.lifecycle}`} when={null}
                detail={`${formatDate(s.effectiveFrom)} → ${s.effectiveUntil ? formatDate(s.effectiveUntil) : 'open-ended'}`} last />
            </div>
          </Card>
        )}
      </div>

      {/* The same dialog that creates a rate, opened on one that exists. */}
      {askRevise && s && (
        <ReviseDialog
          versionNo={s.versionNo}
          scheduleNo={s.scheduleNo}
          name={s.name}
          currentFrom={s.effectiveFrom}
          currentUntil={s.effectiveUntil}
          moveRows={moveCharges.length}
          timeRows={timeCharges.length}
          freeTimeRules={freeTime.data?.rules?.length ?? 0}
          initialFrom={nextDay(s.effectiveUntil ?? s.effectiveFrom)}
          busy={busy === 'revise'}
          onClose={() => setAskRevise(false)}
          onConfirm={revise} />
      )}

      <RateDialog
        key={editing?.key ?? 'none'}
        open={editing !== null}
        row={editing}
        catalogs={pickingStorage ? storageCatalogs : catalogs}
        errors={rateErrors}
        currency={s.currencyCode}
        onClose={() => {
          setEditing(null); setEditingId(null); setRateErrors(undefined); setPickingStorage(false);
        }}
        onSave={saveRate} />

      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      {/* After the rate dialog, so it stacks above it when a rate save asks why. */}
      {reasonDialog}
    </div>
  );
}

/* ── sub-components ─────────────────────────────────────────────────────── */

function Card({ title, subtitle, icon, right, children }: {
  title: string; subtitle?: string; icon?: string; right?: React.ReactNode; children: React.ReactNode;
}) {
  /**
   * A card with something in `right` may hold a menu — the rate filter does —
   * and .gecko-table-card is overflow:hidden for its corners, which would cut
   * that menu off rather than let it overlap. The established fix is to stop
   * the card clipping and clip the BODY instead, so the bottom corners stay
   * round (.gecko-table-card-menus / .gecko-table-clip).
   */
  return (
    <div className={`gecko-table-card${right ? ' gecko-table-card-menus' : ''}`}>
      <div className="gecko-row gecko-tariff-card-head">
        {icon && <Icon name={icon} size={15} className="gecko-tariff-card-icon" />}
        <div className="gecko-flex-1">
          <div className="gecko-section-header-title">{title}</div>
          {subtitle && <div className="gecko-section-header-subtitle">{subtitle}</div>}
        </div>
        {right}
      </div>
      <div className="gecko-table-clip gecko-tariff-card-body">{children}</div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="gecko-field-label gecko-mb-1">{label}</div>
      <div style={{ fontSize: 13, color: 'var(--gecko-text-primary)', fontWeight: 600 }}>{value}</div>
    </div>
  );
}

function PartyChip({ label, code }: { label: string; code: string | null }) {
  return (
    <div style={{
      padding: '10px 14px',
      background: code ? 'var(--gecko-bg-subtle)' : 'transparent',
      border: '1px solid var(--gecko-border)',
      borderRadius: 10,
    }}>
      <div className="gecko-field-label gecko-mb-1">{label}</div>
      {code
        ? <div className="gecko-id-link" style={{ fontSize: 13, color: 'var(--gecko-primary-700)' }}>
            <PartyName code={code} resolve />
          </div>
        : <div style={{ fontSize: 12, color: 'var(--gecko-text-disabled)', fontStyle: 'italic' }}>any</div>}
    </div>
  );
}

function TrailRow({ icon, tone, what, when, detail, last }: {
  icon: string; tone: string; what: string; when: string | null; detail?: string; last?: boolean;
}) {
  const happened = when !== null || detail !== undefined;
  return (
    <div className="gecko-row gecko-row-start" style={{ gap: 12, padding: '12px 0', borderBottom: last ? 'none' : '1px solid var(--gecko-border)', opacity: happened ? 1 : 0.45 }}>
      <div className="gecko-mini-icon" style={{ background: `var(--gecko-${tone}-500)`, color: '#fff' }}>
        <Icon name={icon} size={14} />
      </div>
      <div className="gecko-flex-1">
        <div style={{ fontSize: 13, color: 'var(--gecko-text-primary)' }}>{what}</div>
        <div className="gecko-cell-sub">{[when ? formatMoment(when) : null, detail].filter(Boolean).join(' · ') || 'not yet'}</div>
      </div>
    </div>
  );
}

/** One table for every rate row: the axes as columns, because that is what they are. */
/**
 * The axes a clerk narrows a long price list by.
 *
 * A public tariff runs to sixty-odd rows and the question is nearly always
 * "what do we charge for THIS" — one charge code, one order type, one movement.
 * Scrolling for it is the thing the filter removes.
 *
 * The options are built from the ROWS THAT ARE HERE, not from the master lists:
 * offering every order type in the tenant when this tariff prices four of them
 * is a menu of dead ends.
 */
const RATE_FILTERS: { key: keyof Rate & string; label: string }[] = [
  { key: 'chargeCode', label: 'Charge' },
  { key: 'orderTypeCode', label: 'Order type' },
  { key: 'movementCode', label: 'Movement' },
  { key: 'paymentTermCode', label: 'Term' },
  { key: 'billTo', label: 'Billed to' },
];

function RateTable({ rates, currency, emptyNote, describe, editable, onEdit, onDelete, busyKey }: {
  rates: Rate[];
  currency: string;
  /** A sentence — or one with a way out of the empty state inside it. */
  emptyNote: React.ReactNode;
  /** A charge code is an identifier, not a label — the description makes it readable. */
  describe: (code: string) => string;
  /** Only a version that is still open may be changed. An approved price is frozen. */
  editable: boolean;
  onEdit: (r: Rate) => void;
  onDelete: (r: Rate) => void;
  /** The row the server is being asked about, so only that one shows as busy. */
  busyKey: string | null;
}) {
  // Live, not on Apply: the rows are already here, so there is nothing to wait
  // for and a round trip to re-read them would be pretending otherwise.
  const [filters, setFilters] = useState<Record<string, string>>({});

  const fields = useMemo<FilterField[]>(() => RATE_FILTERS.map(f => {
    const seen = [...new Set(rates.map(r => (r[f.key] as string | null) ?? '').filter(Boolean))].sort();
    return {
      type: 'select', key: f.key, label: f.label,
      options: [{ value: '', label: 'Any' }, ...seen.map(v => ({
        value: v,
        // The charge code is the one axis whose code says nothing on its own.
        label: f.key === 'chargeCode' && describe(v) ? `${v} — ${describe(v)}` : v,
      }))],
    };
  }), [rates, describe]);

  const shown = useMemo(() => rates.filter(r => RATE_FILTERS.every(f => {
    const want = filters[f.key];
    return !want || ((r[f.key] as string | null) ?? '') === want;
  })), [rates, filters]);

  if (rates.length === 0) {
    return <Card title="Rates" icon="dollarSign"><div className="gecko-cell-meta">{emptyNote}</div></Card>;
  }

  // One table, charge code first. Grouping into a card per charge code pushed
  // the code into a heading and left the rows below it anonymous — a clerk
  // scanning for LIFT OFF EMPTY had to read the headings rather than the rows.
  const sorted = [...shown].sort((a, b) =>
    a.chargeCode.localeCompare(b.chargeCode) || b.specificity - a.specificity);

  const filtered = shown.length !== rates.length;

  return (
    <Card icon="dollarSign"
      title={filtered ? `Priced rows (${shown.length} of ${rates.length})` : `Priced rows (${rates.length})`}
      subtitle="Where two rows both match a move, the more specific one wins."
      right={
        <FilterPopover
          fields={fields}
          values={filters}
          onChange={setFilters}
          onApply={() => {}}
          onClear={() => setFilters({})} />
      }>
      {sorted.length === 0 && (
        <div className="gecko-stack gecko-stack-sm gecko-rate-nomatch">
          <div className="gecko-cell-meta">No priced row matches the filter.</div>
          <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm gecko-self-start"
            onClick={() => setFilters({})}>
            <Icon name="x" size={13} /> Clear the filter
          </button>
        </div>
      )}
      <div className="gecko-table-wrap">
        <table className="gecko-table gecko-table-compact">
          <thead>
            <tr>
              <th>Charge</th>
              <th>Bill to</th><th>Term</th>
              <th>Order type</th><th>Movement</th><th>Equip</th><th>Size</th><th>Cargo</th><th>Truck</th>
              <th>Unit</th><th>Method</th>
              <th className="gecko-num">Rate</th>
              <th className="gecko-num">Spec</th>
              {editable && <th className="gecko-rate-actions-head">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {sorted.map(r => {
              const detail = r.tiers.length > 0 || r.conditions.length > 0;
              const busy = busyKey === r.tosRateId;
              return (
                <React.Fragment key={r.tosRateId}>
                  <tr className={busy ? 'gecko-row-busy' : undefined}>
                    <td className="gecko-rate-charge">
                      <div className="gecko-mono-strong">{r.chargeCode}</div>
                      {describe(r.chargeCode) && (
                        <div className="gecko-cell-meta">{describe(r.chargeCode)}</div>
                      )}
                    </td>
                    <td>{r.billTo}</td>
                    <td>{r.paymentTermCode}{r.creditTermDays !== null ? ` ${r.creditTermDays}d` : ''}</td>
                    <td>{axis(r.orderTypeCode)}</td>
                    <td>{axis(r.movementCode)}</td>
                    <td>{axis(r.equipmentTypeCode)}</td>
                    <td>{axis(r.equipmentSize)}</td>
                    <td>{axis(r.cargoCategoryCode)}</td>
                    <td>{axis(r.truckCategoryCode)}</td>
                    <td>{r.billingUnitCode}</td>
                    <td>{r.pricingMethod === 'FLAT' ? 'flat' : `${r.pricingMethod.replace('TIERED_', '').toLowerCase()} / ${r.tierBasis?.toLowerCase()}`}</td>
                    <td className="gecko-num gecko-rate-amount">
                      {r.pricingMethod === 'FLAT'
                        ? money(r.rate, currency)
                        : <span className="gecko-cell-meta">see tiers</span>}
                    </td>
                    <td className="gecko-num gecko-cell-meta">{r.specificity}</td>
                    {editable && (
                      <td className="gecko-rate-actions">
                        <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon"
                          aria-label={`Edit ${r.chargeCode}`} disabled={busy} onClick={() => onEdit(r)}>
                          <Icon name="edit" size={13} />
                        </button>
                        <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon gecko-tone-error"
                          aria-label={`Delete ${r.chargeCode}`} disabled={busy} onClick={() => onDelete(r)}>
                          <Icon name="trash" size={13} />
                        </button>
                      </td>
                    )}
                  </tr>
                  {detail && (
                    <tr>
                      <td colSpan={editable ? 14 : 13} className="gecko-rate-detail">
                        {r.tiers.length > 0 && (
                          <div className="gecko-row gecko-row-wrap gecko-gap-2 gecko-rate-tiers">
                            <span className="gecko-field-label">Tiers ({r.tierBasis?.toLowerCase()}, chargeable units)</span>
                            {r.tiers.map((t, i) => (
                              <span key={i} className="gecko-pill gecko-pill-neutral gecko-rate-pill">
                                {tierLabel(t)} → <strong>{money(t.rate, currency)}</strong>
                              </span>
                            ))}
                          </div>
                        )}
                        {r.conditions.length > 0 && (
                          <div className="gecko-row gecko-row-wrap gecko-gap-2">
                            <span className="gecko-field-label">Surcharges (applied in order)</span>
                            {[...r.conditions].sort((a, b) => a.sequenceNo - b.sequenceNo).map(c => (
                              <span key={c.sequenceNo} className="gecko-pill gecko-pill-warning gecko-rate-pill">
                                {conditionText(c)}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}


/** The day after a date, as YYYY-MM-DD. */
function nextDay(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}
