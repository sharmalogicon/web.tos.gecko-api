/**
 * Fails when a report card's title or description holds an HTML entity.
 *
 * `ReportCard` prints these strings as text, so `&rsquo;` inside a JS string
 * shows up literally on the card (owner, 2026-12-09). Write the punctuation
 * itself (’ “ ”) or plain ASCII quotes. Entities belong only inside JSX.
 *
 * Run: npm run check:report-text
 */
import { ACCOUNTS_REPORTS, OPERATIONAL_REPORTS } from '../src/lib/reports-catalog';

const ENTITY = /&[a-zA-Z]+;|&#[0-9]+;/;

const bad = [...OPERATIONAL_REPORTS, ...ACCOUNTS_REPORTS].flatMap(r =>
  (['title', 'description'] as const)
    .filter(field => ENTITY.test(r[field] ?? ''))
    .map(field => `${r.id}.${field}: ${r[field]}`));

if (bad.length > 0) {
  console.error(`HTML entities in report text (write the character instead):\n  ${bad.join('\n  ')}`);
  process.exit(1);
}
console.log(`Report text OK: ${OPERATIONAL_REPORTS.length + ACCOUNTS_REPORTS.length} reports, no HTML entities.`);
