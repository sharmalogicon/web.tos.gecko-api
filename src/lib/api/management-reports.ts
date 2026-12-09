/**
 * MANAGEMENT REPORTS — the catalogue and the runs, all from the API
 * (docs/UI_PROMPT_MANAGEMENT_REPORTS_2026-12-09.md).
 *
 *   GET /api/tos/reports/management/catalogue     what this user may run, filtered by the server
 *   GET {links.data}?criteria                      one report: KPIs, rows, series, notes
 *   GET {links.rows}?criteria&groupKey=…           the moves / visits / stays behind a row
 *   GET {links.document}.{pdf|xlsx}?criteria       the printed version, rendered by the API
 *
 * UNLIKE OPERATIONAL AND ACCOUNTS, NOTHING HERE IS A STATIC LIST. The cards,
 * their sections, which fields a report takes and what it measures all come
 * from the catalogue, so a report the API switches from COMING_SOON to LIVE
 * appears without a UI change. Do not copy the catalogue into the UI.
 */
import { apiDownload, saveBlob } from './client';

export const MGMT_CATALOGUE_PATH = '/api/tos/reports/management/catalogue';

/** The permission family behind the menu entry: one code per report. */
export const MGMT_PERMISSION_PREFIX = 'tos.report.mgmt.';

export interface CodeLabel { code: string; label?: string | null }

export interface MgmtFilter {
  key: string;
  /** The query parameter it is sent as. */
  param: string;
  label: string;
  /** A master-data endpoint to pick from, or null. */
  lookup?: string | null;
  /** A fixed list to pick from, or null. Neither: a free number box. */
  options?: CodeLabel[] | null;
}

export interface MgmtCriteriaCatalogue {
  periodTypes: CodeLabel[];
  presets: CodeLabel[];
  compareModes: CodeLabel[];
  buckets: CodeLabel[];
  /** 0 means All. */
  topN: number[];
  defaultTopN: number;
  maxDays: number;
  filters: MgmtFilter[];
}

export interface MgmtSection {
  code: string;
  title: string;
  titleLocal?: string | null;
  sortOrder: number;
  reports: number;
}

export interface MgmtReportOptions {
  groupBy?: CodeLabel[] | null;
  defaultGroupBy?: string | null;
  rankBy?: CodeLabel[] | null;
  defaultRankBy?: string | null;
  topN?: boolean;
  buckets?: boolean;
  standardMinutes?: boolean;
}

export interface MgmtReportLinks {
  data: string;
  rows: string;
  document: string;
  formats: string[];
}

export interface MgmtReport {
  /** MR-V02 — the owner reads the proposal by these. */
  id: string;
  /** The route segment: /reports/management/{key}. */
  key: string;
  title: string;
  titleLocal?: string | null;
  description: string;
  group: string;
  groupCode: string;
  groupOrder: number;
  sortOrder: number;
  icon: string;
  status: 'LIVE' | 'COMING_SOON' | string;
  statusNote?: string | null;
  phase?: number | null;
  feasibility?: string | null;
  permission: string;
  params: string[];
  /** Null on a COMING_SOON report. */
  options: MgmtReportOptions | null;
  /** Null on a COMING_SOON report. */
  links: MgmtReportLinks | null;
  /**
   * Criteria the report cannot run without. The catalogue does not send this
   * yet; when it does it wins over REQUIRED_BY_ID below.
   */
  required?: string[] | null;
}

export interface MgmtCatalogue {
  criteria: MgmtCriteriaCatalogue;
  sections: MgmtSection[];
  /** Already in page order: groupOrder, then sortOrder. */
  reports: MgmtReport[];
}

export const isLive = (r: MgmtReport) => r.status === 'LIVE' && !!r.links;

/**
 * WHAT A REPORT CANNOT RUN WITHOUT (addendum 2026-12-09, section 2).
 *
 * MR-C01 is one customer's scorecard: no customer, 400 on `customerCode`.
 * MR-C02 sorts customers into new / lost / changing against the compare
 * period: no compare, 400 on `compare`. The API still decides; this only lets
 * the drawer say so before it asks.
 */
