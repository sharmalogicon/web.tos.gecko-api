"use client";
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api/problem';

/**
 * THE GATE SAVE, WAITED FOR ON ONE CLEAR SCREEN.
 *
 * A gate Save gates every box, may raise a walk-in booking, waits for the cash
 * window and issues the receipt: seconds, not milliseconds. This hook owns that
 * wait, so Gate In and Gate Out say the same thing while it runs:
 *
 * - the overlay text changes with TIME, never with progress. Nothing here says
 *   "payment taken" until the API has answered, because nothing here knows;
 * - ONE answer is retried by itself: the cash window not having heard of the
 *   new order yet. That is our own timing, not the clerk's problem. Every other
 *   refusal, 5xx, timeout or lost connection comes back at once, as before;
 * - the clerk can STOP WAITING (Cancel, or Esc). The request is abandoned
 *   in the browser, but the server may already have done the work, so the
 *   caller keeps its idempotency key: Save again replays the first answer and
 *   cannot gate the truck or take the money twice.
 */

/** The 409 title the cash window answers with while it catches up. Exact match only. */
export const CASH_WINDOW_NOT_READY = 'The cash window has not heard of the new order yet.';
/** How long to wait before each automatic resend, and how many resends at most. */
const RETRY_DELAY_MS = 3000;
const MAX_RETRIES = 3;

/** The code of the problem a cancelled wait is reported with. */
export const SAVE_CANCELLED = 'SAVE_CANCELLED';

export type GateSaveOutcome<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'failed'; error: unknown }
  | { kind: 'cancelled'; error: ApiError }
  /** A second press while the first Save is still running: nothing was sent. */
  | { kind: 'busy' };

/** Whether this answer is the one, and only one, that is retried automatically. */
export function isCashWindowNotReady(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && e.title.trim() === CASH_WINDOW_NOT_READY;
}

/** The problem shown when the clerk stops waiting: says what may have happened, and that Save again is safe. */
export function cancelledProblem(what: string): ApiError {
  const detail = `You stopped waiting, but the server may already have ${what}. `
    + 'Press Save again: it repeats the same Save, so nothing is done or charged twice.';
  return new ApiError(0, detail, {}, SAVE_CANCELLED, 'Save stopped before an answer came back', detail);
}

const abortError = () => new DOMException('The Save was cancelled.', 'AbortError');

/** Waits, or rejects at once when the clerk cancels. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    const t = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(t); reject(abortError()); };
    signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * The send loop on its own, without React: send, and resend after a pause for
 * the cash-window answer only, at most MAX_RETRIES times. Stops at once, with
 * `aborted`, when the signal fires — between sends or during one.
 */
export async function sendWithRetry<T>(
  send: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  onRetry: (n: number) => void,
  delayMs = RETRY_DELAY_MS,
): Promise<{ kind: 'ok'; value: T } | { kind: 'failed'; error: unknown } | { kind: 'aborted' }> {
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return { kind: 'ok', value: await send(signal) };
      } catch (e) {
        if (signal.aborted) throw e;
        if (!isCashWindowNotReady(e) || attempt >= MAX_RETRIES) return { kind: 'failed', error: e };
        onRetry(attempt + 1);
        await pause(delayMs, signal);
      }
    }
  } catch (e) {
    return signal.aborted ? { kind: 'aborted' } : { kind: 'failed', error: e };
  }
}

interface RunOptions {
  /** Money is being taken: the text talks about billing. */
  money: boolean;
  /** For the cancelled message: what the server may already have done. */
  what: string;
}

export function useGateSave() {
  const [active, setActive] = useState(false);
  const [money, setMoney] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  /** Which automatic resend is under way (1..3), or 0 for the first attempt. */
  const [retry, setRetry] = useState(0);
  /**
   * The guard against a double click. State is too slow for it: two clicks in
   * one frame both see `saving === false`. A ref is set before the first await.
   */
  const busy = useRef(false);
  const controller = useRef<AbortController | null>(null);

  // The clock behind the text. It only runs while a Save is waiting.
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);

  const cancel = useCallback(() => controller.current?.abort(), []);

  // Esc stops waiting, as the Cancel button does.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, cancel]);

  // Leaving the page abandons the wait; nothing is left retrying behind it.
  useEffect(() => () => controller.current?.abort(), []);

  /**
   * Sends the Save, resending it for the cash-window answer only.
   *
   * `send` must send the SAME body with the SAME idempotency key every time it is
   * called: the resend is the same Save, not a new one.
   */
  const run = useCallback(async <T,>(send: (signal: AbortSignal) => Promise<T>, opts: RunOptions)
    : Promise<GateSaveOutcome<T>> => {
    if (busy.current) return { kind: 'busy' };
    busy.current = true;
    const ac = new AbortController();
    controller.current = ac;
    const t0 = Date.now();
    setMoney(opts.money); setStartedAt(t0); setNow(t0); setRetry(0); setActive(true);
    try {
      const got = await sendWithRetry(send, ac.signal, setRetry);
      return got.kind === 'aborted' ? { kind: 'cancelled', error: cancelledProblem(opts.what) } : got;
    } finally {
      busy.current = false;
      if (controller.current === ac) controller.current = null;
      setActive(false);
      setRetry(0);
    }
  }, []);

  const elapsed = Math.max(0, now - startedAt) / 1000;
  const message = retry > 0
    ? `Billing is still preparing this order. Trying again (${retry} of ${MAX_RETRIES})…`
    : elapsed >= 15
      ? 'This is taking longer than usual. Nothing is lost; please wait.'
      : elapsed >= 5
        ? (money ? 'Still waiting for billing. Please do not close this page.' : 'Still working. Please do not close this page.')
        : (money ? 'Checking the charges with billing…' : 'Recording the gate transactions…');

  /** True from the first press until the answer: checked before minting a key, so a double click cannot mint two. */
  const isBusy = useCallback(() => busy.current, []);

  return { active, message, run, cancel, isBusy };
}

/**
 * The overlay over the page while a gate Save waits. It blocks the page and a
 * second click, and offers the one way out: stop waiting (Cancel or Esc).
 */
export function GateSaveOverlay({ title, message, onCancel }: {
  title: string; message: string; onCancel: () => void;
}) {
  return (
    <div className="gecko-loading-overlay" role="alertdialog" aria-modal="true" aria-live="assertive"
      aria-label={title}>
      <div className="gecko-gate-saving">
        <span className="gecko-spinner gecko-spinner-lg" />
        <div className="gecko-gate-saving-title">{title}</div>
        <div className="gecko-cell-meta" role="status">{message}</div>
        <div className="gecko-gate-saving-cancel">
          <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm" onClick={onCancel}>
            Stop waiting
          </button>
          <span className="gecko-cell-meta">or press <kbd className="gecko-kbd">Esc</kbd></span>
        </div>
        <div className="gecko-gate-saving-note">
          If you stop, the Save may still finish at the server. Save again is safe: it is never done or charged twice.
        </div>
      </div>
    </div>
  );
}
