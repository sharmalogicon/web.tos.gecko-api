"use client";
import React, { useState } from 'react';
import { Icon, hasIcon } from '@/components/ui/Icon';
import { DateField } from '@/components/ui/DateField';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { PartyPicker } from '@/components/ui/PartyPicker';
import { useToast } from '@/components/ui/Toast';
import type { PartyRole } from '@/lib/api/parties';
import { useApi } from '@/lib/api/use-api';
import { useFacility } from '@/lib/api/facility';
import { ApiError } from '@/lib/api/problem';
import {
  criteriaQuery, defaultCriteria, downloadManagementReport, requiredOf,
  type CodeLabel, type Criteria, type MgmtCriteriaCatalogue, type MgmtFilter, type MgmtReport,
} from '@/lib/api/management-reports';

/** A 400's field messages, keyed by query parameter name. */
export type CriteriaErrors = Record<string, string>;

/** The API's `errors` keyed the way this drawer names its fields (case aside). */
export function criteriaErrorsOf(err: ApiError | null): CriteriaErrors {
  const out: CriteriaErrors = {};
  for (const [k, msgs] of Object.entries(err?.fieldErrors ?? {})) {
    const key = k.charAt(0).toLowerCase() + k.slice(1);
    if (msgs?.length) out[key] = msgs.join(' ');
  }
  return out;
}

/** What to tell the user about a refused run, by status. */
export function runProblem(err: unknown): string {
  const e = err instanceof ApiError ? err : null;
  if (e?.status === 403) return 'You may not run this report for this depot.';
  if (e?.status === 404) return 'Unknown depot.';
  return e?.detail ?? e?.title ?? 'The report could not be run.';
}

