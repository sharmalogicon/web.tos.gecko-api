"use client";
import React, { useState } from 'react';
import { Icon } from '../ui/Icon';
import { DateField } from '../ui/DateField';
import { useApi, useApiList } from '@/lib/api/use-api';
import { PartyPicker } from '@/components/ui/PartyPicker';
import type { PartyRole } from '@/lib/api/parties';
import { REPORT_USERS_PATH, type ReportUser } from '@/lib/api/reports';
import { useFacility } from '@/lib/api/facility';
import { useMovements } from '@/lib/api/lookups';
import { yardsPath, type Yard } from '@/lib/api/yards';
import { PARAM_LABELS, type ReportDef, type ReportParamKey } from '@/lib/reports-catalog';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { formatDate, formatDateTime } from '@/lib/format';

/**
 * The parameters one report is run with.
 *
 * EVERY DROPDOWN HERE IS MASTER DATA (2026-10-08). It used to search a
 * hardcoded CATALOGUE of invented companies and offer yard blocks like
 * "IMP-A1" and movements like "EMTY IN" that exist nowhere in Gecko — so a
 * clerk could fill the drawer in completely and describe a depot that does not
 * exist. The lists are the real ones now, and what they hand back are the codes
 * the API filters on.
 *
 * The values leave as plain strings: a report is a query, and a query takes a
 * code, not an object.
 */
export interface ParamValues {
  branch?: string;
  bookingType?: string;
  orderType?: string;
  agent?: string;
  owner?: string;
  forwarder?: string;
  customer?: string;
  haulier?: string;
  vessel?: string;
  voyage?: string;
  yardLocation?: string;
  loadingPort?: string;
  /** Sent as `size` or `containerSize`, depending on the report. */
  typeSize?: string;
  /** The equipment TYPE half of the Type — Size pair. */
  type?: string;
  tripType?: string;
  containerClass?: string;
  emptyLoaded?: string;
  blNo?: string;
  bookingDate?: string;
  truckCategory?: string;
  movementCode?: string;
  /** A user GUID, not a code — the cash-receipt listings group by cashier. */
  cashierUser?: string;
  /** A calendar year, for the two reports that summarise one. */
  year?: string;
  userId?: string;
  dateFrom: string;
  dateTo: string;
}

const BLANK: ParamValues = { dateFrom: '', dateTo: '' };

/** The API's own vocabularies, not invented ones. */
const BOOKING_TYPES: Opt[] = [
  { value: '', label: 'Any' },
  { value: 'IMPORT', label: 'Import' },
  { value: 'EXPORT', label: 'Export' },
  { value: 'INTERNAL', label: 'Internal' },
  { value: 'REPO', label: 'Repo' },
];
const SIZES: Opt[] = [
  { value: '', label: 'Any' }, { value: '20', label: '20' }, { value: '40', label: '40' }, { value: '45', label: '45' },
];
const EMPTY_LOADED: Opt[] = [
  { value: '', label: 'Any' }, { value: 'EMPTY', label: 'Empty' }, { value: 'FULL', label: 'Loaded' },
];
const GRADES: Opt[] = [
  { value: '', label: 'Any' }, { value: 'A', label: 'A' }, { value: 'B', label: 'B' },
  { value: 'C', label: 'C' }, { value: 'D', label: 'D' },
];
const TRIP_TYPES: Opt[] = [{ value: '', label: 'Any' }, { value: 'ROUND', label: 'Round' }, { value: 'ONE-WAY', label: 'One-way' }];
const TRUCK_CATS: Opt[] = [{ value: '', label: 'Any' }];

interface Opt { value: string; label: string }
interface PartyRow { partyCode: string; nameEn: string }
interface OrderTypeRow { orderTypeCode: string; descriptionEn: string; isActive?: boolean }
interface EquipmentTypeRow { typeCode: string; descriptionEn: string; isActive: boolean }
interface VesselRow { vesselCode: string; nameEn: string }

/**
 * The range a drawer will run, said out loud (owner 2026-12-21): a clerk who
 * set To to today and left From alone got a month and thought it was a day.
 * Days are counted inclusively, on the calendar days of the two ends.
 */
