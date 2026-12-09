"use client";
import React, { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { ManagementReportView } from '@/components/reports/ManagementReportView';

/**
 * One management report, run: /reports/management/{key}?{criteria}.
 *
 * The criteria live in the URL so a view can be bookmarked and shared. The
 * view reads them with useSearchParams, which needs a Suspense boundary.
 */
export default function ManagementReportPage() {
  const { key } = useParams<{ key: string }>();
  return (
    <Suspense fallback={<div className="gecko-cell-meta gecko-mgmt-loading">Loading…</div>}>
      <ManagementReportView reportKey={decodeURIComponent(key)} />
    </Suspense>
  );
}
