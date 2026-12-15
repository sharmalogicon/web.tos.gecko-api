"use client";
import React from 'react';
import type { VasOption } from '@/lib/api/gate-trips';
import { isVasSellable } from '@/lib/api/gate-trips';

/**
 * The value-added services that can be sold on this box, priced.
 *
 * The menu and its prices come from the same quote that priced the row
 * (§23.2a), so ticking one re-quotes and the item's line moves into what is
 * due. It is offered only where the movement offers it — an empty drop-off or
 * a pick-up — so a full drop-off simply has none and the panel does not appear.
 *
 * An item no tariff prices is shown GREYED with "no price" rather than hidden.
 * A clerk looking for washing needs to know it exists and why it cannot be
 * sold; a missing line only looks like a bug. Ticking one would block the
 * receipt, so it cannot be ticked.
 */
export function VasPanel({ menu, ticked, disabled, currency, onToggle }: {
  menu: VasOption[];
  ticked: string[];
  disabled: boolean;
  currency: string;
  onToggle: (chargeCode: string) => void;
}) {
  if (menu.length === 0) return null;

  return (
    <div className="gecko-table-card gecko-vas-table-card">
      <table className="gecko-table gecko-table-compact gecko-vas-table">
        <thead>
          <tr>
            <th className="gecko-vas-tick-col" aria-label="Sell" />
            <th>Service</th>
            <th className="gecko-num">Price</th>
          </tr>
        </thead>
        <tbody>
          {menu.map(v => {
            const sellable = isVasSellable(v);
            /** Already on the booking statement: collected from there, never ticked here too. */
            const there = !!v.onStatement;
            const on = !there && ticked.includes(v.chargeCode);
            const id = `vas-${v.chargeCode}`;
            return (
              <tr key={v.chargeCode}
                className={`${sellable ? '' : 'gecko-vas-row-unpriced'}${on ? ' gecko-vas-row-on' : ''}`.trim() || undefined}>
                <td className="gecko-vas-tick-col">
                  <input id={id} type="checkbox" className="gecko-checkbox"
                    checked={on} disabled={disabled || !sellable || there}
                    onChange={() => onToggle(v.chargeCode)} />
                </td>
                {/* The whole name is the label, so the row is one target rather
                    than a checkbox a clerk has to hit exactly. */}
                <td>
                  <label htmlFor={id} className="gecko-vas-label">
                    <span className="gecko-text-mono gecko-mono-strong">{v.chargeCode}</span>
                    {v.chargeName && <span className="gecko-vas-name">{v.chargeName}</span>}
                    {/* A label only: the service the depot usually charges. It
                        is never pre-ticked — the clerk ticks it when it is done. */}
                    {v.isDefault && (
                      <span className="gecko-badge gecko-badge-gray gecko-badge-xs"
                        title="The service this order type usually charges. Tick it when the service is done.">
                        default
                      </span>
                    )}
                  </label>
                </td>
                <td className="gecko-num gecko-text-mono">
                  {there
                    ? <span className="gecko-badge gecko-badge-success gecko-badge-xs"
                        title="The booking statement already carries it for this box and move; it is collected from there.">
                        on the statement
                      </span>
                    : sellable
                      ? `${v.currencyCode || currency} ${v.total.toFixed(2)}`
                      : <span className="gecko-cell-meta">no price</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
