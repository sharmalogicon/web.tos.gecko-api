"use client";
import React, { useMemo, useState } from 'react';
import { DateField } from '@/components/ui/DateField';
import { PartyPicker } from '@/components/ui/PartyPicker';
import type { PartyRole } from '@/lib/api/parties';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/EmptyState';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useToast } from '@/components/ui/Toast';
import { ApiError } from '@/lib/api/problem';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { TimeField } from '@/components/ui/TimeField';
import { READ_ONLY_NOTE } from '@/lib/auth/rights';
import { useSession } from '@/lib/auth/session';

/**
 * The one editable table every small master on the Lookups screen uses
 * (decision B): grades, conditions, movements, service types, tax codes, code
 * list values and code mappings. One row is edited at a time, in place. The
 * API's field errors land under the cell they name. Deactivating is editing
 * the row's Active switch; Delete is a separate, confirmed action.
 */

/**
 * ONE RIGHT PER BUTTON: what the user may do in this table. Add shows on
 * `create && save`; the pencil on `edit` (the row then opens read-only, with
 * READ_ONLY_NOTE, unless `save`); the bin on `delete`.
 */
export interface TableRights { create: boolean; edit: boolean; save: boolean; delete: boolean }

/** Every button on or off together — for a table that still has one right. */
export const allRights = (on: boolean): TableRights => ({ create: on, edit: on, save: on, delete: on });

/** The four right codes of a page's table (`RIGHTS.port`, `RIGHTS.holiday` …). */
export interface CrudCodes { create: string; edit: string; save: string; delete: string }

/**
 * The table's rights from the session. `codes` is a page's group from RIGHTS,
 * or ONE code for a table that stays on a single right (tax codes, movements,
 * service types: RIGHTS.legacy.commercialManage).
 */
export function useTableRights(codes: CrudCodes | string): TableRights {
  const { can } = useSession();
  return typeof codes === 'string'
    ? allRights(can(codes))
    : { create: can(codes.create), edit: can(codes.edit), save: can(codes.save), delete: can(codes.delete) };
}

/** The same, for depot data: the grant must be at THIS branch (gate hours, seal series, holidays, yards). */
export function useTableRightsAt(codes: CrudCodes, branchId: string | null | undefined): TableRights {
  const { canAt } = useSession();
  return {
    create: canAt(codes.create, branchId), edit: canAt(codes.edit, branchId),
    save: canAt(codes.save, branchId), delete: canAt(codes.delete, branchId),
  };
}

export type ColumnKind = 'text' | 'code' | 'number' | 'select' | 'bool' | 'date' | 'time' | 'party';

export interface Column<T> {
  key: keyof T & string;
  label: string;
  kind: ColumnKind;
  options?: { value: string; label: string }[];
  /** 'party' only: which role the search is over. */
  role?: PartyRole;
  required?: boolean;
  /** Editable only while the row is new — the code a row is found by. */
  createOnly?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  step?: number;
  width?: number;
  hint?: string;
  /** Read-only rendering; defaults to the value (✓ / — for bool). */
  render?: (row: T) => React.ReactNode;
  /** Hide the input (the cell stays read-only) for rows where the column does not apply. */
  editableWhen?: (draft: T) => boolean;
}

interface Props<T> {
  columns: Column<T>[];
  rows: T[] | null;
  loading: boolean;
  error: ApiError | null;
  rowKey: (row: T) => string;
  /** The blank row "Add" starts from; omit to disallow adding. */
  blank?: () => T;
  /** One right for every button. Prefer `rights`; `rights` wins when both are given. */
  canManage?: boolean;
  /** The button-by-button rights (one right per button). */
  rights?: TableRights;
  /** Throws ApiError on failure; its field errors are shown on the cells. */
  onSave: (draft: T, original: T | null) => Promise<void>;
  /** Omit, or return a reason from cannotDelete, to disallow delete for a row. */
  onDelete?: (row: T) => Promise<void>;
  cannotDelete?: (row: T) => string | null;
  deleteLabel?: (row: T) => string;
  deleteMessage?: (row: T) => string;
  /**
   * ONE MORE THING THIS ROW CAN DO, beside Edit and Delete.
   *
   * For an action that belongs to the row rather than to a field: generating a
   * yard block's slots is the first. It is shown only to someone who may
   * change the row (the actions column is theirs), and only while nothing is
   * being edited — a half-typed row is not a row to act on.
   */
  rowActions?: (row: T) => React.ReactNode;
  /** Text the search box matches against. */
  searchText: (row: T) => string;
  noun: string;
  /** Extra controls placed left of the search box (filters). */
  toolbar?: React.ReactNode;
  /** Shown above the table: what this master is for. */
  note?: React.ReactNode;
  /**
   * Server-side search for big masters (ports, vessels…): the box is controlled
   * by the caller, which queries the API; rows are shown as given, not filtered.
   */
  search?: string;
  onSearchChange?: (value: string) => void;
  /** Placed under the table — pagination for a paged master. */
  footer?: React.ReactNode;
}