const PERIOD_FIELDS = ['dateFrom', 'dateTo', 'year', 'month', 'quarter', 'half'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const labelOf = (o: CodeLabel) => o.label ?? o.code;
const dayCount = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

/**
 * ONE DRAWER FOR EVERY MANAGEMENT REPORT.
 *
 * Nothing here is written per report. The fields come from the catalogue's
 * `criteria`, and a field is drawn only when its key is in `report.params`
 * (or, for bucket / top N / service standard, when `report.options` says the
 * report takes it). A report the API turns LIVE tomorrow opens here as it is.
 *
 * The values are the query string: keys are the API's parameter names, so
 * what this hands back is the URL of the report screen as well as the data,
 * drill and document requests.
 */
export function ManagementCriteriaDrawer({ report, criteria: cat, initial, initialErrors, onClose, onShow }: {
  report: MgmtReport;
  criteria: MgmtCriteriaCatalogue;
  /** The criteria of the view being changed; absent for a fresh run. */
  initial?: Criteria;
  /** Field messages from a 400 the report screen got. */
  initialErrors?: CriteriaErrors;
  onClose: () => void;
  onShow: (query: string) => void;
}) {
  const { toast } = useToast();
  const { branch } = useFacility();
  const branchId = branch?.branchId ?? '';
  const [c, setC] = useState<Criteria>(() => initial ?? defaultCriteria(report, cat));
  const [errors, setErrors] = useState<CriteriaErrors>(initialErrors ?? {});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<'pdf' | 'xlsx' | null>(null);

  const o = report.options ?? {};
  const takes = (k: string) => report.params.includes(k);
  const required = requiredOf(report);
  const compareRequired = required.includes('compare');
  const set = (k: string, v: string) => {
    setC(prev => {
      const next = { ...prev };
      if (v === '') delete next[k]; else next[k] = v;
      return next;
    });
    setErrors(prev => { const n = { ...prev }; delete n[k]; return n; });
  };

  // ── period: a preset chip OR a period type with its own fields ──
  const pickPreset = (code: string) => setC(prev => {
    const next: Criteria = { ...prev, preset: code };
    delete next.period;
    for (const f of PERIOD_FIELDS) delete next[f];
    return next;
  });
  const pickPeriod = (code: string) => setC(prev => {
    const next: Criteria = { ...prev, period: code };
    delete next.preset;
    for (const f of PERIOD_FIELDS) delete next[f];
    const now = new Date();
    if (code !== 'RANGE' && code !== 'YTD') next.year = String(now.getFullYear());
    if (code === 'MONTH') next.month = String(now.getMonth() + 1);
    if (code === 'QUARTER') next.quarter = String(Math.floor(now.getMonth() / 3) + 1);
    if (code === 'HALF') next.half = now.getMonth() < 6 ? '1' : '2';
    return next;
  });

  const groupBy = c.groupBy ?? o.defaultGroupBy ?? '';
  const ranked = groupBy !== 'TIME' && groupBy !== 'HOUR';

  /** What can be said before the API is asked. */
  const check = (): CriteriaErrors => {
    const e: CriteriaErrors = {};
    if (!c.preset && c.period === 'RANGE') {
      if (!c.dateFrom) e.dateFrom = 'Choose the first day.';
      if (!c.dateTo) e.dateTo = 'Choose the last day.';
      if (c.dateFrom && c.dateTo) {
        const days = dayCount(c.dateFrom, c.dateTo);
        if (days < 1) e.dateTo = 'The last day is before the first.';
        else if (days > cat.maxDays) e.dateTo = `At most ${cat.maxDays} days.`;
      }
    }
    if (c.compare === 'CUSTOM') {
      if (!c.compareFrom) e.compareFrom = 'Choose the first day to compare with.';
      if (!c.compareTo) e.compareTo = 'Choose the last day to compare with.';
    }
    for (const k of required) {
      if (k === 'compare') {
        if (!c.compare || c.compare === 'NONE') e.compare = 'This report compares two periods: choose what to compare with.';
      } else if (!c[k]) {
        e[k] = k === 'customerCode' ? 'Choose the customer: this report is one customer’s.' : 'Required for this report.';
      }
    }
    if (c.minDays) {
      const n = Number(c.minDays);
      if (!Number.isInteger(n) || n < 0 || n > 3650) e.minDays = 'Between 0 and 3650 days.';
    }
    if (c.standardMinutes) {
      const n = Number(c.standardMinutes);
      if (!Number.isInteger(n) || n < 1 || n > 1440) e.standardMinutes = 'Between 1 and 1440 minutes.';
    }
    return e;
  };

  /** Only the fields this report takes leave the drawer. */
  const effective = (): Criteria => {
    const out: Criteria = { ...c };
    if (out.compare !== 'CUSTOM') { delete out.compareFrom; delete out.compareTo; }
    if (!ranked) { delete out.rankBy; delete out.topN; }
    return out;
  };

  const show = () => {
    const e = check();
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    onShow(criteriaQuery(effective()));
  };

  const download = async (format: 'pdf' | 'xlsx') => {
    const e = check();
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    setBusy(format);
    setProblem(null);
    try {
      await downloadManagementReport(report, format, branchId, effective());
      toast({ variant: 'success', title: `${report.title} ready`, message: `Downloaded as ${format.toUpperCase()}.` });
    } catch (err) {
      const fields = criteriaErrorsOf(err instanceof ApiError ? err : null);
      setErrors(fields);
      setProblem(Object.keys(fields).length > 0 ? 'Some of the criteria were refused.' : runProblem(err));
    } finally {
      setBusy(null);
    }
  };

  const err = (k: string) => errors[k] ? <span className="gecko-field-error">{errors[k]}</span> : null;
  const formats = report.links?.formats ?? [];

  return (
    <>
      <div onClick={busy ? undefined : onClose} className="gecko-report-drawer-scrim" />
      <div className="gecko-report-drawer" role="dialog" aria-label={`${report.title} criteria`}>
        <div className="gecko-row gecko-row-start gecko-report-drawer-head">
          <Icon name={hasIcon(report.icon) ? report.icon : 'report'} size={18} className="gecko-mgmt-drawer-icon" />
          <div className="gecko-flex-1">
            <div className="gecko-report-drawer-title">{report.title}</div>
            {report.titleLocal && <div className="gecko-cell-meta">{report.titleLocal}</div>}
            <div className="gecko-eyebrow gecko-mt-1">{report.id} · {report.group}</div>
          </div>
          <button onClick={onClose} disabled={busy !== null} className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon"
            aria-label="Close">
            <Icon name="x" size={14} />
          </button>
        </div>

        <ErrorBanner error={problem} className="gecko-report-drawer-problem" />

        <div className="gecko-grid-2 gecko-report-drawer-body">
          <div className="gecko-field gecko-field-span-2">
            <div className="gecko-field-label">Depot</div>
            <div className="gecko-mgmt-static">{branch?.displayName ?? '—'}</div>
          </div>

          {/* PERIOD — a preset wins over a period type. */}
          <div className="gecko-field gecko-field-span-2">
            <div className="gecko-field-label">Period</div>
            <div className="gecko-mgmt-chips">
              {cat.presets.map(p => (
                <button key={p.code} type="button" onClick={() => pickPreset(p.code)}
                  className={`gecko-mgmt-chip${c.preset === p.code ? ' gecko-mgmt-chip-on' : ''}`}>
                  {labelOf(p)}
                </button>
              ))}
            </div>
            {err('preset')}
          </div>
          <div className="gecko-field gecko-field-span-2">
            <div className="gecko-field-label">Or a period of your own</div>
            <select className="gecko-select" value={c.preset ? '' : (c.period ?? '')}
              onChange={e => e.target.value ? pickPeriod(e.target.value) : pickPreset('LAST_MONTH')}>
              <option value="">— use the preset above —</option>
              {cat.periodTypes.map(p => <option key={p.code} value={p.code}>{labelOf(p)}</option>)}
            </select>
            {err('period')}
          </div>
          {!c.preset && c.period === 'RANGE' && (
            <div className="gecko-field gecko-field-span-2">
              <div className="gecko-field-label">From – to <span className="gecko-cell-meta">· at most {cat.maxDays} days</span></div>
              <div className="gecko-report-pair">
                <div><DateField value={c.dateFrom ?? ''} onChange={v => set('dateFrom', v)} />{err('dateFrom')}</div>
                <div><DateField value={c.dateTo ?? ''} onChange={v => set('dateTo', v)} />{err('dateTo')}</div>
              </div>
            </div>
          )}
          {!c.preset && c.period && c.period !== 'RANGE' && c.period !== 'YTD' && (
            <div className="gecko-field gecko-field-span-2">
              <div className="gecko-field-label">Which one</div>
              <div className="gecko-report-pair">
                <div>
                  <input type="number" min={2000} max={2100} className="gecko-input gecko-input-sm" aria-label="Year"
                    value={c.year ?? ''} onChange={e => set('year', e.target.value)} />
                  {err('year')}
                </div>
                {c.period === 'MONTH' && (
                  <div>
                    <select className="gecko-select" aria-label="Month" value={c.month ?? ''} onChange={e => set('month', e.target.value)}>
                      {MONTHS.map((m, i) => <option key={m} value={String(i + 1)}>{m}</option>)}
                    </select>
                    {err('month')}
                  </div>
                )}
                {c.period === 'QUARTER' && (
                  <div>
                    <select className="gecko-select" aria-label="Quarter" value={c.quarter ?? ''} onChange={e => set('quarter', e.target.value)}>
                      {[1, 2, 3, 4].map(q => <option key={q} value={String(q)}>Q{q}</option>)}
                    </select>
                    {err('quarter')}
                  </div>
                )}
                {c.period === 'HALF' && (
                  <div>
                    <select className="gecko-select" aria-label="Half" value={c.half ?? ''} onChange={e => set('half', e.target.value)}>
                      <option value="1">First half (Jan–Jun)</option>
                      <option value="2">Second half (Jul–Dec)</option>
                    </select>
                    {err('half')}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* COMPARE */}
          <div className="gecko-field gecko-field-span-2">
            <div className="gecko-field-label">
              Compare with{compareRequired && <span className="gecko-mgmt-required"> *</span>}
            </div>
            {/* A report that needs a compare period does not offer "none". */}
            <select className="gecko-select" value={c.compare ?? 'PREVIOUS'} onChange={e => set('compare', e.target.value)}>
              {cat.compareModes.filter(m => !(compareRequired && m.code === 'NONE'))
                .map(m => <option key={m.code} value={m.code}>{labelOf(m)}</option>)}
            </select>
            {err('compare')}
          </div>
          {c.compare === 'CUSTOM' && (
            <div className="gecko-field gecko-field-span-2">
              <div className="gecko-field-label">Compare from – to</div>
              <div className="gecko-report-pair">
                <div><DateField value={c.compareFrom ?? ''} onChange={v => set('compareFrom', v)} />{err('compareFrom')}</div>
                <div><DateField value={c.compareTo ?? ''} onChange={v => set('compareTo', v)} />{err('compareTo')}</div>
              </div>
            </div>
          )}

          {o.buckets && (
            <div className="gecko-field">
              <div className="gecko-field-label">Bucket</div>
              <select className="gecko-select" value={c.bucket ?? ''} onChange={e => set('bucket', e.target.value)}>
                <option value="">Auto</option>
                {cat.buckets.map(b => <option key={b.code} value={b.code}>{labelOf(b)}</option>)}
              </select>
              {err('bucket')}
            </div>
          )}
          {o.groupBy && o.groupBy.length > 1 && (
            <div className="gecko-field">
              <div className="gecko-field-label">Group by</div>
              <select className="gecko-select" value={groupBy} onChange={e => set('groupBy', e.target.value)}>
                {o.groupBy.map(g => <option key={g.code} value={g.code}>{labelOf(g)}</option>)}
              </select>
              {err('groupBy')}
            </div>
          )}
          {ranked && o.rankBy && o.rankBy.length > 0 && (
            <div className="gecko-field">
              <div className="gecko-field-label">Rank by</div>
              <select className="gecko-select" value={c.rankBy ?? o.defaultRankBy ?? ''} onChange={e => set('rankBy', e.target.value)}>
                {o.rankBy.map(r => <option key={r.code} value={r.code}>{labelOf(r)}</option>)}
              </select>
              {err('rankBy')}
            </div>
          )}
          {ranked && o.topN && (
            <div className="gecko-field">
              <div className="gecko-field-label">Top</div>
              <select className="gecko-select" value={c.topN ?? String(cat.defaultTopN)} onChange={e => set('topN', e.target.value)}>
                {cat.topN.map(n => <option key={n} value={String(n)}>{n === 0 ? 'All' : n}</option>)}
              </select>
              {err('topN')}
            </div>
          )}

          {cat.filters.filter(f => f.key !== 'standardMinutes' && takes(f.key)).map(f => (
            <FilterField key={f.key} filter={f} value={c[f.param] ?? ''} onChange={v => set(f.param, v)}
              error={errors[f.param]} required={required.includes(f.key) || required.includes(f.param)} />
          ))}

          {o.standardMinutes && (
            <div className="gecko-field">
              <div className="gecko-field-label">Service standard (minutes)</div>
              <input type="number" min={1} max={1440} placeholder="60" className="gecko-input gecko-input-sm"
                value={c.standardMinutes ?? ''} onChange={e => set('standardMinutes', e.target.value)} />
              {err('standardMinutes')}
            </div>
          )}
        </div>

        <div className="gecko-row gecko-report-drawer-foot">
          <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={busy !== null}
            onClick={() => { setC(defaultCriteria(report, cat)); setErrors({}); setProblem(null); }}>
            Reset
          </button>
          <div className="gecko-flex-1" />
          {formats.includes('pdf') && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy !== null} onClick={() => void download('pdf')}>
              {busy === 'pdf' ? <span className="gecko-spinner gecko-spinner-sm" /> : <Icon name="fileText" size={13} />} PDF
            </button>
          )}
          {formats.includes('xlsx') && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy !== null} onClick={() => void download('xlsx')}>
              {busy === 'xlsx' ? <span className="gecko-spinner gecko-spinner-sm" /> : <Icon name="download" size={13} />} Excel
            </button>
          )}
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy !== null} onClick={show}>
            <Icon name="activity" size={13} /> Show
          </button>
        </div>
      </div>
    </>
  );
}

