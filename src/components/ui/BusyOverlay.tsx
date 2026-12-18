"use client";
import React from 'react';

/**
 * A SLOW STEP, SAID ON ONE SMALL CARD OVER THE PAGE.
 *
 * For the few seconds between pressing a button and the next page showing:
 * publishing a cash invoice, opening it, gating a truck. A disabled button
 * alone leaves the clerk unable to tell "working" from "hung", and a second
 * press in that gap is the one thing nobody wants. So the page is blurred and
 * blocked, and one card says what is happening.
 *
 * Children go under the text: the gate Save puts its "Stop waiting" there.
 */
export function BusyOverlay({ title, message, children }: {
  title: string;
  message?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="gecko-loading-overlay" role="alertdialog" aria-modal="true" aria-busy="true"
      aria-label={title}>
      <div className="gecko-gate-saving">
        <span className="gecko-spinner gecko-spinner-lg" />
        <div className="gecko-gate-saving-title">{title}</div>
        {message && <div className="gecko-cell-meta" role="status" aria-live="polite">{message}</div>}
        {children}
      </div>
    </div>
  );
}