function Cell<T>({ col, draft, set, error, isNew }: {
  col: Column<T>; draft: T; set: (patch: Partial<T>) => void; error?: string; isNew: boolean;
}) {
  const value = draft[col.key] as unknown;
  const readOnly = (col.createOnly && !isNew) || (col.editableWhen && !col.editableWhen(draft));
  if (readOnly) return <>{col.render ? col.render(draft) : display(col, value)}</>;

  const change = (v: unknown) => set({ [col.key]: v } as Partial<T>);
  const invalid = error ? { 'aria-invalid': true as const } : {};
  let input: React.ReactNode;
  switch (col.kind) {
    case 'bool':
      input = <input type="checkbox" className="gecko-checkbox" checked={Boolean(value)} onChange={e => change(e.target.checked)} aria-label={col.label} />;
      break;
    case 'select':
      input = (
        <select className="gecko-input gecko-input-sm" value={(value as string | null) ?? ''} onChange={e => change(e.target.value || null)} aria-label={col.label} {...invalid}>
          {!col.required && <option value="">—</option>}
          {(col.options ?? []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
      break;
    case 'number':
      input = (
        <input type="number" className="gecko-input gecko-input-sm gecko-num-tabular" value={value === null || value === undefined ? '' : String(value)}
          min={col.min} max={col.max} step={col.step ?? 1} aria-label={col.label} {...invalid}
          onChange={e => change(e.target.value === '' ? null : Number(e.target.value))} />
      );
      break;
    case 'time':
      input = <TimeField className="gecko-input gecko-input-sm gecko-num-tabular" value={((value as string | null) ?? '').slice(0, 5)} aria-label={col.label} invalid={!!invalid['aria-invalid']} onChange={v => change(v || null)} />;
      break;
    case 'party':
      /**
       * A searched party, not a list of them: a customer list is thousands
       * long and a dropdown of the first 200 stops inside the A's.
       *
       * The menu is NOT a portal, unlike DateField's, so the table it sits in
       * must not clip — see gecko-editable-table-pickers below.
       */
      input = (
        <PartyPicker role={col.role ?? 'CUSTOMER'} value={(value as string | null) || null} nameFirst
          placeholder="Type to search…" error={error ?? undefined}
          onChange={code => change(code ?? null)} />
      );
      break;
    case 'date':
      // The picker is a portal, so it escapes the table's overflow:hidden.
      input = <DateField size="sm" value={(value as string | null) ?? ''} aria-label={col.label}
        invalid={invalid['aria-invalid'] === true} onChange={v => change(v || null)} />;
      break;
    default:
      input = (
        <input className={`gecko-input gecko-input-sm${col.kind === 'code' ? ' gecko-text-mono' : ''}`} value={(value as string | null) ?? ''}
          maxLength={col.maxLength} aria-label={col.label} {...invalid}
          onChange={e => change(col.kind === 'code' ? e.target.value.toUpperCase() : e.target.value)} />
      );
  }
  return (
    <div>
      {input}
      {/* The party picker prints its own error under the control. */}
      {error && col.kind !== 'party' && <div className="gecko-field-error">{error}</div>}
    </div>
  );
}

function display<T>(col: Column<T>, value: unknown): React.ReactNode {
  if (col.kind === 'bool') return value ? <Icon name="check" size={14} /> : <span className="gecko-cell-meta">—</span>;
  if (value === null || value === undefined || value === '') return <span className="gecko-cell-meta">—</span>;
  if (col.kind === 'select') return col.options?.find(o => o.value === value)?.label ?? String(value);
  if (col.kind === 'party') return value ? <span className="gecko-text-mono">{String(value)}</span> : <span className="gecko-cell-meta">—</span>;
  if (col.kind === 'code') return <span className="gecko-text-mono">{String(value)}</span>;
  return String(value);
}

export function EditableTable<T>({
  columns, rows, loading, error, rowKey, blank, canManage = false, rights: givenRights, onSave, onDelete, cannotDelete,
  deleteLabel, deleteMessage, rowActions, searchText, noun, toolbar, note, search: serverSearch, onSearchChange, footer,
}: Props<T>) {
  const { toast } = useToast();
  const rights = givenRights ?? allRights(canManage);
  const canAdd = rights.create && rights.save && !!blank;
  /** The actions column is there for anyone with a button in it. */
  const hasActions = canAdd || rights.edit || rights.delete;
  const [localSearch, setLocalSearch] = useState('');
  const serverSide = onSearchChange !== undefined;
  const search = serverSide ? serverSearch ?? '' : localSearch;
  const setSearch = serverSide ? onSearchChange : setLocalSearch;
  /** Key of the row being edited; '' = the new row. null = nothing in edit. */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<T | null>(null);
  const [original, setOriginal] = useState<T | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [confirm, setConfirm] = useState<T | null>(null);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (rows ?? []).filter(r => serverSide || !q || searchText(r).toLowerCase().includes(q));
  }, [rows, search, searchText, serverSide]);

  const start = (row: T | null) => {
    setEditing(row ? rowKey(row) : '');
    setOriginal(row);
    setDraft(row ? { ...row } : blank!());
    setSaveError(null);
  };
  const stop = () => { setEditing(null); setDraft(null); setOriginal(null); setSaveError(null); };
  const set = (patch: Partial<T>) => setDraft(d => (d ? { ...d, ...patch } : d));

  const missing = draft ? columns.filter(c => c.required && c.kind !== 'bool' && (c.editableWhen?.(draft) ?? true)
    && (draft[c.key] === null || draft[c.key] === undefined || String(draft[c.key]).trim() === '')) : [];

  const save = async () => {
    if (!draft || missing.length > 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(draft, original);
      toast({ variant: 'success', title: original ? `${noun} updated` : `${noun} added`, message: rowKey(draft) });
      stop();
    } catch (e) {
      setSaveError(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row: T) => {
    setConfirm(null);
    try {
      await onDelete!(row);
      toast({ variant: 'success', title: `${noun} deleted`, message: rowKey(row) });
      if (editing === rowKey(row)) stop();
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      toast({ variant: 'danger', title: err.title, message: err.explanation ?? err.message });
    }
  };

  const fieldError = (key: string) => saveError?.forField(key);
  const unplacedError = saveError && !columns.some(c => saveError.forField(c.key)) ? saveError : null;

  const renderRow = (row: T, isNew: boolean) => {
    const key = isNew ? '' : rowKey(row);
    const inEdit = editing === key && draft !== null;
    /** Opened on `.edit` without `.save`: the same row, nothing to type into. */
    const viewOnly = inEdit && !rights.save;
    const shown = inEdit ? draft! : row;
    const deleteReason = !isNew && onDelete ? cannotDelete?.(row) ?? null : 'n/a';
    return (
      <tr key={isNew ? '__new' : key} className={inEdit ? 'gecko-table-row-selected' : undefined}>
        {columns.map(col => (
          <td key={col.key} style={col.width ? { width: col.width } : undefined}>
            {inEdit && !viewOnly
              ? <Cell col={col} draft={shown} set={set} error={fieldError(col.key)} isNew={isNew} />
              : col.render ? col.render(row) : display(col, row[col.key])}
          </td>
        ))}
        {hasActions && (
          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
            {viewOnly ? (
              <div className="gecko-row gecko-row-right">
                <span className="gecko-cell-meta">{READ_ONLY_NOTE}</span>
                <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={stop}>Close</button>
              </div>
            ) : inEdit ? (
              <div className="gecko-row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                <button className="gecko-btn gecko-btn-primary gecko-btn-sm" onClick={save} disabled={saving || missing.length > 0}
                  title={missing.length > 0 ? `Required: ${missing.map(c => c.label).join(', ')}` : undefined}>
                  <Icon name="save" size={13} /> {saving ? 'Saving…' : 'Save'}
                </button>
                <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={stop} disabled={saving}>Cancel</button>
              </div>
            ) : (
              <div className="gecko-row" style={{ gap: 2, justifyContent: 'flex-end' }}>
                {!isNew && editing === null && rowActions?.(row)}
                {rights.edit && (
                  <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={() => start(row)} disabled={editing !== null} aria-label={`Edit ${key}`}>
                    <Icon name="edit" size={13} />
                  </button>
                )}
                {rights.delete && deleteReason === null && (
                  <button className="gecko-btn gecko-btn-ghost gecko-btn-sm" onClick={() => setConfirm(row)} disabled={editing !== null}
                    aria-label={`${deleteLabel?.(row) ?? 'Delete'} ${key}`} title={deleteLabel?.(row) ?? 'Delete'}>
                    <Icon name="trash" size={13} />
                  </button>
                )}
              </div>
            )}
          </td>
        )}
      </tr>
    );
  };

  const hasPicker = columns.some(c => c.kind === 'party');

  return (
    <div className={`gecko-stack gecko-stack-md${hasPicker ? ' gecko-editable-table-pickers' : ''}`}>
      {note && <div className="gecko-cell-meta">{note}</div>}
      <div className="gecko-row gecko-row-wrap" style={{ gap: 12 }}>
        {toolbar}
        <div className="gecko-row" style={{ gap: 8, flex: '1 1 260px', maxWidth: 420 }}>
          <Icon name="search" size={16} style={{ color: 'var(--gecko-text-secondary)' }} />
          <input className="gecko-input" type="search" placeholder="Search code or description…" value={search}
            onChange={e => setSearch(e.target.value)} aria-label={`Search ${noun.toLowerCase()}s`} />
        </div>
        {canAdd && (
          <button className="gecko-btn gecko-btn-primary gecko-btn-sm" style={{ marginLeft: 'auto' }} onClick={() => start(null)} disabled={editing !== null}>
            <Icon name="plus" size={14} /> Add {noun.toLowerCase()}
          </button>
        )}
      </div>

      <ErrorBanner error={error} />
      <ErrorBanner error={unplacedError} />

      <div className="gecko-table-card">
        <table className="gecko-table gecko-table-compact">
          <thead>
            <tr>
              {columns.map(c => <th key={c.key} title={c.hint} style={c.width ? { width: c.width } : undefined}>{c.label}{c.required && editing !== null ? ' *' : ''}</th>)}
              {hasActions && <th style={{ width: rowActions ? 190 : 110 }} />}
            </tr>
          </thead>
          <tbody>
            {editing === '' && draft && renderRow(draft, true)}
            {loading && !rows && (
              <tr><td colSpan={columns.length + 1} style={{ textAlign: 'center', padding: 24 }} className="gecko-cell-meta">Loading…</td></tr>
            )}
            {!loading && !error && visible.length === 0 && editing !== '' && (
              <tr><td colSpan={columns.length + 1}>
                <EmptyState icon="search" title={`No ${noun.toLowerCase()}s ${search ? 'match' : 'yet'}`}
                  description={search ? 'Try another code or word.' : canAdd ? `Add the first ${noun.toLowerCase()}.` : ''} />
              </td></tr>
            )}
            {visible.map(r => renderRow(r, false))}
          </tbody>
        </table>
        {footer}
      </div>

      {confirm && (
        <ConfirmDialog
          isOpen
          onClose={() => setConfirm(null)}
          onConfirm={() => remove(confirm)}
          variant="danger"
          title={`${deleteLabel?.(confirm) ?? 'Delete'} ${rowKey(confirm)}?`}
          message={deleteMessage?.(confirm) ?? `It disappears from this list; the history keeps every version. If something still uses it, the delete is refused — switch it to inactive instead.`}
          confirmLabel={deleteLabel?.(confirm) ?? 'Delete'}
        />
      )}
    </div>
  );
}
