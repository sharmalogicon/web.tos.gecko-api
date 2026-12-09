"use client";
import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { useApi } from '@/lib/api/use-api';
import { useFacility } from '@/lib/api/facility';
import {
  MGMT_CATALOGUE_PATH, criteriaFromSearch, criteriaValueLabel, downloadManagementReport, formatMeasure, formatPct,
  isLive, requiredOf, riseIsBad, unitOf, withBranch,
  type Criteria, type MgmtCatalogue, type MgmtKpi, type MgmtMeasure, type MgmtResult, type MgmtRow,
} from '@/lib/api/management-reports';
import { ManagementCriteriaDrawer, criteriaErrorsOf, runProblem } from './ManagementCriteriaDrawer';
import { ManagementTrendChart } from './ManagementTrendChart';
import { ManagementDrillPanel, type DrillTarget } from './ManagementDrillPanel';

/** The six dwell bands of MR-S01, drawn as a histogram of the TOTAL row. */
const DWELL_BANDS: { key: string; label: string }[] = [
  { key: 'd0_3', label: '0–3' }, { key: 'd4_7', label: '4–7' }, { key: 'd8_14', label: '8–14' },
  { key: 'd15_30', label: '15–30' }, { key: 'd31_60', label: '31–60' }, { key: 'd60p', label: '60+' },
];

/**
 * ONE MANAGEMENT REPORT ON SCREEN — heading, KPIs, notes, trend, table.
 *
 * Everything is drawn from what the API answers: the measures name the
 * columns and their kinds, the KPIs name the cards, `seriesMeasures` names the
 * charts. No report is special-cased here except the dwell bands, which the
 * prompt asks for on MR-S01 alone.
 */
