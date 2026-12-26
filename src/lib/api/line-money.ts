/**
 * ONE CHARGE LINE'S MONEY, THE WAY THE SERVER BILLS IT.
 *
 * Since 2026-12-22 a line's total incl. VAT is the nearest WHOLE BAHT; before
 * VAT = total / (1 + rate); VAT = what is left (CashQuoter.NetAndTax). A
 * preview that worked VAT out to the satang showed ฿1,400.01 for 2 × 654.21
 * and the server billed ฿1,400.00. Every price PREVIEW goes through here; no
 * screen works VAT out itself, and nothing here changes what is sent.
 */

/** Rounds half up at d decimals; the toFixed removes the browser's floating-point dust first. */
const roundTo = (n: number, d: number) => {
  const f = 10 ** d;
  return Math.round(Number((n * f).toFixed(6))) / f;
};

/**
 * One charge line's money, by the server's own rule (CashQuoter.NetAndTax, owner 2026-12-22):
 * total incl. VAT = nearest whole baht; before VAT = total / (1 + rate); VAT = what is left.
 * No VAT: only satang rounding. Under one baht: satang.
 * `exact` is quantity x price BEFORE any rounding. For prices of 0 or more.
 */
export function lineMoney(exact: number, taxRatePct: number): { net: number; tax: number; total: number } {
  if (!taxRatePct) { const net = roundTo(exact, 2); return { net, tax: 0, total: net }; }
  const factor = 1 + taxRatePct / 100;
  const gross = exact * factor;
  if (gross < 1) {
    const net = roundTo(exact, 2); const total = roundTo(gross, 2);
    return { net, tax: roundTo(total - net, 2), total };
  }
  const total = roundTo(gross, 0);
  const net = roundTo(total / factor, 2);
  return { net, tax: roundTo(total - net, 2), total };
}