const REQUIRED_BY_ID: Record<string, string[]> = {
  'MR-C01': ['customerCode'],
  'MR-C02': ['compare'],
};
export const requiredOf = (r: MgmtReport): string[] => r.required ?? REQUIRED_BY_ID[r.id] ?? [];

// ── one run ─────────────────────────────────────────────────────────────────

export type MeasureKind =
  | 'COUNT' | 'TEU' | 'DECIMAL' | 'MINUTES' | 'DAYS' | 'PERCENT' | 'HOUR' | 'MONEY' | 'HOURS' | 'DATE' | string;

export interface MgmtMeasure { key: string; label: string; kind: MeasureKind }

export interface MgmtKpi {
  key: string;
  label: string;
  kind: MeasureKind;
  value: number | null;
  compare?: number | null;
  change?: number | null;
  /** Null: there was nothing to compare with. */
  changePct?: number | null;
}

export type Values = Record<string, number | null>;

export interface MgmtRow {
  kind: 'ITEM' | 'OTHERS' | 'TOTAL' | 'BUCKET' | string;
  rank?: number | null;
  previousRank?: number | null;
  code?: string | null;
  name?: string | null;
  nameLocal?: string | null;
  /** What to send as `groupKey`. `__NONE__` means "(not recorded)"; it is sent as it is. */
  drillKey?: string | null;
  from?: string | null;
  to?: string | null;
  values: Values;
  compare?: Values | null;
  change?: Values | null;
  changePct?: Values | null;
  share?: number | null;
  cumulativeShare?: number | null;
}

export interface MgmtPeriod { from: string; to: string; label: string; days: number }

export interface MgmtSeriesPoint {
  index: number;
  label: string;
  from: string;
  to: string;
  values: Values;
  compareLabel?: string | null;
  compareFrom?: string | null;
  compareTo?: string | null;
  compare?: Values | null;
}

export interface MgmtResult {
  reportId: string;
  key: string;
  title: string;
  titleLocal?: string | null;
  branchId: string;
  branchCode?: string | null;
  period: MgmtPeriod;
  comparePeriod: MgmtPeriod | null;
  compareMode: string;
  groupBy: string;
  rankBy?: string | null;
  topN?: number | null;
  bucket?: string | null;
  filters?: Record<string, string> | null;
  measures: MgmtMeasure[];
  kpis: MgmtKpi[];
  rows: MgmtRow[];
  total: MgmtRow | null;
  seriesMeasures: string[];
  series: MgmtSeriesPoint[];
  notes: string[];
}

export interface MgmtDrillColumn { key: string; label: string; kind: string }

export interface MgmtDrillLink {
  type: 'EIR' | 'TRUCK_VISIT' | 'BOOKING' | 'RECEIPT' | 'INVOICE' | 'CONTAINER_VISIT' | string;
  id: string;
}

export interface MgmtDrill {
  reportId: string;
  kind: 'MOVE' | 'VISIT' | 'STAY' | string;
  columns: MgmtDrillColumn[];
  rows: (Record<string, unknown> & { link?: MgmtDrillLink | null; bookingId?: string | null })[];
  total: number;
  page: number;
  pageSize: number;
}

// ── criteria ────────────────────────────────────────────────────────────────

/**
 * THE CRITERIA ARE THE QUERY STRING, AND NOTHING ELSE.
 *
 * Keys are the API's parameter names (preset, period, dateFrom, compare,
 * groupBy, lineCode …), so the same bag is the URL of the report screen, the
 * data request, the drill request and the PDF request. `branchId` is NOT in
 * it: it is the depot in the header, added when a request is made, so a
 * bookmarked view follows the depot the user is in.
 */
export type Criteria = Record<string, string>;

/**
 * Default: last month against the previous period, the report's own default
 * view. The addendum's eight fields (asOf, minDays, basis, includeVat …) are
 * left out: unsent, the API applies its own default for the report.
 */
export function defaultCriteria(r: MgmtReport, cat: MgmtCriteriaCatalogue): Criteria {
  const c: Criteria = { preset: 'LAST_MONTH', compare: 'PREVIOUS' };
  const o = r.options;
  if (o?.groupBy && o.groupBy.length > 1 && o.defaultGroupBy) c.groupBy = o.defaultGroupBy;
  if (o?.rankBy?.length && o.defaultRankBy) c.rankBy = o.defaultRankBy;
  if (o?.topN) c.topN = String(cat.defaultTopN);
  return c;
}

