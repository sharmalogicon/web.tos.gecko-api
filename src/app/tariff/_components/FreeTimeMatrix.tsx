"use client";
import React from 'react';
import { Icon } from '@/components/ui/Icon';
import { newFreeTime, type FreeTimeDraft } from './tariff-drafts';

/**
 * Storage free days, as the depot has always written them.
 *
 * Vector's Customer Rate Profile puts these in one small grid beside the
 * header — FULL as direction x cargo, EMPTY as two numbers — and the clerks
 * read it that way. Our model is more general (any kind, any direction, any
 * cargo group, optionally a size), which is why this used to be a table with
 * an "Add rule" button. In KORAKIT's eleven migrated tariffs that table holds
 * ZERO rows in every single one: a general editor for something nobody enters
 * row by row.
 *
 * So the eight combinations Vector exposes get the grid, and anything outside
 * it — a different kind, a size-specific rule, LOCAL — is kept untouched and
 * listed underneath. Nothing the model can express is lost; the common shape
 * is simply the one you can fill in without thinking.
 */

const CARGO = [
  { code: 'NORMAL', label: 'Normal' },
  { code: 'REEFER', label: 'Reefer' },
  { code: 'DG', label: 'DG' },
] as const;

/**
 * A STORAGE rule with no size that the grid can SHOW, either in its own cell or
 * filling several (owner 2026-12-08):
 *   FULL  — direction EXPORT, IMPORT or any; cargo NORMAL, REEFER, DG or any.
 *   EMPTY — direction any (the row has no direction); cargo NORMAL, REEFER or any.
 * A rule with direction "any" fills both the Export and Import cells of its
 * cargo; one with cargo "any" fills every cargo cell of its row. Everything
 * else — a size, another kind, full/empty "any", a directed EMPTY rule, EMPTY
 * DG — is listed under the grid, untouched.
 */
const isMatrixRule = (r: FreeTimeDraft): boolean =>
  r.freeTimeKind === 'STORAGE'
  && r.equipmentSize === ''
  && ((r.fullEmpty === 'FULL' && (r.direction === '' || r.direction === 'EXPORT' || r.direction === 'IMPORT')
       && (r.cargoGroup === '' || CARGO.some(c => c.code === r.cargoGroup)))
    || (r.fullEmpty === 'EMPTY' && r.direction === ''
       && (r.cargoGroup === '' || r.cargoGroup === 'NORMAL' || r.cargoGroup === 'REEFER')));

/** What one cell shows: the rule that will price it, and whether it is the cell's own. */
interface CellValue { rule: FreeTimeDraft | null; own: boolean; tooltip?: string }

/**
 * The rule that PRICES a cell, picked the way the API picks it
 * (FreeTimeMatcher.Best): the most specific matching rule wins — a named cargo
 * outweighs a named direction. So the grid shows exactly what will be charged.
 */
function resolve(rules: FreeTimeDraft[], fullEmpty: string, direction: string, cargoGroup: string): CellValue {
  const candidates = rules.filter(r => isMatrixRule(r) && r.fullEmpty === fullEmpty
    && (r.direction === '' || r.direction === direction)
    && (r.cargoGroup === '' || r.cargoGroup === cargoGroup));
  if (candidates.length === 0) return { rule: null, own: false };
  const score = (r: FreeTimeDraft) => (r.cargoGroup ? 4 : 0) + (r.direction ? 2 : 0);
  const best = candidates.reduce((a, b) => (score(b) > score(a) ? b : a));
  const own = best.direction === direction && best.cargoGroup === cargoGroup;
  const anyDir = fullEmpty === 'FULL' && best.direction === '';
  const anyCargo = best.cargoGroup === '';
  const tooltip = own ? undefined
    : anyDir && anyCargo ? 'Applies to any direction and any cargo'
    : anyDir ? 'Applies to any direction'
    : 'Applies to any cargo';
  return { rule: best, own, tooltip };
}

