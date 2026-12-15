/**
 * WHICH SCREENS GECKO SERVES. One answer, everywhere.
 *
 * There used to be two editions — a `pilot` build for KORAKIT and a `full` one
 * for development — chosen from NODE_ENV. That meant `npm run dev` showed every
 * screen while production showed a subset, so what a developer saw was never
 * what the customer saw. It is how the June reports sat inside every production
 * build for days with nobody able to reach them.
 *
 * KORAKIT is switching their desktop OFF. There is no pilot and no second
 * edition: these lists apply in development exactly as they apply in
 * production, so the local copy IS the live copy.
 *
 * A screen is served when it is on LIVE_PATHS (or EXACT_PATHS) and not on
 * BLOCKED_PATHS. Bind a screen to the API, then add it here — in that order.
 *
 * One list drives three things: the sidebar (AppShell), the route guard
 * (src/proxy.ts), and the page a user lands on after signing in.
 */

/**
 * Live screens. A path and everything under it (detail pages, /new) is served.
 *
 * `/compare/june` is deliberately NOT here. Those are the June 2026 screens on
 * MOCK data — invented bookings, invented amounts — kept as the reference the
 * rebuilds are read against. KORAKIT is live, and a screen full of invented
 * numbers that nobody can tell are invented is worse than no screen. Add
 * '/compare' here for a local review session, and take it out again before the
 * next deploy.
 */
export const LIVE_PATHS: readonly string[] = [
  // The two dashboards that survived 2026-09-29, both bound since: every number
  // on them is counted by the server. Listed one by one rather than as
  // '/dashboard', which would also serve the ten retired fixture dashboards.
  '/dashboard/overview',
  '/dashboard/gate-traffic',
  // The yard map, bound 2026-10-30 (GET /api/tos/yard/map): every count on it
  // is the server's. It is served for EVERY depot because the route guard
  // cannot know the depot's settings — the page itself reads
  // yard.map_enabled and says the map is not turned on for a depot that has it
  // off, and the menu hides it there. See useYardSettings().
  '/dashboard/yard-glance',
  '/bookings',                   // register, /bookings/new, /bookings/[id]
  // Off the menu since 2026-10-01 — the depot has no barrier, so EIR-In
  // replaced it — but kept reachable as a fallback.
  '/gate/desk',
  '/gate/stock',
  '/gate/eir-in',                // the gate-in form: one truck, every box on it
  '/gate/eir-in-register',       // the register of past gate-ins
  // '/gate/eir-in-sept' RETIRED 2026-10-14. It was the plainer bound gate-in,
  // kept as a fallback, and it still raised BLIND GATE IN orders — which walk-in
  // replaced, and which the spec says must not appear on a gate screen at all.
  // It has no walk-in UI to convert it to, and nothing links to it, so the route
  // is closed rather than half-fixed. /gate/eir-in is the gate-in now.
  '/bookings/new-sept',
  '/gate/eir-out',               // the gate-out form, /gate/eir-out/[id] detail
  '/gate/eir-out-register',      // the register of past gate-outs
  '/gate/truck-in-register',     // trucks in to pick up: reprints, delete a truck-in (owner 2026-12-11)
  '/gate/holds',                 // holds board: active, released history, release
  '/gate/reefer-ops',            // reefer plug log, /new plug-in
  '/gate/yard-view',             // yard fill, areas, stock by type / customer / dwell
  '/units/container-inquiry',    // every box through the depot, one row each
  '/units/unit-inquiry',         // one box's story (?no=); /gate/container-status redirects here
  '/units/equipment-pool',       // stock pools: type × line × grade × condition
  '/billing/cash-window',
  '/billing/service-orders',     // the charge register, /api/revenue/charges
  '/billing/statement',          // one booking's charge lines and receipts (?orderNo=)
  '/billing/invoices',           // credit invoices: the register and one document
  '/billing/cash-bills',         // raise one: tick a customer's open cash charges
  '/billing/receipts',           // one cash receipt — Vector's Customer Cash Bill
  '/billing/unbilled',           // the billing worklist: orders, then their charge lines
  '/reports/operational',        // the report catalogue; each card says if it can run
  '/reports/accounts',
  '/reports/operational-api',    // the two reports that have real queries behind them
  '/reports/accounts-api',
  '/reports/adhoc-charges',     // every keyed (open-price) VAS price; GET /api/revenue/charges/adhoc
  '/reports/management',         // the catalogue from the API; /reports/management/[key] runs one
  '/tariff/plans',               // schedules, /tariff/plans/new, /tariff/plans/[id]
  // MANY CUSTOMERS' SPECIAL PRICES FROM ONE WORKBOOK — bound 12 Nov 2026 to
  // /api/revenue/tariffs/multi-customer/*. Listed here the same day it was
  // built: the guard answers 200 with a "Not available" page, so a screen left
  // out of this list is not broken in any way a status check would show — it is
  // simply gone, and the menu drops it too (visibleNav asks isPathAvailable
  // BEFORE needsPermission). That is exactly how /config/users shipped
  // unreachable. Also behind revenue.import.manage, and Confirm additionally
  // behind revenue.tariff.approve.
  '/tariff/multi-customer',
  '/masters/customers',
  '/masters/vessels',            // list, /new, /[code], and the schedule
  '/masters/container-types',
  '/masters/order-types',
  '/masters/charge-codes',
  '/masters/haulier-charge-terms',
  '/masters/holds',
  '/masters/lines',
  '/masters/lookups',
  '/masters/yards',
  // The yard's work, bound 2026-10-30 (Phase 4): the forklift's job list, the
  // stock check and the per-block figures. Served for every depot and shown
  // only where yard.map_enabled is on, like the two screens above.
  '/yard/jobs',
  '/yard/checks',
  '/yard/kpis',
  // Phase 5: the depot's machines (what can lift what), pre-staging (what is
  // leaving soon and what is on top of it), and the yard in three dimensions.
  '/yard/equipment',
  '/yard/prestage',
  '/yard/3d',
  '/config/system-params',
  // The block layout on the server, bound 2026-10-30: blocks, where they sit on
  // the map, and the slots generated from them, all in gecko_master org.yard_*.
  // Nothing of it is in localStorage any more. Served for every depot, shown
  // only where yard.map_enabled is on — same rule as /dashboard/yard-glance.
  '/config/yard-zones',
  '/masters/ports',
  '/masters/commodities',
  '/masters/locations',
  '/masters/seal-series',
  '/masters/countries',
  '/masters/public-holidays',
  '/config/gate-hours',          // weekly windows, one-off dates, holidays read-only
  // WHO MAY SIGN IN, AND WHAT THEY MAY DO — bound 7 Nov 2026 to gecko_identity
  // (/api/users, /api/roles, /api/permissions). These two were rewritten off
  // their fixture data in the same commit but never added here, so the guard
  // answered "Not available" and the menu dropped them: built, bound, and
  // unreachable. Being served is necessary, not sufficient — both are also
  // behind admin.user.manage / admin.role.manage (needsPermission, AppShell).
  '/config/users',               // the register, the drawer, the password reset
  '/config/roles',               // the role list, and /config/roles/[id]
];