/**
 * Fields the catalogue cannot describe by its shape alone: it sends no type,
 * and a field with neither a lookup nor options would otherwise be a bare
 * text box. Keyed by the catalogue's `key` (addendum 2026-12-09, section 1).
 */
const FIELD_KIND: Record<string, 'date' | 'days' | 'code'> = {
  asOf: 'date',
  minDays: 'days',
  chargeGroup: 'code',
};

/** Fields whose blank is a default, not "any": say which default. */
const BLANK_IS_FIRST_OPTION = new Set(['basis']);

/** A yes / no field: its options are exactly false and true. */
const isToggle = (f: MgmtFilter) =>
  f.options?.length === 2 && f.options.some(op => op.code === 'true') && f.options.some(op => op.code === 'false');

/**
 * One filter from the catalogue: a party search, a master-data list, a fixed
 * list, a yes / no switch, a date, a number of days or a free value. Empty is
 * the report's default and is not sent.
 */
function FilterField({ filter, value, onChange, error, required }: {
  filter: MgmtFilter; value: string; onChange: (v: string) => void; error?: string; required?: boolean;
}) {
  const role = partyRoleOf(filter.lookup);
  const kind = FIELD_KIND[filter.key];
  const blank = BLANK_IS_FIRST_OPTION.has(filter.key) && filter.options?.length
    ? `${labelOf(filter.options[0])} (default)`
    : 'Any';

  let control: React.ReactNode;
  if (role) {
    control = (
      <PartyPicker role={role} value={value || null} nameFirst
        placeholder={required ? 'Type to search…' : 'Any — type to search…'}
        onChange={code => onChange(code ?? '')} />
    );
  } else if (isToggle(filter)) {
    // Off is the default and is not sent; on sends "true".
    const on = filter.options!.find(op => op.code === 'true')!;
    control = (
      <div className="gecko-row gecko-gap-2 gecko-mgmt-toggle">
        <label className="gecko-toggle gecko-flex-shrink-0">
          <input type="checkbox" aria-label={`${filter.label}: ${labelOf(on)}`}
            checked={value === 'true'} onChange={e => onChange(e.target.checked ? 'true' : '')} />
          <span className="gecko-toggle-track"><span className="gecko-toggle-thumb" /></span>
        </label>
        <span>{labelOf(on)}</span>
      </div>
    );
  } else if (filter.options?.length) {
    control = (
      <select className="gecko-select" value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{blank}</option>
        {filter.options.map(op => <option key={op.code} value={op.code}>{labelOf(op)}</option>)}
      </select>
    );
  } else if (filter.lookup) {
    control = <LookupSelect path={filter.lookup} value={value} onChange={onChange} />;
  } else if (kind === 'date') {
    control = <DateField value={value} onChange={onChange} placeholder="The period’s last day" />;
  } else if (kind === 'days') {
    control = (
      <input type="number" min={0} max={3650} step={1} placeholder="Report default" className="gecko-input gecko-input-sm"
        value={value} onChange={e => onChange(e.target.value)} />
    );
  } else if (kind === 'code') {
    control = (
      <input className="gecko-input gecko-input-sm gecko-text-mono" placeholder="e.g. STORAGE, LIFT, GATE"
        value={value} onChange={e => onChange(e.target.value.toUpperCase().trim())} />
    );
  } else {
    control = <input className="gecko-input gecko-input-sm" value={value} onChange={e => onChange(e.target.value)} />;
  }

  return (
    <div className="gecko-field">
      <div className="gecko-field-label">
        {filter.label}{required && <span className="gecko-mgmt-required"> *</span>}
      </div>
      {control}
      {error && <span className="gecko-field-error">{error}</span>}
    </div>
  );
}