export function ManagementReportView({ reportKey }: { reportKey: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const { toast } = useToast();
  const { branch } = useFacility();
  const branchId = branch?.branchId ?? '';

  const catalogue = useApi<MgmtCatalogue>(MGMT_CATALOGUE_PATH);
  const report = catalogue.data?.reports.find(r => r.key === reportKey) ?? null;
  const criteria: Criteria = useMemo(() => criteriaFromSearch(new URLSearchParams(search.toString())), [search]);

  const dataPath = report && isLive(report) && branchId && Object.keys(criteria).length > 0
    ? withBranch(report.links!.data, branchId, criteria) : null;
  const result = useApi<MgmtResult>(dataPath);

  const [editing, setEditing] = useState(false);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [busy, setBusy] = useState<'pdf' | 'xlsx' | null>(null);

  // A 400 names the fields it refused: reopen the drawer with them shown.
  const refused = result.error?.status === 400 ? criteriaErrorsOf(result.error) : null;

  const download = async (format: 'pdf' | 'xlsx') => {
    if (!report) return;
    setBusy(format);
    try {
      await downloadManagementReport(report, format, branchId, criteria);
    } catch (err) {
      toast({ variant: 'danger', title: `${format.toUpperCase()} not made`, message: runProblem(err) });
    } finally {
      setBusy(null);
    }
  };

  if (catalogue.error) return <div className="gecko-mgmt-page"><ErrorBanner error={catalogue.error} /></div>;
  if (catalogue.data && !report) {
    return (
      <div className="gecko-mgmt-page">
        <BackLink />
        <div className="gecko-empty-state gecko-mgmt-empty">
          <Icon name="lock" size={28} className="gecko-empty-state-icon" />
          <div className="gecko-empty-state-title">This report is not open to you</div>
          <div className="gecko-empty-state-description">
            It is not in your catalogue. Ask your administrator to grant it in Roles &amp; Rights.
          </div>
        </div>
      </div>
    );
  }
  if (report && !isLive(report)) {
    return (
      <div className="gecko-mgmt-page">
        <BackLink />
        <div className="gecko-empty-state gecko-mgmt-empty">
          <Icon name="clock" size={28} className="gecko-empty-state-icon" />
          <div className="gecko-empty-state-title">{report.title} is coming soon</div>
          <div className="gecko-empty-state-description">{report.statusNote ?? ''}</div>
        </div>
      </div>
    );
  }

  const r = result.data;
  const ranked = !!r && r.groupBy !== 'TIME' && r.groupBy !== 'HOUR';
  const compared = !!r?.comparePeriod;
  const kindOf = (key: string): string =>
    r?.measures.find(m => m.key === key)?.kind ?? r?.kpis.find(k => k.key === key)?.kind ?? 'DECIMAL';
  const labelOf = (key: string): string =>
    r?.measures.find(m => m.key === key)?.label ?? r?.kpis.find(k => k.key === key)?.label ?? key;

  // A report that needs a compare period (MR-C02) keeps one when narrowed to a span of days.
  const keepCompare = !!report && requiredOf(report).includes('compare');
  const narrowed = (from: string, to: string) => rangeCriteria(criteria, from, to, keepCompare);

  const drillRow = (row: MgmtRow, comparePeriod = false) => {
    if (!r) return;
    if (row.kind === 'OTHERS' || row.kind === 'TOTAL') return;
    if (row.kind === 'BUCKET') {
      if (!row.from || !row.to) return;
      setDrill({ title: row.name ?? row.from.slice(0, 10), criteria: narrowed(row.from, row.to) });
      return;
    }
    if (!row.drillKey) return;
    setDrill({
      title: comparePeriod && r.comparePeriod ? `${rowName(row)} · ${r.comparePeriod.label}` : rowName(row),
      criteria: comparePeriod && r.comparePeriod
        ? narrowed(r.comparePeriod.from, r.comparePeriod.to)
        : criteria,
      groupKey: row.drillKey,
    });
  };

  return (
    <div className="gecko-mgmt-page">
      <BackLink />

      {/* 1. HEADING */}
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <div className="gecko-row gecko-row-baseline gecko-gap-3 gecko-flex-wrap">
            <h1 className="gecko-page-title">{r?.title ?? report?.title ?? 'Report'}</h1>
            {report && <span className="gecko-pill gecko-pill-neutral">{report.id}</span>}
          </div>
          {(r?.titleLocal ?? report?.titleLocal) && (
            <div className="gecko-cell-meta">{r?.titleLocal ?? report?.titleLocal}</div>
          )}
          {r && (
            <p className="gecko-page-subtitle gecko-mt-1">
              {r.branchCode ?? branch?.displayName} · <strong>{r.period.label}</strong>{' '}
              ({r.period.from} – {r.period.to}, {r.period.days} days)
              {r.comparePeriod && <> · compared with <strong>{r.comparePeriod.label}</strong> ({r.comparePeriod.from} – {r.comparePeriod.to})</>}
            </p>
          )}
          {r?.filters && Object.keys(r.filters).length > 0 && (
            <div className="gecko-mgmt-chips gecko-mt-2">
              {Object.entries(r.filters).map(([k, v]) => (
                <span key={k} className="gecko-pill gecko-pill-primary">
                  {filterLabel(catalogue.data, k)}: {criteriaValueLabel(filterOf(catalogue.data, k), v)}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="gecko-toolbar">
          <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => setEditing(true)} disabled={!report}>
            <Icon name="filter" size={13} /> Change criteria
          </button>
          {report?.links?.formats.includes('pdf') && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy !== null} onClick={() => void download('pdf')}>
              {busy === 'pdf' ? <span className="gecko-spinner gecko-spinner-sm" /> : <Icon name="fileText" size={13} />} PDF
            </button>
          )}
          {report?.links?.formats.includes('xlsx') && (
            <button className="gecko-btn gecko-btn-outline gecko-btn-sm" disabled={busy !== null} onClick={() => void download('xlsx')}>
              {busy === 'xlsx' ? <span className="gecko-spinner gecko-spinner-sm" /> : <Icon name="download" size={13} />} Excel
            </button>
          )}
        </div>
      </div>

      {Object.keys(criteria).length === 0 && report && (
        <div className="gecko-alert gecko-alert-info">
          <Icon name="info" size={16} />
          <span>Choose the criteria to run this report.</span>
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" onClick={() => setEditing(true)}>Choose</button>
        </div>
      )}

      {result.error && (
        <ErrorBanner
          error={refused ? 'Some of the criteria were refused. Change them and run again.' : runProblem(result.error)}
          action={refused
            ? <button className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={() => setEditing(true)}>Change criteria</button>
            : undefined}
        />
      )}

      {result.loading && !r && dataPath && (
        <div className="gecko-mgmt-kpis">
          {[0, 1, 2, 3].map(i => <div key={i} className="gecko-skeleton gecko-mgmt-kpi-skeleton" />)}
        </div>
      )}

      {r && (
        <>
          {/* 2. KPIs */}
          {r.kpis.length > 0 && (
            <div className="gecko-mgmt-kpis">
              {r.kpis.map(k => <KpiCard key={k.key} kpi={k} compared={compared} />)}
            </div>
          )}

          {/* 3. NOTES — under the KPIs and always open: several state a data
              limit (no payments recorded against credit invoices, yards with
              no capacity) that changes how the figures above are read. */}
          {r.notes.length > 0 && (
            <ul className="gecko-mgmt-notes">
              {r.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}

          {/* 4. CHARTS — one per measure, never two scales on one axis. */}
          {r.series.length > 0 && r.seriesMeasures.length > 0 && (
            <div className="gecko-mgmt-charts">
              {r.seriesMeasures.map(m => (
                <ManagementTrendChart key={m} series={r.series} measure={m} label={labelOf(m)} kind={kindOf(m)}
                  compared={compared} currentLabel={r.period.label} compareLabel={r.comparePeriod?.label ?? null}
                  onPick={p => setDrill({ title: p.label, criteria: narrowed(p.from, p.to) })} />
              ))}
            </div>
          )}

          {r.key === 'dwell-time' && r.total && <DwellBands total={r.total} />}

          {/* 5. TABLE */}
          <ResultTable result={r} ranked={ranked} compared={compared} onDrill={drillRow} />
        </>
      )}

      {editing && report && catalogue.data && (
        <ManagementCriteriaDrawer
          report={report}
          criteria={catalogue.data.criteria}
          initial={Object.keys(criteria).length > 0 ? criteria : undefined}
          initialErrors={refused ?? undefined}
          onClose={() => setEditing(false)}
          onShow={qs => { setEditing(false); router.replace(`/reports/management/${encodeURIComponent(report.key)}?${qs}`); }}
        />
      )}

      {drill && report && (
        <ManagementDrillPanel report={report} branchId={branchId} target={drill} onClose={() => setDrill(null)} />
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/reports/management" className="gecko-mgmt-back">
      <Icon name="arrowLeft" size={13} /> Management Reports
    </Link>
  );
}

const rowName = (row: MgmtRow) => row.name ?? row.code ?? '(not recorded)';

/**
 * The same criteria narrowed to one span of days, with nothing to compare —
 * unless the report cannot run without a compare period, when it compares the
 * span with the one before it.
 */
function rangeCriteria(c: Criteria, from: string, to: string, keepCompare = false): Criteria {
  const next: Criteria = {
    ...c, period: 'RANGE', dateFrom: from.slice(0, 10), dateTo: to.slice(0, 10), compare: keepCompare ? 'PREVIOUS' : 'NONE',
  };
  for (const k of ['preset', 'year', 'month', 'quarter', 'half', 'compareFrom', 'compareTo']) delete next[k];
  return next;
}

const filterOf = (cat: MgmtCatalogue | null, param: string) =>
  cat?.criteria.filters.find(f => f.param === param || f.key === param);

const filterLabel = (cat: MgmtCatalogue | null, param: string): string => filterOf(cat, param)?.label ?? param;

function KpiCard({ kpi, compared }: { kpi: MgmtKpi; compared: boolean }) {
  const pct = kpi.changePct;
  const up = (pct ?? 0) > 0;
  const good = riseIsBad(kpi.key) ? !up : up;
  return (
    <div className="gecko-stat-card gecko-mgmt-kpi">
      <div className="gecko-stat-label">{kpi.label}{unitOf(kpi.kind)}</div>
      <div className="gecko-stat-value">{formatMeasure(kpi.value, kpi.kind)}</div>
      {compared && (
        <div className="gecko-row gecko-gap-2 gecko-mgmt-kpi-compare">
          <span className="gecko-cell-meta">vs {formatMeasure(kpi.compare, kpi.kind)}</span>
          {pct === null || pct === undefined || pct === 0
            ? <span className="gecko-cell-meta">{pct === 0 ? '0.0 %' : '–'}</span>
            : (
              <span className={good ? 'gecko-stat-trend-up' : 'gecko-stat-trend-down'}>
                <Icon name={up ? 'arrowUp' : 'arrowDown'} size={12} /> {formatPct(pct)}
              </span>
            )}
        </div>
      )}
    </div>
  );
}

type SortKey = { key: string; dir: 1 | -1 } | null;

/**
 * ONE COLUMN PER MEASURE, NOT THREE — so the table fits the page.
 *
 * Compared, each measure's cell carries the current figure with the compare
 * value and the % change stacked under it, rather than Now / Compare / Change
 * as three columns: Throughput alone was 28 columns wide and the page scrolled
 * sideways (owner, 2026-12-09). The code sits under the name and the
 * cumulative share under the share, for the same reason.
 *
 * OTHERS is italic and does not drill; TOTAL is bold and shaded. Sorting
 * reorders the ITEM rows only — OTHERS and TOTAL stay at the foot. Clicking
 * the compare line of a ranked row drills into the compare period.
 */
function ResultTable({ result: r, ranked, compared, onDrill }: {
  result: MgmtResult; ranked: boolean; compared: boolean; onDrill: (row: MgmtRow, comparePeriod?: boolean) => void;
}) {
  const [sort, setSort] = useState<SortKey>(null);
  const items = r.rows.filter(x => x.kind === 'ITEM' || x.kind === 'BUCKET');
  const others = r.rows.filter(x => x.kind === 'OTHERS');
  const sorted = useMemo(() => {
    if (!sort) return items;
    const val = (row: MgmtRow): number | string => {
      if (sort.key === 'rank') return row.rank ?? Number.MAX_SAFE_INTEGER;
      if (sort.key === 'name') return (row.name ?? row.code ?? '').toLowerCase();
      if (sort.key === 'share') return row.share ?? -Infinity;
      return row.values[sort.key] ?? -Infinity;
    };
    return [...items].sort((a, b) => {
      const x = val(a); const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [items, sort]);

  const toggle = (key: string) =>
    setSort(s => s?.key === key ? (s.dir === -1 ? { key, dir: 1 } : null) : { key, dir: -1 });
  const arrow = (key: string) => sort?.key === key ? (sort.dir === -1 ? ' ▼' : ' ▲') : '';
  const isBucket = r.groupBy === 'TIME' || r.groupBy === 'HOUR';

  const cell = (row: MgmtRow, m: MgmtMeasure) => {
    const drillsCompare = row.kind === 'ITEM' && !!row.drillKey;
    const pct = row.changePct?.[m.key];
    return (
      <td key={m.key} className="gecko-num">
        <div>{formatMeasure(row.values[m.key], m.kind)}</div>
        {compared && (
          <div className={`gecko-mgmt-cell-compare${drillsCompare ? ' gecko-mgmt-row-drill' : ''}`}
            onClick={drillsCompare ? e => { e.stopPropagation(); onDrill(row, true); } : undefined}
            title={drillsCompare ? 'Show what is behind this figure in the compare period' : 'Compare period'}>
            {formatMeasure(row.compare?.[m.key], m.kind)}
            {' · '}
            <span className={pctClass(m.key, pct)}>{formatPct(pct)}</span>
          </div>
        )}
      </td>
    );
  };

  const line = (row: MgmtRow, i: number) => {
    const drills = row.kind === 'ITEM' ? !!row.drillKey : row.kind === 'BUCKET' && !!row.from && !!row.to;
    const cls = row.kind === 'TOTAL' ? 'gecko-mgmt-row-total' : row.kind === 'OTHERS' ? 'gecko-mgmt-row-others' : drills ? 'gecko-mgmt-row-drill' : '';
    const code = row.code === '__NONE__' ? null : row.code;
    return (
      <tr key={`${row.kind}-${row.code ?? row.from ?? i}`} className={cls}
        onClick={drills ? () => onDrill(row) : undefined}
        title={drills ? 'Show what is behind this row' : undefined}>
        {ranked && (
          <td className="gecko-num">
            {row.rank ?? ''}
            {compared && row.kind === 'ITEM' && <RankShift rank={row.rank} previous={row.previousRank} />}
          </td>
        )}
        <td className="gecko-mgmt-name">
          {isBucket && row.kind === 'BUCKET' ? (row.name ?? row.from?.slice(0, 10)) : rowName(row)}
          {row.nameLocal && <div className="gecko-cell-meta">{row.nameLocal}</div>}
          {!isBucket && code && code !== row.name && <div className="gecko-cell-meta gecko-text-mono">{code}</div>}
        </td>
        {r.measures.map(m => cell(row, m))}
        {ranked && (
          <td className="gecko-num">
            <div>{row.share == null ? '–' : `${row.share.toFixed(1)} %`}</div>
            {row.cumulativeShare != null && <div className="gecko-mgmt-cell-compare">cum. {row.cumulativeShare.toFixed(1)} %</div>}
          </td>
        )}
      </tr>
    );
  };

  return (
    <div className="gecko-table-wrapper gecko-mgmt-table">
      {compared && (
        <div className="gecko-cell-meta gecko-mgmt-table-key">
          Each figure: this period, with the compare period and the change beneath it.
        </div>
      )}
      <table className="gecko-table gecko-table-compact">
        <thead>
          <tr>
            {ranked && <th className="gecko-num gecko-mgmt-sortable" onClick={() => toggle('rank')}>Rank{arrow('rank')}</th>}
            <th className="gecko-mgmt-sortable" onClick={() => toggle('name')}>
              {isBucket ? (r.groupBy === 'HOUR' ? 'Hour' : 'Period') : 'Name'}{arrow('name')}
            </th>
            {r.measures.map(m => (
              <th key={m.key} className="gecko-num gecko-mgmt-sortable" onClick={() => toggle(m.key)}>
                {m.label}{unitOf(m.kind)}{arrow(m.key)}
              </th>
            ))}
            {ranked && <th className="gecko-num gecko-mgmt-sortable" onClick={() => toggle('share')}>Share{arrow('share')}</th>}
          </tr>
        </thead>
        <tbody>
          {sorted.map(line)}
          {others.map(line)}
          {r.total && line(r.total, -1)}
          {items.length === 0 && (
            <tr><td colSpan={99} className="gecko-cell-meta gecko-mgmt-none">Nothing in this period.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function pctClass(key: string, v: number | null | undefined): string {
  if (v === null || v === undefined || v === 0) return 'gecko-cell-meta';
  const good = riseIsBad(key) ? v < 0 : v > 0;
  return good ? 'gecko-mgmt-good' : 'gecko-mgmt-bad';
}

function RankShift({ rank, previous }: { rank?: number | null; previous?: number | null }) {
  if (!rank) return null;
  if (!previous) return <span className="gecko-mgmt-rank-new" title="Not ranked in the compare period"> new</span>;
  if (previous === rank) return null;
  const up = previous > rank;
  return (
    <span className={up ? 'gecko-mgmt-good' : 'gecko-mgmt-bad'} title={`Was ${previous}`}>
      {' '}{up ? '▲' : '▼'}{Math.abs(previous - rank)}
    </span>
  );
}

/** MR-S01's six day bands of the TOTAL row, as a horizontal histogram. */
function DwellBands({ total }: { total: MgmtRow }) {
  const counts = DWELL_BANDS.map(b => ({ ...b, n: total.values[b.key] ?? 0 }));
  const all = counts.reduce((s, b) => s + b.n, 0);
  const max = Math.max(1, ...counts.map(b => b.n));
  return (
    <div className="gecko-card gecko-card-padded gecko-mgmt-bands">
      <div className="gecko-card-title">How long the boxes stayed (days)</div>
      {counts.map(b => (
        <div key={b.key} className="gecko-mgmt-band">
          <span className="gecko-mgmt-band-label">{b.label}</span>
          <span className="gecko-mgmt-band-track">
            {/* The bar's length is the data — the one inline style a chart needs. */}
            <span className="gecko-mgmt-band-bar" style={{ width: `${(b.n / max) * 100}%` }} />
          </span>
          <span className="gecko-num gecko-mgmt-band-value">
            {formatMeasure(b.n, 'COUNT')}
            <span className="gecko-cell-meta"> · {all ? ((b.n / all) * 100).toFixed(1) : '0.0'} %</span>
          </span>
        </div>
      ))}
    </div>
  );
}
