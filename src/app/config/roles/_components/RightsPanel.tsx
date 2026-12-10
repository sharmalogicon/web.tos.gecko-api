"use client";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import {
  groupPermissions, moduleChoices, type PermissionDef, type PermissionGroup,
} from '@/lib/api/admin-users';

/** What changed in a set of codes against what is saved. */
export interface RightsDiff { added: string[]; removed: string[] }

export function diffRights(picked: readonly string[], saved: readonly string[], within?: readonly string[]): RightsDiff {
  const inScope = within ? new Set(within) : null;
  const p = new Set(picked);
  const s = new Set(saved);
  return {
    added: picked.filter(c => !s.has(c) && (!inScope || inScope.has(c))),
    removed: saved.filter(c => !p.has(c) && (!inScope || inScope.has(c))),
  };
}

/** `saved` with only the edits inside `codes` applied: what one section's Save sends. */
export function applySection(saved: readonly string[], picked: readonly string[], codes: readonly string[]): string[] {
  const section = new Set(codes);
  return [...saved.filter(c => !section.has(c)), ...picked.filter(c => section.has(c))];
}

/**
 * THE RIGHTS OF A ROLE, ONE COLLAPSIBLE SECTION PER MODULE (owner, 2026-12-10).
 *
 * 142 checkboxes on one page made the role screen a scroll. Each module is now
 * a section that opens on demand and says "7 / 18" while closed; a search and
 * a "granted only" switch find a right without opening anything; the module
 * filter shows one module at a time. The filter and the search are VIEW-ONLY:
 * a ticked right that is filtered out stays ticked and is still sent.
 *
 * On a role's page (`saved` given) a section with edits shows what changed and
 * its own Undo / Save, so one module can be put right without touching the
 * rest; "Save all" saves every changed section at once. In the new-role form
 * (`saved` absent) there is no saving here: the form's Create sends the lot.
 */
