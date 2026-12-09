"use client";
import React from 'react';
import { Icon, hasIcon } from '../ui/Icon';
import type { ReportDef } from '@/lib/reports-catalog';

/** What a card needs to draw: the static catalogue's entry, or the API's. */
type CardReport = Pick<ReportDef, 'title' | 'description'> & {
  icon: string;
  live?: string;
  document?: unknown;
};

/**
 * Single report card — icon · title · description · the affordance.
 *
 * A card says on its face whether the report can actually be run. KORAKIT is
 * leaving the desktop, so every report they had is listed; the ones with no
 * query behind them yet are marked rather than hidden, because a clerk looking
 * for "Daily Unstuffing" needs to know it is coming, not wonder where it went.
 *
 * MANAGEMENT REPORTS come from the API, which says itself whether a report is
 * LIVE, so the caller passes `soon` rather than the card guessing from `live`
 * and `document`. `tag` is the report's id (MR-V02) in the corner: the owner
 * reads the proposal by those.
 */
export function ReportCard({ report, onRun, soon, soonLabel = 'Not available yet', soonTitle, tag }: {
  report: CardReport;
  onRun: () => void;
  soon?: boolean;
  soonLabel?: string;
  soonTitle?: string;
  tag?: string;
}) {
  // A report the API RENDERS is runnable too — `document` arrived after this
  // card was written, so Empty in Yard and the whole accounting set were still
  // saying "Not available yet" while their endpoints worked.
  const live = soon === undefined ? !!report.live || !!report.document : !soon;
  return (
    <button onClick={onRun} type="button"
      className={`gecko-report-card${live ? '' : ' gecko-report-card-soon'}`}>
      {tag && <span className="gecko-report-card-tag">{tag}</span>}
      <div className="gecko-report-card-icon">
        <Icon name={hasIcon(report.icon) ? report.icon : 'report'} size={16} />
      </div>
      <div className="gecko-report-card-title">{report.title}</div>
      <div className="gecko-report-card-desc">{report.description}</div>
      <div className="gecko-report-card-run">
        {live
          ? <>Run report <Icon name="arrowRight" size={11} /></>
          : <span className="gecko-report-card-soon-tag" title={soonTitle}>{soonLabel}</span>}
      </div>
    </button>
  );
}
