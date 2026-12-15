"use client";
import React, { useState } from 'react';

/**
 * THE time control for this app: HH:mm on a 24-hour clock, everywhere.
 *
 * A native <input type="time"> draws AM/PM or 24-hour from the viewer's OS
 * locale, not from the page, so the same gate screen read "02:30 PM" on one
 * PC and "14:30" on the next (owner 2026-12-15: 24-hour only, gate pages
 * first). No attribute switches that off, so this is a text box that only
 * takes a 24-hour time.
 *
 * What the clerk types is kept as typed while they type, and read when they
 * leave the box: "8" is 08:00, "830" is 08:30, "1745" and "17.45" are 17:45.
 * `onChange` hears only a whole time or '' — never "8:" — so a caller's value
 * is always something it can send. A time that is not one (25:00, 12:61) is
 * marked and left for the clerk to fix rather than quietly replaced.
 * Arrow up / down step the minute (Shift: the hour), wrapping at midnight.
 */

export interface TimeFieldProps {
  /** 'HH:mm' or ''. */
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  /** Marks the box as invalid, to match .gecko-input-error on other fields. */
  invalid?: boolean;
  className?: string;
  id?: string;
  'aria-label'?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A typed time as 'HH:mm', '' for blank, or null when it is not a time. */
export function readTime(text: string): string | null {
  const t = text.trim();
  if (!t) return '';
  let h: number;
  let m: number;
  const parts = t.match(/^(\d{1,2})\s*[:.h]\s*(\d{1,2})$/i);
  if (parts) {
    h = Number(parts[1]);
    m = Number(parts[2]);
  } else if (/^\d{1,4}$/.test(t)) {
    // 1-2 digits are the hour; 3-4 digits are HMM / HHMM.
    h = Number(t.length <= 2 ? t : t.slice(0, t.length - 2));
    m = t.length <= 2 ? 0 : Number(t.slice(-2));
  } else {
    return null;
  }
  return h <= 23 && m <= 59 ? `${pad(h)}:${pad(m)}` : null;
}

/** `value` moved by `minutes`, wrapping round midnight; from 00:00 when blank. */
function step(value: string, minutes: number): string {
  const [h, m] = (value || '00:00').split(':').map(Number);
  const total = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

export function TimeField({
  value, onChange, disabled, invalid, className, id, 'aria-label': ariaLabel,
}: TimeFieldProps) {
  const [draft, setDraft] = useState(value);
  // The value this draft was taken from: when the caller changes it (a reset,
  // "Today", a reload), the box shows the new one. Adjusted during render, not
  // in an effect, so the stale time is never painted.
  const [from, setFrom] = useState(value);
  if (from !== value) {
    setFrom(value);
    setDraft(value);
  }

  const bad = readTime(draft) === null;

  const commit = () => {
    const read = readTime(draft);
    if (read === null) return;            // leave it marked for the clerk
    setDraft(read);
    if (read !== value) onChange(read);
  };

  const nudge = (minutes: number) => {
    const next = step(readTime(draft) || value, minutes);
    setDraft(next);
    onChange(next);
  };

  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      maxLength={5}
      placeholder="HH:mm"
      aria-label={ariaLabel}
      aria-invalid={invalid || bad || undefined}
      title="24-hour time, HH:mm"
      className={[className, invalid || bad ? 'gecko-input-error' : ''].filter(Boolean).join(' ')}
      value={draft}
      disabled={disabled}
      onChange={e => {
        const text = e.target.value.replace(/[^\d:.]/g, '');
        setDraft(text);
        // A complete time is heard at once, so a Save pressed straight after
        // typing it (without leaving the box) still sends it.
        const read = readTime(text);
        if (read && /^\d{1,2}[:.]\d{2}$|^\d{4}$/.test(text) && read !== value) onChange(read);
        if (text === '' && value !== '') onChange('');
      }}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter') commit();
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          nudge((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 60 : 1));
        }
      }}
    />
  );
}