export function RightsPanel({
  permissions, loading, picked, saved, readOnly, busy, onChange, onSaveSection, onSaveAll, hiddenCount, scroll,
}: {
  permissions: PermissionDef[];
  loading: boolean;
  picked: string[];
  /** The role's rights as last saved. Absent in the new-role form. */
  saved?: string[];
  readOnly?: boolean;
  busy?: boolean;
  onChange: (next: string[]) => void;
  /** Save one section: the codes of that section. */
  onSaveSection?: (codes: string[], name: string) => void;
  onSaveAll?: () => void;
  /** Rights held in modules this company does not use (kept by the server). */
  hiddenCount?: number;
  /** Inside a dialog: the sections scroll rather than grow the dialog. */
  scroll?: boolean;
}) {
  const groups = useMemo(() => groupPermissions(permissions), [permissions]);
  const choices = useMemo(() => moduleChoices(groups), [groups]);
  const [module, setModule] = useState<string>('');
  const [search, setSearch] = useState('');
  const [grantedOnly, setGrantedOnly] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const pickedSet = useMemo(() => new Set(picked), [picked]);
  const q = search.trim().toLowerCase();
  const filtering = q !== '' || grantedOnly;

  const visibleRows = (g: PermissionGroup) => g.permissions.filter(p =>
    (!grantedOnly || pickedSet.has(p.permissionCode))
    && (!q || p.displayName.toLowerCase().includes(q) || p.permissionCode.toLowerCase().includes(q)
      || (p.description ?? '').toLowerCase().includes(q)));

  const shownGroups = groups
    .filter(g => !module || g.filterCode === module)
    .map(g => ({ g, rows: visibleRows(g) }))
    .filter(x => !filtering || x.rows.length > 0);

  const diffOf = (g: PermissionGroup) =>
    saved ? diffRights(picked, saved, g.permissions.map(p => p.permissionCode)) : { added: [], removed: [] };
  const all = saved ? diffRights(picked, saved) : { added: [], removed: [] };
  const changedSections = saved ? groups.filter(g => { const d = diffOf(g); return d.added.length + d.removed.length > 0; }) : [];

  /** A section opens on a click, and on its own when a search, a filter or an edit makes it worth seeing. */
  const isOpen = (g: PermissionGroup) =>
    open.has(g.moduleCode) || filtering || (!!module && shownGroups.length <= 2);

  const toggleOpen = (code: string) => setOpen(s => {
    const n = new Set(s);
    if (n.has(code)) n.delete(code); else n.add(code);
    return n;
  });
  const setAllOpen = (on: boolean) => setOpen(on ? new Set(shownGroups.map(x => x.g.moduleCode)) : new Set());

  const toggle = (code: string) =>
    onChange(pickedSet.has(code) ? picked.filter(x => x !== code) : [...picked, code]);
  const toggleSection = (codes: string[]) => onChange(codes.every(c => pickedSet.has(c))
    ? picked.filter(x => !codes.includes(x))
    : [...new Set([...picked, ...codes])]);
  const undoSection = (codes: string[]) => { if (saved) onChange(applySection(picked, saved, codes)); };

  if (loading && permissions.length === 0) return <div className="gecko-cell-meta">Reading the rights…</div>;

  return (
    <div className="gecko-stack gecko-stack-sm">
      {!!hiddenCount && hiddenCount > 0 && (
        <div className="gecko-cell-meta" title="These rights are not shown and are not changed when you save or reset.">
          {hiddenCount === 1
            ? '1 right from modules this company does not use is kept.'
            : `${hiddenCount} rights from modules this company does not use are kept.`}
        </div>
      )}

      {/* ── Find a right ── */}
      <div className="gecko-row gecko-rights-tools">
        <div className="gecko-rights-search">
          <Icon name="search" size={13} className="gecko-rights-search-icon" />
          <input className="gecko-input gecko-input-sm" placeholder="Search rights…" aria-label="Search rights"
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="gecko-row gecko-gap-2 gecko-rights-granted">
          <label className="gecko-toggle gecko-toggle-sm">
            <input type="checkbox" aria-label="Granted only" checked={grantedOnly}
              onChange={e => setGrantedOnly(e.target.checked)} />
            <span className="gecko-toggle-track"><span className="gecko-toggle-thumb" /></span>
          </label>
          <span className="gecko-cell-meta">Granted only</span>
        </div>
        <div className="gecko-flex-1" />
        {!filtering && (
          <>
            <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={() => setAllOpen(true)}>Expand all</button>
            <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={() => setAllOpen(false)}>Collapse all</button>
          </>
        )}
      </div>

      {/* ── Module filter: hidden when the company has one module. View only. ── */}
      {choices.length > 1 && (
        <>
          <div className="gecko-mgmt-chips gecko-rights-modules" role="group" aria-label="Module">
            <button type="button" className={`gecko-mgmt-chip${module === '' ? ' gecko-mgmt-chip-on' : ''}`}
              onClick={() => setModule('')}>All modules</button>
            {choices.map(c => (
              <button key={c.code} type="button" className={`gecko-mgmt-chip${module === c.code ? ' gecko-mgmt-chip-on' : ''}`}
                onClick={() => setModule(c.code)}>{c.name}</button>
            ))}
          </div>
          <select className="gecko-select gecko-rights-modules-select" aria-label="Module" value={module}
            onChange={e => setModule(e.target.value)}>
            <option value="">All modules</option>
            {choices.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </>
      )}

      <div className={`gecko-stack gecko-stack-sm${scroll ? ' gecko-rights-scroll' : ''}`}>
        {shownGroups.length === 0 && (
          <div className="gecko-cell-meta gecko-rights-none">
            {grantedOnly && !q ? 'No rights granted here.' : 'No right matches.'}
          </div>
        )}
        {shownGroups.map(({ g, rows }) => {
          const codes = g.permissions.map(p => p.permissionCode);
          const on = codes.filter(c => pickedSet.has(c)).length;
          const d = diffOf(g);
          const changed = d.added.length + d.removed.length > 0;
          const expanded = isOpen(g);
          return (
            <section key={g.moduleCode} className={`gecko-rights-group${changed ? ' gecko-rights-group-changed' : ''}`}>
              <div className="gecko-row gecko-rights-group-head">
                <button type="button" className="gecko-rights-toggle" aria-expanded={expanded}
                  onClick={() => toggleOpen(g.moduleCode)}>
                  <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
                  <span className="gecko-eyebrow">{g.name}</span>
                </button>
                <span className="gecko-cell-meta gecko-rights-count">{on} / {codes.length}</span>
                {changed && (
                  <span className="gecko-cell-meta gecko-rights-diff" title="Not saved yet">
                    {d.added.length > 0 && <span className="gecko-rights-added">+{d.added.length}</span>}
                    {d.removed.length > 0 && <span className="gecko-rights-removed">−{d.removed.length}</span>}
                  </span>
                )}
                <div className="gecko-flex-1" />
                {changed && saved && !readOnly && (
                  <>
                    <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={busy}
                      onClick={() => undoSection(codes)}>Undo</button>
                    {onSaveSection && (
                      <button type="button" className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy}
                        onClick={() => onSaveSection(codes, g.name)}>Save</button>
                    )}
                  </>
                )}
                {!readOnly && (
                  <SectionCheck all={on === codes.length} some={on > 0} disabled={busy}
                    label={`All rights in ${g.name}`} onToggle={() => toggleSection(codes)} />
                )}
              </div>
              {expanded && (
                <div className="gecko-check-list">
                  {rows.map(p => {
                    const ticked = pickedSet.has(p.permissionCode);
                    const was = saved?.includes(p.permissionCode);
                    const edit = saved && ticked !== was ? (ticked ? ' gecko-check-row-added' : ' gecko-check-row-removed') : '';
                    return (
                      <label key={p.permissionCode}
                        className={`gecko-check-row${ticked ? ' gecko-check-row-on' : ''}${readOnly ? ' gecko-check-row-locked' : ''}${edit}`}
                        title={p.description ?? undefined}>
                        <input type="checkbox" checked={ticked} disabled={readOnly || busy}
                          onChange={() => toggle(p.permissionCode)} />
                        <span className="gecko-check-label">{p.displayName}</span>
                        <span className="gecko-cell-meta gecko-text-mono">{p.permissionCode}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* ── Several sections changed: save them together. ── */}
      {saved && !readOnly && onSaveAll && changedSections.length > 1 && (
        <div className="gecko-row gecko-rights-savebar">
          <span className="gecko-flex-1">
            {changedSections.length} sections changed:{' '}
            <span className="gecko-rights-added">+{all.added.length}</span>{' '}
            <span className="gecko-rights-removed">−{all.removed.length}</span>
          </span>
          <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm" disabled={busy}
            onClick={() => onChange(saved)}>Undo all</button>
          <button type="button" className="gecko-btn gecko-btn-primary gecko-btn-sm" disabled={busy}
            onClick={onSaveAll}>Save all</button>
        </div>
      )}
    </div>
  );
}

/** All / some / none of a section, as one checkbox. */
function SectionCheck({ all, some, disabled, label, onToggle }: {
  all: boolean; some: boolean; disabled?: boolean; label: string; onToggle: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = some && !all; }, [some, all]);
  return (
    <label className="gecko-row gecko-gap-2 gecko-rights-all" title={all ? 'Clear this section' : 'Select all in this section'}>
      <input ref={ref} type="checkbox" checked={all} disabled={disabled} aria-label={label} onChange={onToggle} />
      <span className="gecko-cell-meta">All</span>
    </label>
  );
}