/** Blank values never leave: `lineCode=` would be a filter on the empty string. */
export function criteriaQuery(c: Criteria, extra: Record<string, string | number | null | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...c, ...extra })) {
    if (v === null || v === undefined || String(v).trim() === '') continue;
    q.set(k, String(v));
  }
  return q.toString();
}

export function criteriaFromSearch(params: URLSearchParams): Criteria {
  const c: Criteria = {};
  params.forEach((v, k) => { if (k !== 'branchId' && v !== '') c[k] = v; });
  return c;
}

export const withBranch = (path: string, branchId: string, c: Criteria, extra: Record<string, string | number | null | undefined> = {}) =>
  `${path}?${criteriaQuery(c, { branchId, ...extra })}`;

/**
 * The PDF and Excel come from the API, never from the browser, and behind the
 * bearer token — a plain link answers 401.
 */
export async function downloadManagementReport(
  r: MgmtReport, format: 'pdf' | 'xlsx', branchId: string, c: Criteria,
): Promise<void> {
  if (!r.links) throw new Error(`${r.title} cannot be printed yet.`);
  const { blob, filename } = await apiDownload(withBranch(`${r.links.document}.${format}`, branchId, c));
  saveBlob(blob, filename ?? `${r.id}_${r.key}.${format}`);
}

// ── formatting ──────────────────────────────────────────────────────────────

/**
 * Measures where a rise is BAD — slower turns, longer stays, longer queues.
 * Their arrows swap colour.
 */
const RISE_IS_BAD = new Set(['avgTurn', 'avgDays', 'medianTurn', 'p90Turn', 'avgQueue', 'medianDays', 'maxDays']);
export const riseIsBad = (key: string) => RISE_IS_BAD.has(key);

const nf = (min: number, max: number) =>
  new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max });
const COUNT = nf(0, 0);
const TEU = nf(0, 2);
const ONE = nf(1, 1);
const MONEY = nf(2, 2);

/** yyyy-MM-dd (or an ISO time) → dd/MM/yyyy, the way the depot writes a date. */
export function formatDate(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '–';
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(v) : null;
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

/**
 * A null value prints as "–". MONEY carries no currency symbol: the report's
 * labels say baht. A kind this does not know prints with one decimal.
 */
export function formatMeasure(v: number | string | null | undefined, kind: MeasureKind): string {
  if (v === null || v === undefined || v === '') return '–';
  if (kind === 'DATE') return formatDate(v);
  const n = typeof v === 'number' ? v : Number(v);
  if (Number.isNaN(n)) return String(v);
  switch (kind) {
    case 'COUNT': return COUNT.format(n);
    case 'TEU': return TEU.format(n);
    case 'MONEY': return MONEY.format(n);
    case 'DECIMAL': case 'MINUTES': case 'DAYS': case 'HOURS': return ONE.format(n);
    case 'PERCENT': return `${ONE.format(n)} %`;
    case 'HOUR': return `${String(Math.trunc(n)).padStart(2, '0')}:00`;
    default: return ONE.format(n);
  }
}

/** The unit a column header carries, so the cells stay bare numbers. */
export const unitOf = (kind: MeasureKind) =>
  kind === 'MINUTES' ? ' (min)' : kind === 'DAYS' ? ' (days)' : kind === 'HOURS' ? ' (h)' : '';

/**
 * A criteria value as a person reads it: `includeVat=true` is "Including VAT",
 * not "true". Falls back to the value itself (a customer code, a date …).
 */
export function criteriaValueLabel(filter: MgmtFilter | undefined, value: string): string {
  const option = filter?.options?.find(o => o.code === value);
  if (option) return option.label ?? option.code;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value);
  return value;
}

export const formatPct = (v: number | null | undefined) =>
  v === null || v === undefined || Number.isNaN(v) ? '–' : `${v > 0 ? '+' : ''}${ONE.format(v)} %`;
