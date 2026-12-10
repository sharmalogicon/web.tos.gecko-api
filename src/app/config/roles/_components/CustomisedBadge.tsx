"use client";
import React from 'react';

/** dd/MM/yyyy HH:mm in the viewer's own time, the way the depot writes it. */
export function formatChangedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * "Customised": a built-in role whose rights were changed since its last
 * reset, so it no longer holds exactly Gecko's standard set.
 */
export function CustomisedBadge({ customised, at, className }: {
  customised?: boolean; at?: string | null; className?: string;
}) {
  if (!customised) return null;
  const when = formatChangedAt(at);
  return (
    <span className={`gecko-pill gecko-pill-info${className ? ` ${className}` : ''}`}
      title={when ? `Changed on ${when}` : 'Changed from Gecko’s standard rights'}>
      Customised
    </span>
  );
}