/** `/api/master/parties?role=HAULIER` → HAULIER: those get the party search. */
function partyRoleOf(lookup: string | null | undefined): PartyRole | null {
  if (!lookup || !lookup.startsWith('/api/master/parties')) return null;
  const role = new URLSearchParams(lookup.split('?')[1] ?? '').get('role');
  return (role as PartyRole | null) ?? null;
}

type LookupItem = Record<string, unknown>;
const CODE_KEYS = ['code', 'orderTypeCode', 'typeCode', 'equipmentTypeCode', 'partyCode'];
const LABEL_KEYS = ['label', 'descriptionEn', 'nameEn', 'name', 'description'];
const firstOf = (it: LookupItem, keys: string[]) => {
  for (const k of keys) if (typeof it[k] === 'string' && it[k]) return it[k] as string;
  return null;
};

/** A master-data list the catalogue names, paged or bare, read for code and label. */
function LookupSelect({ path, value, onChange }: { path: string; value: string; onChange: (v: string) => void }) {
  const list = useApi<LookupItem[] | { items: LookupItem[] }>(path);
  const items = Array.isArray(list.data) ? list.data : list.data?.items ?? [];
  const opts = items
    .filter(it => it.isActive !== false)
    .map(it => ({ code: firstOf(it, CODE_KEYS), label: firstOf(it, LABEL_KEYS) }))
    .filter((x): x is { code: string; label: string | null } => !!x.code);
  return (
    <select className="gecko-select" value={value} onChange={e => onChange(e.target.value)} disabled={list.loading && !list.data}>
      <option value="">Any</option>
      {opts.map(x => <option key={x.code} value={x.code}>{x.label ? `${x.code} — ${x.label}` : x.code}</option>)}
    </select>
  );
}