/**
 * Screens that sit UNDER a live prefix but must not be served.
 *
 * These still render fixture data — invented customers, invented amounts — and
 * save nothing. KORAKIT is live, so an invented number is worse than a missing
 * screen: nobody can tell it is invented until they have acted on it. Take an
 * entry out the day its page is bound.
 */
export const BLOCKED_PATHS: readonly string[] = [
  // Still a hardcoded array of invented credit notes. The API gained invoices
  // on 2026-10-07 (GET /api/revenue/invoices, /{id}, POST /invoices/send) and
  // '/billing/invoices' was unblocked with them — but there is still no
  // credit-note endpoint, and on a LIVE cutover an invented credit note is
  // worse than a missing screen. Take this out the day it is bound.
  '/billing/credit-notes',
];

/**
 * Served EXACTLY — not their children. The masters hub is live, but some pages
 * under /masters are not, so '/masters' cannot go in the prefix list above.
 */
export const EXACT_PATHS: readonly string[] = [
  '/masters',                    // hub: link-only tiles to the live masters
  // Reached from the account menu, not the sidebar: it is the signed-in
  // person's own preferences, not a depot screen. The depot's rules are
  // Configuration.
  '/settings',
];

/** Pages always served: sign-in, the root redirect, and the guard's own page. */
const ALWAYS_ALLOWED: readonly string[] = ['/login', '/not-available'];

function underAny(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some(p => path === p || path.startsWith(p + '/'));
}

/** Is this page path served? The guard and the menu both ask this, and only this. */
export function isPathAvailable(path: string): boolean {
  if (path === '/' || path === '') return true;
  if (underAny(path, ALWAYS_ALLOWED)) return true;
  if (EXACT_PATHS.includes(path)) return true;
  if (underAny(path, BLOCKED_PATHS)) return false;
  return underAny(path, LIVE_PATHS);
}

/** Where a signed-in user lands: the screen the depot works in all day. */
export const LANDING_PATH = '/gate/eir-in';
