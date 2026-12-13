"use client";

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/ui/Icon';

export interface RowMenuItem {
  key: string;
  label: string;
  icon: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** Room the menu needs below its button before it opens upwards instead. */
const ITEM_HEIGHT = 34;

/**
 * The ⋯ menu at the end of a table row.
 *
 * Drawn on the page body at the button's own position, because a table card
 * clips what leaves it: a menu on the last row would be cut off at the edge.
 * It closes on a scroll or a resize rather than following the row.
 */
export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<React.CSSProperties | null>(null);
  const open = at !== null;

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const close = () => setAt(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); button.current?.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const all = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const toggle = () => {
    if (open || !button.current) { setAt(null); return; }
    const r = button.current.getBoundingClientRect();
    const right = document.documentElement.clientWidth - r.right;
    const fits = r.bottom + items.length * ITEM_HEIGHT + 16 <= window.innerHeight;
    setAt(fits ? { top: r.bottom + 4, right } : { bottom: window.innerHeight - r.top + 4, right });
  };

  return (
    <>
      <button ref={button} type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm gecko-btn-icon"
        aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <Icon name="moreHorizontal" size={15} />
      </button>
      {at && createPortal(
        <>
          <div className="gecko-dropdown-backdrop" onClick={() => setAt(null)} />
          <div ref={menu} role="menu" aria-label={label} className="gecko-dropdown-menu gecko-row-menu" style={at}>
            {items.map(it => (
              <button key={it.key} type="button" role="menuitem" disabled={it.disabled}
                className={`gecko-dropdown-item${it.danger ? ' gecko-dropdown-item-danger' : ''}`}
                onClick={() => { setAt(null); it.onSelect(); }}>
                <Icon name={it.icon} size={14} /> {it.label}
              </button>
            ))}
          </div>
        </>,
        document.body)}
    </>
  );
}