function rangeCover(from: string, to: string, timed: boolean): { text: string; days: number } | null {
  const a = from.slice(0, 10), b = to.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  const days = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
  if (Number.isNaN(days) || days < 1) return null;
  const end = timed ? `${formatDateTime(from)} → ${formatDateTime(to)}` : `${formatDate(a)} → ${formatDate(b)}`;
  return { text: `Covers ${end} (${days} day${days === 1 ? '' : 's'})`, days };
}

/** The local day as yyyy-MM-dd. toISOString would shift it a day in Bangkok. */
function dayOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function ReportParamsDrawer({ report, onClose, onGenerate, busy, problem }: {
  report: ReportDef | null;
  onClose: () => void;
  /** The format is the caller's to act on: these endpoints render both. */
  onGenerate: (report: ReportDef, params: ParamValues, format: 'pdf' | 'xlsx') => void;
  /** True while the API is rendering — a big depot's PDF takes seconds. */
  busy?: boolean;
  /** What the server refused, and the field it named. */
  problem?: { message: string; field?: string } | null;
}) {
  const [vals, setVals] = useState<ParamValues>(BLANK);
  const [forReport, setForReport] = useState<string | null>(null);
  const { branch } = useFacility();
  const branchId = branch?.branchId ?? '';

  // Agent, owner, forwarder, customer and haulier SEARCH the server. They were
  // four pageSize=200 reads, which at a real depot stop inside the A's and leave
  // the rest of the list unreachable (owner 2026-10-15).
  const { data: orderTypes } = useApiList<OrderTypeRow>('/api/master/order-types?pageSize=200');
  const { data: equipTypes } = useApiList<EquipmentTypeRow>('/api/master/equipment-types?pageSize=200');
  const { data: vessels } = useApiList<VesselRow>('/api/master/vessels?pageSize=200');
  const { data: yards } = useApiList<Yard>(branchId ? yardsPath(branchId) : null);
  const { movements } = useMovements();

  /**
   * THE USERS TO CHOOSE FROM — all of the tenant's, not only the ones who have
   * already appeared in a report.
   *
   * It was built from the receipts report, so a name turned up only after that
   * person had taken money in the chosen range: GECKO offered "GECKO Admin"
   * and nobody else, and a clerk looking for the colleague whose shift they
   * were checking could not find them. `/api/tos/reports/users` answers to the
   * gate report permission — which whoever is running this report already
   * holds — and lists everyone, sorted, whether or not they have done anything
   * yet. Still not `/api/users`: that one is gated on user-manage.
   */
  const wantsCashier = Boolean(report?.params.includes('cashierUser'));
  const { data: reportUsers } = useApi<ReportUser[]>(wantsCashier ? REPORT_USERS_PATH : null);

  const parties = (rows: PartyRow[] | null): Opt[] => [
    { value: '', label: 'Any' },
    ...(rows ?? []).map(p => ({ value: p.partyCode, label: `${p.partyCode} — ${p.nameEn}` })),
  ];

  /**
   * Fresh parameters each time a different report is opened.
   *
   * Done during render rather than in an effect — React's own way of resetting
   * state when a prop changes, and the one the compiler allows.
   */
  if (report && forReport !== report.id) {
    setForReport(report.id);
    const today = new Date();
    const from = new Date(today);
    // A timed report is a shift's or a day's listing, never a month's
    // (owner 2026-12-21): it opens on today alone, from 00:00 so a box gated
    // at 00:00:30 is in it. A date-only report opens on the last 30 days.
    if (!report.dateTime) from.setDate(from.getDate() - 30);
    // A timed report opens on the whole of each day; the clerk narrows to the
    // shift. The from/to carry a time, so a bare date will not do.
    const thisYear = String(today.getFullYear());
    setVals(report.dateTime
      ? { ...BLANK, year: thisYear, dateFrom: `${dayOf(from)}T00:00`, dateTo: `${dayOf(today)}T23:59` }
      : { ...BLANK, year: thisYear, dateFrom: dayOf(from), dateTo: dayOf(today) });
  }

  if (!report) return null;
  const set = <K extends keyof ParamValues>(k: K, v: ParamValues[K]) => setVals(p => ({ ...p, [k]: v }));
  /**
   * The two ends never cross (owner 2026-12-21). From past To moves To to that
   * day, keeping To's time; To before From moves From to that day at 00:00.
   */
  const setFrom = (v: string) => setVals(p => {
    const to = p.dateTo ?? '';
    if (!v || !to || v.slice(0, 10) <= to.slice(0, 10)) return { ...p, dateFrom: v };
    return { ...p, dateFrom: v, dateTo: v.slice(0, 10) + (report.dateTime ? (to.slice(10) || 'T23:59') : '') };
  });
  const setTo = (v: string) => setVals(p => {
    const from = p.dateFrom ?? '';
    if (!v || !from || v.slice(0, 10) >= from.slice(0, 10)) return { ...p, dateTo: v };
    return { ...p, dateTo: v, dateFrom: v.slice(0, 10) + (report.dateTime ? 'T00:00' : '') };
  });
  const cover = rangeCover(vals.dateFrom ?? '', vals.dateTo ?? '', !!report.dateTime);
  const need = (k: ReportParamKey) => report.params.includes(k);
  /**
   * Booking Container List takes EITHER a booking number or a range, never
   * both — the API refuses the pair — so the range disappears once a number is
   * keyed, and `onGenerate` drops it from the query.
   */
  const hideRange = Boolean(report.datesUnless && (vals[report.datesUnless] ?? '').trim());
  const real = Boolean(report.document);

  return (
    <>
      <div onClick={busy ? undefined : onClose} className="gecko-report-drawer-scrim" />
      <div className="gecko-report-drawer">
        {/* Header */}
        <div className="gecko-row gecko-row-start gecko-report-drawer-head">
          <Icon name={report.icon} size={18} style={{ color: 'var(--gecko-primary-600)', marginTop: 2 }} />
          <div className="gecko-flex-1">
            <div className="gecko-report-drawer-title">{report.title}</div>
            <div className="gecko-eyebrow gecko-mt-1">{report.group}</div>
          </div>
          <button onClick={onClose} disabled={busy} className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon">
            <Icon name="x" size={14} />
          </button>
        </div>

        {/* The page hands over its own words, not an ApiError: the banner would
            otherwise say only "It could not be saved." A refusal of the range
            is shown under the range instead. */}
        {problem && problem.field !== 'dateFrom' && problem.field !== 'dateTo' && (
          <ErrorBanner error={problem} heading={problem.message} detail="" className="gecko-report-drawer-problem" />
        )}

        {/* What the report will and will not print, before the clerk waits for
            it. Three of them have no data in Gecko yet and print headings. */}
        {report.note && (
          <div role="status" className="gecko-alert gecko-alert-info gecko-report-drawer-problem">
            <Icon name="alertCircle" size={16} />
            <span>{report.note}</span>
          </div>
        )}

        {/* Body */}
        <div className="gecko-grid-2 gecko-report-drawer-body">
          {need('bookingType') && (
            <SelectField label={PARAM_LABELS.bookingType} value={vals.bookingType ?? ''}
              onChange={v => set('bookingType', v)} opts={BOOKING_TYPES} />
          )}
          {need('orderType') && (
            <SelectField label={PARAM_LABELS.orderType} value={vals.orderType ?? ''}
              onChange={v => set('orderType', v)}
              opts={[{ value: '', label: 'Any' }, ...(orderTypes ?? [])
                .filter(t => t.isActive !== false)
                .map(t => ({ value: t.orderTypeCode, label: `${t.orderTypeCode} — ${t.descriptionEn}` }))]} />
          )}
          {need('agent') && (
            <PartyField label={PARAM_LABELS.agent} role="SHIPPING_LINE" value={vals.agent ?? ''}
              onChange={v => set('agent', v)} />
          )}
          {need('owner') && (
            <PartyField label={PARAM_LABELS.owner} role="SHIPPING_LINE" value={vals.owner ?? ''}
              onChange={v => set('owner', v)} />
          )}
          {need('forwarder') && (
            <PartyField label={PARAM_LABELS.forwarder} role="FORWARDER" value={vals.forwarder ?? ''}
              onChange={v => set('forwarder', v)} />
          )}
          {need('customer') && (
            <PartyField label={PARAM_LABELS.customer} role="CUSTOMER" value={vals.customer ?? ''}
              onChange={v => set('customer', v)} />
          )}
          {need('haulier') && (
            <PartyField label={PARAM_LABELS.haulier} role="HAULIER" value={vals.haulier ?? ''}
              onChange={v => set('haulier', v)} />
          )}
          {need('vessel') && (
            <SelectField label={PARAM_LABELS.vessel} value={vals.vessel ?? ''}
              onChange={v => set('vessel', v)}
              opts={[{ value: '', label: 'Any' }, ...(vessels ?? [])
                .map(v => ({ value: v.vesselCode, label: `${v.vesselCode} — ${v.nameEn}` }))]} />
          )}
          {need('voyage') && (
            <InputField label={PARAM_LABELS.voyage} placeholder="e.g. 017S"
              value={vals.voyage ?? ''} onChange={v => set('voyage', v)} mono />
          )}
          {need('yardLocation') && (
            <SelectField label={PARAM_LABELS.yardLocation} value={vals.yardLocation ?? ''}
              onChange={v => set('yardLocation', v)}
              opts={[{ value: '', label: 'Any' }, ...(yards ?? [])
                .map(y => ({ value: y.yardId, label: `${y.yardCode} — ${y.nameEn}` }))]} />
          )}
          {need('loadingPort') && (
            <InputField label={PARAM_LABELS.loadingPort} placeholder="e.g. THLCH / SGSIN"
              value={vals.loadingPort ?? ''} onChange={v => set('loadingPort', v)} mono />
          )}

          {/* Size and type: two selects in one slot, as the desktop has them. */}
          {need('typeSize') && (
            <div className="gecko-field gecko-field-span-2">
              <div className="gecko-field-label">{PARAM_LABELS.typeSize}</div>
              <div className="gecko-report-pair">
                <select className="gecko-select" aria-label="Size"
                  value={vals.typeSize ?? ''} onChange={e => set('typeSize', e.target.value)}>
                  {SIZES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
                <select className="gecko-select" aria-label="Type"
                  value={vals.type ?? ''} onChange={e => set('type', e.target.value)}>
                  <option value="">Any</option>
                  {(equipTypes ?? []).filter(t => t.isActive)
                    .map(t => <option key={t.typeCode} value={t.typeCode}>{t.typeCode} — {t.descriptionEn}</option>)}
                </select>
              </div>
            </div>
          )}

          {need('tripType') && (
            <SelectField label={PARAM_LABELS.tripType} value={vals.tripType ?? ''}
              onChange={v => set('tripType', v)} opts={TRIP_TYPES} />
          )}
          {need('containerClass') && (
            <SelectField label={real ? 'Grade' : PARAM_LABELS.containerClass} value={vals.containerClass ?? ''}
              onChange={v => set('containerClass', v)} opts={GRADES} />
          )}
          {need('emptyLoaded') && (
            <SelectField label={PARAM_LABELS.emptyLoaded} value={vals.emptyLoaded ?? ''}
              onChange={v => set('emptyLoaded', v)} opts={EMPTY_LOADED} />
          )}
          {need('blNo') && (
            <InputField label={PARAM_LABELS.blNo} placeholder="Booking or B/L number"
              value={vals.blNo ?? ''} onChange={v => set('blNo', v)} mono />
          )}
          {need('truckCategory') && (
            <SelectField label={PARAM_LABELS.truckCategory} value={vals.truckCategory ?? ''}
              onChange={v => set('truckCategory', v)} opts={TRUCK_CATS} />
          )}
          {need('year') && (
            <div className="gecko-field">
              <div className="gecko-field-label">
                {PARAM_LABELS.year}<span className="gecko-report-required"> *</span>
              </div>
              <input type="number" min={2000} max={2100} className="gecko-input gecko-input-sm"
                value={vals.year ?? ''} onChange={e => set('year', e.target.value)} />
            </div>
          )}
          {need('cashierUser') && (
            <SelectField label={PARAM_LABELS.cashierUser} value={vals.cashierUser ?? ''}
              onChange={v => set('cashierUser', v)}
              /* The name is what a clerk recognises; the e-mail tells two
                 Somchais apart. A native dropdown cannot grey half an option,
                 so the address simply follows the name. */
              opts={[{ value: '', label: 'Any' }, ...(reportUsers ?? [])
                .map(u => ({
                  value: u.userId,
                  label: u.email ? `${u.name} — ${u.email}` : u.name,
                }))]} />
          )}
          {need('movementCode') && (
            <SelectField label={PARAM_LABELS.movementCode} value={vals.movementCode ?? ''}
              onChange={v => set('movementCode', v)}
              opts={[{ value: '', label: 'Any' }, ...movements
                .map(m => ({ value: m.movementCode, label: `${m.movementCode} — ${m.descriptionEn}` }))]} />
          )}

          {/* Monitoring (Day) is a snapshot: its RDL has no dates, so offering
              a range would offer a filter the server ignores. */}
          {!report.noDates && !hideRange && (
            <div className="gecko-field gecko-field-span-2">
              <div className="gecko-field-label">
                {report.dateLabel ?? 'Date Range'}
                {report.document?.required?.length ? <span className="gecko-report-required"> *</span> : null}
                {report.dateTime && <span className="gecko-cell-meta">{report.defaultToday ? ' · depot time' : ' · a shift, not a day'}</span>}
              </div>
              <div className="gecko-report-pair">
                {report.dateTime ? (
                  <>
                    <DateField withTime size="sm" aria-label="From" value={vals.dateFrom}
                      onChange={setFrom} />
                    <DateField withTime size="sm" aria-label="To" value={vals.dateTo}
                      onChange={setTo} />
                  </>
                ) : (
                  <>
                    <DateField value={vals.dateFrom} onChange={setFrom} aria-label="From" />
                    <DateField value={vals.dateTo} onChange={setTo} aria-label="To" />
                  </>
                )}
              </div>
              {cover && (
                <div className="gecko-cell-meta gecko-report-cover">
                  {cover.text}
                  {report.dateTime && cover.days > 1 && <span className="gecko-report-cover-wide"> · more than one day</span>}
                </div>
              )}
              {(problem?.field === 'dateFrom' || problem?.field === 'dateTo') && (
                <div className="gecko-field-error">{problem.message}</div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="gecko-row gecko-report-drawer-foot">
          <button
            className="gecko-btn gecko-btn-ghost gecko-btn-sm"
            disabled={busy}
            onClick={() => setVals({ ...BLANK, dateFrom: vals.dateFrom, dateTo: vals.dateTo })}
          >
            Clear filters
          </button>
          <div className="gecko-flex-1" />
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={onClose} disabled={busy}>Cancel</button>
          {real && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy}
              onClick={() => onGenerate(report, vals, 'xlsx')}>
              <Icon name="download" size={13} /> Excel
            </button>
          )}
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy}
            onClick={() => onGenerate(report, vals, 'pdf')}>
            {busy ? <span className="gecko-spinner gecko-spinner-sm gecko-spinner-white" /> : <Icon name="fileText" size={13} />}
            {busy ? 'Generating…' : real ? 'Generate PDF' : 'Generate Report'}
          </button>
        </div>
      </div>
    </>
  );
}

/**
 * A report parameter that names a party. Empty is "any", which is what clearing
 * the picker goes back to, so a report can still be run across all of them.
 */
function PartyField({ label, role, value, onChange }: {
  label: string; role: PartyRole; value: string; onChange: (v: string) => void;
}) {
  return (
    <div className="gecko-form-group">
      <label className="gecko-label">{label}</label>
      <PartyPicker role={role} value={value || null} nameFirst placeholder="Any — type to search…"
        onChange={code => onChange(code ?? '')} />
    </div>
  );
}

function SelectField({ label, value, onChange, opts }: {
  label: string; value: string; onChange: (v: string) => void; opts: Opt[];
}) {
  return (
    <div className="gecko-field">
      <div className="gecko-field-label">{label}</div>
      <select className="gecko-select" value={value} onChange={e => onChange(e.target.value)}>
        {opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}

function InputField({ label, value, onChange, placeholder, mono }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean;
}) {
  return (
    <div className="gecko-field">
      <div className="gecko-field-label">{label}</div>
      <input className={`gecko-input gecko-input-sm${mono ? ' gecko-text-mono' : ''}`}
        value={value} placeholder={placeholder}
        onChange={e => onChange(e.target.value.toUpperCase())} />
    </div>
  );
}