export function FreeTimeMatrix({ rules, onChange, readOnly = false, error }: {
  rules: FreeTimeDraft[];
  onChange?: (rules: FreeTimeDraft[]) => void;
  readOnly?: boolean;
  error?: string | null;
}) {
  const others = rules.filter(r => !isMatrixRule(r));
  /**
   * WHAT IS BEING TYPED INTO A CELL THAT SHOWED AN INHERITED VALUE, while it
   * has focus. Without it, typing "7" then "0" into a cell inheriting 7 would
   * drop the "7" (it changes nothing) before the "0" arrives. `inherited` is
   * what the cell showed when the clerk entered it.
   */
  const [typing, setTyping] = React.useState<{ id: string; text: string; inherited: string } | null>(null);

  const ownRule = (fullEmpty: string, direction: string, cargoGroup: string) =>
    rules.find(r => isMatrixRule(r) && r.fullEmpty === fullEmpty && r.direction === direction && r.cargoGroup === cargoGroup);

  /** Empty means "no rule", not "zero days" — so clearing a cell drops its own row. */
  function setOwn(fullEmpty: string, direction: string, cargoGroup: string, text: string) {
    if (!onChange) return;
    const existing = ownRule(fullEmpty, direction, cargoGroup);
    if (text === '') {
      onChange(existing ? rules.filter(r => r.key !== existing.key) : rules);
      return;
    }
    onChange(existing
      ? rules.map(r => (r.key === existing.key ? { ...r, freeUnits: text } : r))
      : [...rules, newFreeTime({ fullEmpty, direction, cargoGroup, freeUnits: text })]);
  }

  /**
   * A cell that INHERITS gets a rule of its own only when the number changes
   * (owner 2026-12-08). Typing the inherited number back, or clearing the cell,
   * leaves it inheriting — and drops the rule this edit had added.
   */
  function typeInherited(id: string, inherited: string, fullEmpty: string, direction: string, cargoGroup: string, raw: string) {
    const text = raw.trim();
    setTyping({ id, text: raw, inherited });
    setOwn(fullEmpty, direction, cargoGroup, text === inherited ? '' : text);
  }

  const cell = (fullEmpty: string, direction: string, cargoGroup: string) => {
    const id = `${fullEmpty}-${direction}-${cargoGroup}`;
    const v = resolve(rules, fullEmpty, direction, cargoGroup);
    const shown = v.rule?.freeUnits ?? '';
    const label = `${fullEmpty} ${direction || 'any direction'} ${cargoGroup} free days`;
    const editingInherited = typing?.id === id;
    return (
      <td key={id}>
        {readOnly ? (
          <span className={`gecko-freetime-read${v.rule && !v.own ? ' gecko-freetime-inherited' : ''}`}
            title={v.tooltip}>
            {shown || '—'}
          </span>
        ) : editingInherited ? (
          <input
            className="gecko-input gecko-freetime-input"
            type="number" min={0} max={3650} placeholder={typing.inherited || '0'} aria-label={label}
            value={typing.text}
            onChange={e => typeInherited(id, typing.inherited, fullEmpty, direction, cargoGroup, e.target.value)}
            onBlur={() => setTyping(null)} />
        ) : v.rule && !v.own ? (
          /* Inherited: shown muted, as the placeholder, so typing starts a fresh
             number instead of editing the general rule's. */
          <input
            className="gecko-input gecko-freetime-input gecko-freetime-inherited"
            type="number" min={0} max={3650} placeholder={shown} aria-label={label} title={v.tooltip}
            value=""
            onFocus={() => setTyping({ id, text: '', inherited: shown })}
            onChange={e => typeInherited(id, shown, fullEmpty, direction, cargoGroup, e.target.value)} />
        ) : (
          <input
            className="gecko-input gecko-freetime-input"
            type="number" min={0} max={3650} placeholder="0" aria-label={label}
            value={shown}
            onChange={e => setOwn(fullEmpty, direction, cargoGroup, e.target.value.trim())} />
        )}
      </td>
    );
  };

  return (
    <div className="gecko-stack-sm">
      {error && <div className="gecko-field-error">{error}</div>}

      <table className="gecko-freetime-grid">
        <thead>
          <tr>
            <th className="gecko-freetime-corner">Full</th>
            {CARGO.map(c => <th key={c.code}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {['EXPORT', 'IMPORT'].map(dir => (
            <tr key={dir}>
              <th>{dir === 'EXPORT' ? 'Export' : 'Import'}</th>
              {CARGO.map(c => cell('FULL', dir, c.code))}
            </tr>
          ))}
          <tr>
            <th className="gecko-freetime-corner">Empty</th>
            {cell('EMPTY', '', 'NORMAL')}
            {cell('EMPTY', '', 'REEFER')}
            <td />
          </tr>
        </tbody>
      </table>

      <div className="gecko-cell-meta">
        Days free of storage. Free days come off before the tiers are counted, so 3 free days
        against a 1&ndash;7 tier prices calendar days 4&ndash;10 at tier 1. Blank follows the public tariff.
      </div>

      {others.length > 0 && (
        <div className="gecko-stack-sm">
          <div className="gecko-row" style={{ gap: 6 }}>
            <Icon name="info" size={13} />
            <span className="gecko-cell-meta gecko-flex-1">
              {others.length} rule{others.length === 1 ? '' : 's'} outside this grid &mdash; kept as {others.length === 1 ? 'it is' : 'they are'}.
            </span>
          </div>
          <table className="gecko-table gecko-table-compact">
            <thead>
              <tr><th>Kind</th><th>Full/empty</th><th>Direction</th><th>Cargo</th><th>Size</th><th>Free</th>{!readOnly && <th />}</tr>
            </thead>
            <tbody>
              {others.map(r => (
                <tr key={r.key}>
                  <td className="gecko-mono-strong">{r.freeTimeKind}</td>
                  <td>{r.fullEmpty || 'any'}</td>
                  <td>{r.direction || 'any'}</td>
                  <td>{r.cargoGroup || 'any'}</td>
                  <td>{r.equipmentSize || 'any'}</td>
                  <td>{r.freeUnits}</td>
                  {!readOnly && (
                    <td>
                      <button className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon" aria-label="Remove rule"
                        onClick={() => onChange?.(rules.filter(x => x.key !== r.key))}>
                        <Icon name="trash" size={13} />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
