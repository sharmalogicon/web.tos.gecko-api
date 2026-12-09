"use client";
import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ReportCard } from '@/components/reports/ReportCard';
import { ManagementCriteriaDrawer } from '@/components/reports/ManagementCriteriaDrawer';
import { useApi } from '@/lib/api/use-api';
import {
  MGMT_CATALOGUE_PATH, isLive,
  type MgmtCatalogue, type MgmtReport,
} from '@/lib/api/management-reports';

/**
 * MANAGEMENT REPORTS — summary, ranking and trend reports by period
 * (owner, 2026-12-09; docs/UI_PROMPT_MANAGEMENT_REPORTS_2026-12-09.md).
 *
 * The same card page as Accounts Reports, but the catalogue is the API's: it
 * sends only the reports this user holds the permission for, in page order,
 * under its own twelve section headings. All 42 are listed; the ones not
 * built yet say "Coming soon" and turn LIVE when the API ships them, with no
 * change here — the criteria drawer is built from the catalogue too.
 */
export default function ManagementReportsPage() {
  const { toast } = useToast();
  const router = useRouter();
  const catalogue = useApi<MgmtCatalogue>(MGMT_CATALOGUE_PATH);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState<MgmtReport | null>(null);

  const reports = useMemo(() => catalogue.data?.reports ?? [], [catalogue.data]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return reports;
    return reports.filter(r => [r.title, r.titleLocal, r.description, r.id]
      .some(s => (s ?? '').toLowerCase().includes(q)));
  }, [reports, search]);

  /** The API's sections, in its order, each with the reports that survived the search. */
  const sections = useMemo(() => [...(catalogue.data?.sections ?? [])]
    .filter(s => s.reports > 0)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(s => ({ section: s, items: filtered.filter(r => r.groupCode === s.code) }))
    .filter(x => x.items.length > 0), [catalogue.data, filtered]);

  const open = (r: MgmtReport) => {
    if (isLive(r)) { setActive(r); return; }
    toast({
      variant: 'info',
      title: `${r.title} is coming soon`,
      message: r.statusNote ?? 'It is listed so you can see what is planned.',
    });
  };

  return (
    <div className="gecko-mgmt-page">
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <div className="gecko-row gecko-row-baseline gecko-gap-3">
            <h1 className="gecko-page-title">Management Reports</h1>
            {catalogue.data && <span className="gecko-count-badge">{reports.length} reports</span>}
          </div>
          <p className="gecko-page-subtitle gecko-mt-1">
            Summary, ranking and trend reports by period, compared with the previous period or last year.
          </p>
        </div>
        <div className="gecko-toolbar">
          <div className="gecko-mgmt-search">
            <Icon name="search" size={13} className="gecko-mgmt-search-icon" />
            <input
              className="gecko-input gecko-input-sm gecko-mgmt-search-input"
              placeholder="Search reports…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>
      </div>

      <ErrorBanner error={catalogue.error} />

      {catalogue.loading && !catalogue.data && (
        <div className="gecko-report-card-grid">
          {[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="gecko-skeleton gecko-mgmt-card-skeleton" />)}
        </div>
      )}

      {sections.map(({ section, items }) => (
        <section key={section.code}>
          <div className="gecko-report-group-header">
            {section.title}
            {section.titleLocal && <span className="gecko-mgmt-local">{section.titleLocal}</span>}
            <span className="gecko-mgmt-count">· {items.length}</span>
          </div>
          <div className="gecko-report-card-grid">
            {items.map(r => (
              <ReportCard key={r.id} tag={r.id}
                report={{ icon: r.icon, title: r.title, description: r.description }}
                soon={!isLive(r)} soonLabel="Coming soon" soonTitle={r.statusNote ?? undefined}
                onRun={() => open(r)} />
            ))}
          </div>
        </section>
      ))}

      {catalogue.data && reports.length === 0 && (
        <div className="gecko-empty-state gecko-mgmt-empty">
          <Icon name="lock" size={28} className="gecko-empty-state-icon" />
          <div className="gecko-empty-state-title">No management reports are open to you</div>
          <div className="gecko-empty-state-description">
            Ask your administrator to grant them in Roles &amp; Rights.
          </div>
        </div>
      )}

      {reports.length > 0 && filtered.length === 0 && (
        <div className="gecko-empty-state gecko-mgmt-empty">
          <Icon name="search" size={28} className="gecko-empty-state-icon" />
          <div className="gecko-empty-state-title">No reports match &ldquo;{search}&rdquo;</div>
          <div className="gecko-empty-state-description">Try a different keyword or clear the search.</div>
        </div>
      )}

      {active && catalogue.data && (
        <ManagementCriteriaDrawer
          report={active}
          criteria={catalogue.data.criteria}
          onClose={() => setActive(null)}
          onShow={qs => router.push(`/reports/management/${encodeURIComponent(active.key)}?${qs}`)}
        />
      )}
    </div>
  );
}
