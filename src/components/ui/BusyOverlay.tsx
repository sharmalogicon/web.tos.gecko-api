"use client";
import React, { useEffect, useState } from 'react';
import { Icon } from '@/components/ui/Icon';

/** After this long the card says so, and points at the way out. */
const SLOW_AFTER_MS = 15000;

/**
 * A SLOW STEP, SAID ON ONE SMALL CARD OVER THE PAGE.
 *
 * For the few seconds between pressing a button and the next page showing:
 * publishing a cash invoice, opening it, gating a truck. A disabled button
 * alone leaves the clerk unable to tell "working" from "hung", and a second
 * press in that gap is the one thing nobody wants. So the page is blurred and
 * blocked, and one card says what is happening.
 *
 * AND THERE IS ALWAYS A WAY OUT. A network that drops, an API that never
 * answers, a page that never loads: a card that cannot be closed would hold the
 * clerk hostage. With `onClose`, the card has an × and Esc closes it; the
 * caller decides what closing means (stop waiting, stay here) and must leave
 * the clerk somewhere safe to try again. Past 15 seconds the card says it is
 * taking longer than usual.
 *
 * Children go under the text: the gate Save puts its "Stop waiting" there.
 */
export function BusyOverlay({ title, message, onClose, children }: {
  title: string;
  message?: React.ReactNode;
  /** Close the card: stop waiting. Also bound to Esc. */
  onClose?: () => void;
  children?: React.ReactNode;
}) {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className="gecko-loading-overlay" role="alertdialog" aria-modal="true" aria-busy="true"
      aria-label={title}>
      <div className="gecko-gate-saving gecko-busy-card">
        {onClose && (
          <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-icon gecko-btn-sm gecko-busy-close" onClick={onClose}
            aria-label="Stop waiting" title="Stop waiting (Esc)">
            <Icon name="x" size={14} />
          </button>
        )}
        <span className="gecko-spinner gecko-spinner-lg" />
        <div className="gecko-gate-saving-title">{title}</div>
        {message && <div className="gecko-cell-meta" role="status" aria-live="polite">{message}</div>}
        {slow && onClose && (
          <div className="gecko-gate-saving-note">
            This is taking longer than usual. Close this (× or <kbd className="gecko-kbd">Esc</kbd>) to go back and try again.
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
