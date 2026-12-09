"use client";
import React, { useState } from 'react';
import { formatMeasure, unitOf, type MgmtSeriesPoint } from '@/lib/api/management-reports';

const W = 640;
const H = 220;
const PAD = { top: 12, right: 12, bottom: 28, left: 52 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

/** A "nice" ceiling for the axis: 1, 2, 2.5 or 5 times a power of ten. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** A column with 4px rounded ends at the top, anchored square on the baseline. */
function columnPath(x: number, y: number, w: number, h: number): string {
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * ONE MEASURE OVER THE PERIOD — columns for now, a dashed line for the compare.
 *
 * ONE MEASURE PER CHART, ON PURPOSE. The prompt suggests a second axis where
 * two measures differ in kind (trucks against average turn). Two scales on one
 * plot let the reader compare heights that mean nothing against each other, so
 * the report draws a chart per measure instead, side by side.
 *
 * Hovering a column shows its figures; clicking it drills into that bucket.
 */
export function ManagementTrendChart({ series, measure, label, kind, compared, currentLabel, compareLabel, onPick }: {
  series: MgmtSeriesPoint[];
  measure: string;
  label: string;
  kind: string;
  compared: boolean;
  currentLabel: string;
  compareLabel: string | null;
  onPick: (p: MgmtSeriesPoint) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = series.length;
  const now = series.map(p => p.values[measure] ?? null);
  const before = series.map(p => (compared ? p.compare?.[measure] ?? null : null));
  const top = niceMax(Math.max(0, ...now.map(v => v ?? 0), ...before.map(v => v ?? 0)));
  const slot = PLOT_W / Math.max(1, n);
  const barW = Math.max(2, Math.min(28, slot - 2));          // a 2px surface gap between columns
  const y = (v: number) => PAD.top + PLOT_H - (v / top) * PLOT_H;
  const xMid = (i: number) => PAD.left + slot * i + slot / 2;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => f * top);
  const every = Math.max(1, Math.ceil(n / 10));               // at most ~10 date labels

  const comparePoints = before
    .map((v, i) => (v === null ? null : `${xMid(i)},${y(v)}`))
    .filter(Boolean)
    .join(' ');
  const h = hover === null ? null : series[hover];

  return (
    <figure className="gecko-card gecko-card-padded gecko-mgmt-chart">
      <figcaption className="gecko-row gecko-row-between gecko-flex-wrap gecko-gap-2">
        <span className="gecko-card-title">{label}{unitOf(kind)}</span>
        {compared && (
          <span className="gecko-mgmt-legend">
            <span className="gecko-mgmt-legend-item"><span className="gecko-mgmt-swatch-now" />{currentLabel}</span>
            <span className="gecko-mgmt-legend-item"><span className="gecko-mgmt-swatch-compare" />{compareLabel ?? 'Compare'}</span>
          </span>
        )}
      </figcaption>
      <div className="gecko-mgmt-chart-plot">
        <svg viewBox={`0 0 ${W} ${H}`} className="gecko-mgmt-chart-svg" role="img"
          aria-label={`${label} by period`} onMouseLeave={() => setHover(null)}>
          {ticks.map(t => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="gecko-mgmt-grid" />
              <text x={PAD.left - 6} y={y(t)} className="gecko-mgmt-axis" textAnchor="end" dominantBaseline="middle">
                {formatMeasure(t, kind === 'PERCENT' ? 'DECIMAL' : kind === 'HOUR' ? 'COUNT' : kind)}
              </text>
            </g>
          ))}
          {now.map((v, i) => (
            <path key={i} d={columnPath(xMid(i) - barW / 2, y(v ?? 0), barW, PLOT_H + PAD.top - y(v ?? 0))}
              className={`gecko-mgmt-col${hover === i ? ' gecko-mgmt-col-on' : ''}`} />
          ))}
          {compared && comparePoints && (
            <polyline points={comparePoints} className="gecko-mgmt-compare-line" />
          )}
          {series.map((p, i) => (i % every === 0 ? (
            <text key={p.index} x={xMid(i)} y={H - 8} className="gecko-mgmt-axis" textAnchor="middle">
              {shortLabel(p.label)}
            </text>
          ) : null))}
          {/* Hit targets: the whole slot, taller than the column. */}
          {series.map((p, i) => (
            <rect key={`hit-${p.index}`} x={PAD.left + slot * i} y={PAD.top} width={slot} height={PLOT_H}
              className="gecko-mgmt-hit" onMouseEnter={() => setHover(i)} onClick={() => onPick(p)}>
              <title>{p.label}</title>
            </rect>
          ))}
        </svg>
        {h && hover !== null && (
          /* Where the tooltip sits is computed from the column: the one inline style here. */
          <div className="gecko-mgmt-tip" style={{ left: `${(xMid(hover) / W) * 100}%` }}>
            <div className="gecko-mgmt-tip-head">{h.label}</div>
            <div>{formatMeasure(now[hover], kind)}</div>
            {compared && (
              <div className="gecko-cell-meta">{h.compareLabel ?? compareLabel}: {formatMeasure(before[hover], kind)}</div>
            )}
            <div className="gecko-cell-meta">Click to see the moves</div>
          </div>
        )}
      </div>
    </figure>
  );
}

/** "2026-11-01" → "01 Nov"; anything else as it came. */
function shortLabel(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}
