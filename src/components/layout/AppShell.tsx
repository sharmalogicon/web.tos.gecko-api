"use client";

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from '@/lib/auth/session';
import { companyLabel } from '@/lib/api/org';
import { FacilityProvider, useFacility } from '@/lib/api/facility';
import { useYardSettings } from '@/lib/api/yard-map';
import { Icon } from '../ui/Icon';
import { UserMenu } from './UserMenu';
import { ToastProvider } from '../ui/Toast';
import { AskGeckoProvider } from '../ai/AskGeckoWidget';
import { isPathAvailable } from '@/lib/edition';
import { RIGHTS } from '@/lib/auth/rights';

// Page-title / breadcrumb derivation from the NAV tree. Single source of truth:
// browser tab title and in-app header both come from here. Future pages added
// to NAV inherit titles automatically.
function titleCaseSegment(s: string) {
  return s.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * WHICH MODULE A PAGE BELONGS TO: the one that LINKS it.
 *
 * It used to be the module whose id matched the first path segment, which is
 * right for most pages and wrong for every page a group borrows: Container
 * Inquiry sits under Gate & Yard at /units/container-inquiry, and the yard's
 * work screens live at /yard/... under Gate & Yard and Dashboard. Those got no
 * breadcrumb and no highlighted group at all.
 *
 * The longest matching child wins, which is the same rule the sidebar uses to
 * decide which link is active. The id lookup stays as the fall-back, so a page
 * that is in no menu (a detail route of a hidden screen) reads as it did.
 */
function moduleOf(path: string): NavModule | undefined {
  const linked = NAV.filter(m => m.children.some(c => path === c.path || path.startsWith(c.path + '/')));
  if (linked.length > 0) {
    return linked.reduce((best, m) => {
      const longest = (mod: NavModule) => Math.max(...mod.children
        .filter(c => path === c.path || path.startsWith(c.path + '/')).map(c => c.path.length));
      return longest(m) > longest(best) ? m : best;
    });
  }
  return NAV.find(m => m.id === path.split('/').filter(Boolean)[0]);
}

function useNavMatch(pathname: string | null) {
  return useMemo(() => {
    const path = pathname ?? '/';
    const segments = path.split('/').filter(Boolean);

    // Root
    if (segments.length === 0) {
      return { pageTitle: 'Workspace', breadcrumbs: ['Workspace'] };
    }

    const mod = moduleOf(path);
    if (!mod) {
      // Route not in NAV (e.g. /404, /unauth). Title-case the first segment.
      const label = titleCaseSegment(segments[0]);
      return { pageTitle: label, breadcrumbs: [label] };
    }

    // Longest-prefix-matching child (same algorithm the sidebar uses for highlighting).
    const matches = (mod.children ?? []).filter(c =>
      path === c.path || path.startsWith(c.path + '/')
    );
    const child = matches.length
      ? matches.reduce((longest, c) => c.path.length > longest.path.length ? c : longest)
      : null;

    if (!child) {
      return { pageTitle: mod.label, breadcrumbs: [mod.label] };
    }

    // Exact child match (list page or static child).
    if (path === child.path) {
      return { pageTitle: child.label, breadcrumbs: [mod.label, child.label] };
    }

    // Deeper path: detail page under the child. Surface the trailing segment
    // (booking number, IMO, invoice id) so the tab title and breadcrumb stay distinct.
    const remainder = path.slice(child.path.length).replace(/^\/+/, '');
    const raw = decodeURIComponent(remainder.split('/').filter(Boolean).pop() || '');
    // A surrogate GUID (tariff schedule, booking) means nothing to an operator — say "Detail".
    const detail = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) ? 'Detail' : raw;
    return {
      pageTitle: detail || child.label,
      breadcrumbs: [mod.label, child.label, detail].filter(Boolean),
    };
  }, [pathname]);
}

/**
 * Dashboards taken out of the menu on 2026-09-29.
 *
 * Every one of them renders fixture numbers, and none has an aggregate endpoint
 * behind it (ui-page-inventory group B: the KPI/accounts/billing dashboards all
 * need new API work). A menu full of convincing invented figures is worse than a
 * short menu, so only Overview and Gate & Traffic stay.
 *
 * The page files and routes are untouched — type a URL and you still get them,
 * which is what we want while reviewing. Move an entry back into NAV the day its
 * endpoint exists, and into LIVE_PATHS once it is actually live.
 *
 * Note this is NOT a permissions decision: see the comment on VISIBLE_NAV.
 *
 *   yard-glance    Yard at a Glance        /dashboard/yard-glance
 *   voyage-dash    Voyage & Vessel         /dashboard/voyage
 *   dwell-time     Container Dwell Time    /dashboard/dwell-time    (already retired 2026-05-13)
 *   accounts-dash  Accounts & Revenue      /dashboard/accounts
 *   billing-health Billing Health          /dashboard/billing-health
 *   edi-dash       EDI & Partners          /dashboard/edi
 *   cfs-ops        CFS Operations          /dashboard/cfs-ops
 *   special-cargo  Reefer & Special Cargo  /dashboard/special-cargo
 *   customs-dash   Customs & Holds         /dashboard/customs
 *   kpi            Productivity & KPI      /dashboard/kpi
 */

/**
 * HIDDEN FROM THE MENU 2026-10-03, at his request. The pages and routes are
 * untouched — each still answers on its URL — they are simply not offered while
 * the menu is narrowed to what KORAKIT actually works in. Put a line back to
 * bring one back.
 *
 *   Gate & Yard    Gate Appointments  /gate/appointments
 *                  Gate Kiosk         /gate/kiosk
 *                  Yard Plan          /gate/yard-view
 *                  Reefer Operations  /gate/reefer-ops
 *                  Moves Planner      /gate/moves-planner
 *   CFS            whole group — stuffing, stripping, LCL cargo, tally
 *   Units & Equip. whole group — unit inquiry, equipment pool, EDI inquiry
 *   Billing        invoices, credit notes — both still fixture data, and the
 *                  API has no invoice endpoint. The other four came back on
 *                  the menu 2026-10-05.
 *   Configuration  Gate Slot Capacity /config/gate-slots
 *                  Operating Hours    /config/gate-hours
 *                  EDI Partners       /config/edi-partners
 *                  Auto-Gate (OCR)    /config/auto-gate
 *                  Notifications      /config/integrations
 *                  Approval Workflows /config/approval-workflows
 */
interface NavChild {
  id: string;
  label: string;
  path: string;
  /**
   * ONLY FOR A DEPOT THAT HAS THE YARD MAP ON (`yard.map_enabled`).
   *
   * Not a permission: see the note on VISIBLE_NAV. It is the depot's own
   * setting, and the two tenants on this build differ on it — GECKO draws its
   * yard in blocks, KORAKIT locates boxes by an area code and has no blocks at
   * all, so for KORAKIT these screens would be an empty canvas. Switching
   * depot in the header re-reads it.
   */
  needsYardMap?: boolean;
  /**
   * A RIGHT THE API ITSELF ENFORCES — the narrow exception to the rule below.
   *
   * The note on `visibleNav` rules out permission-gating the menu, and it is
   * right about almost every entry: there is no permission for "the dashboard",
   * so inventing one would claim an enforcement that does not exist.
   *
   * These two entries are the case it does not cover. `/api/users` and
   * `/api/roles` answer **403** to anyone without `admin.user.view` /
   * `admin.role.view` — verified against the running API — so the right is
   * real, published by `GET /api/permissions`, and already decides whether the
   * screen can show anything at all. Left in the menu, it offers a gate clerk
   * a link to a page that can only tell them no.
   *
   * So: only ever a code the API refuses on, never one invented to tidy a menu.
   *
   * ONE RIGHT PER BUTTON (owner 2026-12-26) widened it: every page with a
   * View right in the rights table carries it here (from RIGHTS), the "screen
   * only" ones included — those exist precisely so the screen hides itself.
   * A page with no View right ("no right needed") carries none.
   */
  needsPermission?: string;
  /**
   * The same rule for a FAMILY of rights with one screen: shown when the user
   * holds any code starting with this prefix. Management Reports has one
   * permission per report (`tos.report.mgmt.v02` …) and the API filters the
   * catalogue by them, so a user holding none would see an empty page.
   */
  needsPermissionPrefix?: string;
}

interface NavModule {
  id: string;
  icon: string;
  label: string;
  children: NavChild[];
}

const NAV: NavModule[] = [
  { id: 'dashboard', icon: 'home', label: 'Dashboard',
    // Only the two dashboards we intend to make real (his call, 2026-09-29),
    // and since 2026-10-30 the yard map for the depots that have one. All three
    // are bound — the server counts every figure on them — so all three are in
    // LIVE_PATHS. The other ten are in HIDDEN_DASHBOARDS below.
    children: [
      { id: 'overview',       label: 'Overview',               path: '/dashboard/overview', needsPermission: RIGHTS.dashboardView },
      { id: 'gate-traffic',   label: 'Gate & Traffic',         path: '/dashboard/gate-traffic', needsPermission: RIGHTS.dashboardView },
      { id: 'yard-glance',    label: 'Yard at a Glance',       path: '/dashboard/yard-glance', needsYardMap: true, needsPermission: RIGHTS.yard.mapView },
      { id: 'yard-kpis',      label: 'Yard KPIs',              path: '/yard/kpis', needsYardMap: true, needsPermission: RIGHTS.yard.mapView },
      { id: 'yard-3d',        label: 'Yard 3D',                path: '/yard/3d', needsYardMap: true, needsPermission: RIGHTS.yard.mapView },
    ]
  },
  { id: 'bookings', icon: 'clipboardList', label: 'Bookings',
    children: [
      { id: 'booking-register', label: 'Booking Register', path: '/bookings', needsPermission: RIGHTS.booking.view },
      { id: 'booking-new',      label: 'New Booking',      path: '/bookings/new', needsPermission: RIGHTS.booking.create },
    ]
  },
  { id: 'gate', icon: 'truck', label: 'Gate & Yard',
    children: [
      // Live against gecko_tos (Phase 5). The screens below them are still mock.
      // Gate Desk is out of the menu (2026-10-01): KORAKIT has no barrier, so a
      // preflight-then-admit screen models a gate they do not operate. Recording
      // a gate-in now lives on EIR-In below. The route still resolves for anyone
      // who has it bookmarked, and nothing about it was deleted.
      { id: 'gate-stock', label: 'Yard Stock (live)', path: '/gate/stock', needsPermission: RIGHTS.yard.stockView },
      // Yard Stock knows only what is INSIDE. The inquiry knows every box that
      // has ever been through, which is what a clerk needs when asked where one
      // went (API 2026-10-08, GET /api/tos/containers).
      { id: 'container-inquiry', label: 'Container Inquiry', path: '/units/container-inquiry', needsPermission: RIGHTS.container.view },
      { id: 'eir-in', label: 'Gate In (EIR)', path: '/gate/eir-in', needsPermission: RIGHTS.gate.view },
      { id: 'eir-out', label: 'Gate Out (EIR)', path: '/gate/eir-out', needsPermission: RIGHTS.gate.view },
      // Trucks in to pick up a box: reprint their papers, delete a truck-in that
      // will not go ahead (owner 2026-12-11). The list answers 403 without gate view.
      { id: 'truck-in-register', label: 'Truck-IN Register', path: '/gate/truck-in-register', needsPermission: RIGHTS.gate.view },
      { id: 'eir-in-register', label: 'EIR-In Register', path: '/gate/eir-in-register', needsPermission: RIGHTS.gate.view },
      { id: 'eir-out-register', label: 'EIR-Out Register', path: '/gate/eir-out-register', needsPermission: RIGHTS.gate.view },
      { id: 'container-status', label: 'Container Status Update', path: '/gate/container-status' },
      // The yard's own work, for the depots that have a map (Phase 4). Jobs is
      // used on a handheld in a cab; the check is used on foot.
      { id: 'yard-jobs', label: 'Yard Jobs', path: '/yard/jobs', needsYardMap: true, needsPermission: RIGHTS.yard.jobView },
      { id: 'yard-checks', label: 'Yard Check', path: '/yard/checks', needsYardMap: true, needsPermission: RIGHTS.yard.checkView },
      // What is leaving soon, and what has to be dug out of the way first.
      { id: 'yard-prestage', label: 'Pre-staging', path: '/yard/prestage', needsYardMap: true, needsPermission: RIGHTS.yard.jobView },
    ]
  },
  { id: 'billing', icon: 'invoice', label: 'Billing',
    // Back on the menu 2026-10-05 (owner), and INVOICES joined them 2026-10-07
    // when the API gained GET /api/revenue/invoices, /{id} and
    // POST /invoices/send. They read in the order the money moves: the cash
    // window takes it, the charge register and the statement say what was
    // charged, Unbilled is what is waiting, and Invoices is what was sent.
    //
    // /billing/credit-notes stays OFF, and off LIVE_PATHS: still a fixture
    // array, and there is no credit-note endpoint of any kind. Add it the day
    // one exists.
    children: [
      // Cash Window and Charge Register are OFF the menu (owner, 2026-10-07).
      // Both still serve — the statement links to the cash window — they are
      // just not how a clerk starts. Restore these two lines to bring them back.
      { id: 'statement',       label: 'Booking Statement', path: '/billing/statement', needsPermission: RIGHTS.charge.view },
      { id: 'unbilled',        label: 'Unbilled Charges', path: '/billing/unbilled', needsPermission: RIGHTS.unbilled.view },
      // Customer Cash Bill is OFF the menu (owner, 2026-10-08) and still LIVE:
      // a clerk arrives at it from Cash Receipts ("New cash bill"), from the
      // Booking Statement and from Unbilled Charges ("New cash invoice"), which
      // is where they already are when they decide to raise one. Restore this
      // line to bring it back.
      // { id: 'cash-bills',   label: 'Customer Cash Bill', path: '/billing/cash-bills' },
      // The register of what was taken, wherever it was taken: gate, window or
      // cash bill. Every receipt link in Gecko lands under this path.
      { id: 'receipts',        label: 'Cash Receipts',    path: '/billing/receipts', needsPermission: RIGHTS.receipt.view },
      { id: 'invoices',        label: 'Invoices',         path: '/billing/invoices', needsPermission: RIGHTS.invoice.view },
    ]
  },
  { id: 'tariff', icon: 'tag', label: 'Tariffs',
    children: [
      { id: 'plans', label: 'Tariff Schedules', path: '/tariff/plans', needsPermission: RIGHTS.tariff.view },
      // Pricing many customers at once is its own job, not a mode of the
      // schedule editor: the file leaves the building between downloading it
      // and uploading it back, so it needs somewhere to return to.
      { id: 'multi-customer', label: 'Multi-Customer Upload', path: '/tariff/multi-customer',
        needsPermission: RIGHTS.import.manage },
      // Rate Cards and Free Time pages folded into Tariff Schedule editor tabs.
      // NAV entries hidden; routes preserved for deep-links and future admin views.
      // { id: 'rate-cards', label: 'Rate Cards', path: '/tariff/rate-cards' },
      // { id: 'free-time', label: 'Free Time & D&D Rules', path: '/tariff/free-time' },
    ]
  },
  { id: 'reports', icon: 'fileText', label: 'Reports',
    children: [
      { id: 'reports-operational', label: 'Operational Reports', path: '/reports/operational' },
      { id: 'reports-accounts',    label: 'Accounts Reports',    path: '/reports/accounts' },
      { id: 'reports-management',  label: 'Management Reports',  path: '/reports/management',
        needsPermissionPrefix: 'tos.report.mgmt.' },
      { id: 'reports-schedule',    label: 'Auto-Schedule Reports', path: '/reports/schedule' },
      // Every keyed (open-price) VAS price: the API answers 403 without the right.
      { id: 'reports-adhoc',       label: 'Ad-hoc Charges',      path: '/reports/adhoc-charges',
        needsPermission: RIGHTS.adhoc.view },
    ]
  },
  { id: 'config', icon: 'settings', label: 'Configuration',
    children: [
      { id: 'yard-zones',     label: 'Yard Zones & Blocks',  path: '/config/yard-zones', needsYardMap: true, needsPermission: RIGHTS.yardLayout.view },
      // What each machine can lift and how high: the reason a job can be
      // refused to a driver, so it belongs beside the depot's other rules.
      { id: 'yard-equipment', label: 'Yard Machines',        path: '/yard/equipment', needsYardMap: true, needsPermission: RIGHTS.yard.machineView },
      { id: 'roles',          label: 'Roles & Rights',       path: '/config/roles', needsPermission: RIGHTS.role.view },
      { id: 'users',          label: 'Users & Roles',        path: '/config/users', needsPermission: RIGHTS.user.view },
      { id: 'system-params',  label: 'System Parameters',    path: '/config/system-params', needsPermission: RIGHTS.setting.view },
    ]
  },
  // HIDDEN 2026-10-04 (owner). The June screens are still SERVED at
  // /compare/june — the booking rebuild was taken from them and they remain the
  // reference for the gate pages — they are just off the menu now that the
  // booking redesign is done. Restore this entry to bring the group back;
  // delete it and src/app/compare/ when the gate screens are settled too.

  { id: 'masters', icon: 'database', label: 'Master Data',
    children: [
      { id: 'masters-hub', label: 'Masters Overview', path: '/masters' },
      { id: 'customers', label: 'Customers', path: '/masters/customers', needsPermission: RIGHTS.customer.view },
      { id: 'lines', label: 'Shipping Lines', path: '/masters/lines', needsPermission: RIGHTS.line.view },
      { id: 'vessels', label: 'Vessels & Voyages', path: '/masters/vessels', needsPermission: RIGHTS.vessel.view },
      { id: 'vessel-schedule', label: 'Vessel Call Schedule', path: '/masters/vessels/schedule', needsPermission: RIGHTS.vesselCall.view },
      { id: 'container-types', label: 'ISO Container Types', path: '/masters/container-types', needsPermission: RIGHTS.containerType.view },
      { id: 'order-types', label: 'Work Order Types', path: '/masters/order-types', needsPermission: RIGHTS.orderType.view },
      { id: 'charge-codes', label: 'Charge Codes', path: '/masters/charge-codes', needsPermission: RIGHTS.chargeCode.view },
      { id: 'haulier-charge-terms', label: 'Haulier Charge Terms', path: '/masters/haulier-charge-terms', needsPermission: RIGHTS.haulierTerm.view },
      { id: 'seal-series', label: 'Seal Series', path: '/masters/seal-series', needsPermission: RIGHTS.seal.view },
      // HIDDEN 2026-05-13 — facility & yard hierarchy is now owned by the
      // visual editor at Configuration → Yard Zones & Blocks, which covers
      // both the registry and the spatial layout. Page file kept on disk.
      // { id: 'locations', label: 'Facility & Yard Locations', path: '/masters/locations' },
      { id: 'countries', label: 'Countries', path: '/masters/countries' },
      { id: 'ports', label: 'Ports & Locations (UN/LOCODE)', path: '/masters/ports', needsPermission: RIGHTS.port.view },
      { id: 'commodities', label: 'Commodity / HS Codes', path: '/masters/commodities', needsPermission: RIGHTS.commodity.view },
      { id: 'holds', label: 'Holds & Remarks', path: '/masters/holds', needsPermission: RIGHTS.holdCode.view },
      // Two View rights (code lists & mappings / grades, conditions & survey) and
      // the tax, movement and service-type tabs need none: the page hides its
      // own tabs, so the entry carries no single right.
      { id: 'lookups', label: 'Reference Codes', path: '/masters/lookups' },
    ]
  },
];

// Only the screens Gecko serves (src/lib/edition.ts). Modules left empty drop out.
// Full edition: NAV unchanged.
//
// SUPERSEDED IN PART (owner 2026-12-26, one right per button): every page now
// has a View right of its own, so entries carry it as `needsPermission` and a
// role without it does not see the link. The reasoning below still holds for
// what decides whether a screen SHIPS (the edition), and for buttons.
//
// WHY THE MENU IS NOT FILTERED BY PERMISSION. The obvious idea is to hang a
// required permission off each entry and let roles hide the rest. It does not
// work here, for two reasons:
//
//   1. The platform defines 57 permissions and not one of them is about a
//      dashboard — the closest is tos.report.view. Gating a screen on a
//      permission invented for the menu would be a lie about what the API
//      enforces.
//   2. The people looking at these screens are TENANT_OWNER (admin@korakit.com)
//      and hold nearly every permission, so a permission filter would hide
//      nothing from exactly the person we are trying to keep out of mock data.
//
// What decides whether a screen ships is whether the API can back it — not who
// is signed in. Permission-gating belongs on the ACTIONS inside a page
// (can()/canAt() already do that: the cash window hides waive behind
// revenue.charge.waive), not on the navigation.
//
// The menu asks exactly what the route guard asks, so a link is never shown for
// a page that would then refuse to load.
// The menu asks the SAME question the route guard asks. It used to test
// LIVE_PATHS alone, which ignored BLOCKED_PATHS — so a screen that was listed
// as live but blocked underneath (the June Gate In, the two mock reports) kept
// its menu entry and answered "Not available in this edition" when clicked.
// One function, one answer: a link is shown only if the path is actually served.
//
// THE ONE THING THE DEPOT DECIDES, not the build, is the yard map: a screen
// marked `needsYardMap` is offered only where `yard.map_enabled` is on. That is
// read per depot, so this cannot be a module constant any more — the menu is
// built inside the sidebar, which sits inside the FacilityProvider.
function visibleNav(
  yardMapEnabled: boolean,
  holds: (permission: string) => boolean,
  holdsAnyOf: (prefix: string) => boolean,
): NavModule[] {
  return NAV
    .map(m => ({
      ...m,
      children: m.children.filter(c =>
        isPathAvailable(c.path)
        && (!c.needsYardMap || yardMapEnabled)
        && (!c.needsPermission || holds(c.needsPermission))
        && (!c.needsPermissionPrefix || holdsAnyOf(c.needsPermissionPrefix))),
    }))
    .filter(m => m.children.length > 0);
}

function Sidebar({ collapsed, onToggle }: { collapsed: boolean, onToggle: () => void }) {
  const pathname = usePathname();
  const { company, branch } = useFacility();
  const wordmark = companyLabel(company) ?? branch?.displayName ?? 'Gecko';
  // The yard-map screens appear for the depots that have the map on. Until the
  // setting has been read it is off, so the entry arrives a moment late rather
  // than appearing and then vanishing.
  const { mapEnabled } = useYardSettings();
  // The two administration screens are offered only to accounts the API would
  // actually let in — see `needsPermission` on NavChild.
  const { can, canAnyOf } = useSession();
  const nav = useMemo(() => visibleNav(mapEnabled, can, canAnyOf), [mapEnabled, can, canAnyOf]);
  // Who is signed in, and signing out, both belong to the account menu at the
  // foot of this sidebar now — the row that showed them is that menu's trigger.
  // The group to highlight and open: the one that links this page (see
  // moduleOf), not whatever the first path segment happens to be called.
  const activeModule = moduleOf(pathname ?? '/')?.id ?? (pathname ? pathname.split('/')[1] : 'dashboard');
  
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set([activeModule]));

  // Open the group of the module we just navigated into (adjust state during render,
  // not in an effect — https://react.dev/learn/you-might-not-need-an-effect).
  const [seenModule, setSeenModule] = useState(activeModule);
  if (activeModule !== seenModule) {
    setSeenModule(activeModule);
    if (activeModule) setOpenGroups(prev => new Set([...prev, activeModule]));
  }

  const toggleGroup = (id: string) => {
    const next = new Set(openGroups);
    next.has(id) ? next.delete(id) : next.add(id);
    setOpenGroups(next);
  };

  return (
    <aside className={`gecko-sidebar ${collapsed ? 'gecko-sidebar-collapsed' : ''}`} style={{ position: 'fixed', top: 0, bottom: 0, left: 0, zIndex: 40 }}>
      <div className="gecko-sidebar-brand">
        <div className="gecko-logo" style={{ background: 'var(--gecko-primary-600)' }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 12h4l3-9 4 18 3-9h4"/>
          </svg>
        </div>
        {!collapsed && (
          <div className="gecko-brand-wordmark">
            {/* The operator's own name, from the company the selected depot
                trades as, then the depot's own name, then the product. Two
                tenants share this build, so the fall-back must never be one of
                THEIR names — 'Gecko' here is the product wordmark. */}
            <span className="gecko-logo-text" title={wordmark}>{wordmark}</span>
            <span className="gecko-brand-wordmark-line">TOS</span>
          </div>
        )}
      </div>

      <nav className="gecko-sidebar-nav" role="navigation" aria-label="Main navigation" style={{ overflowY: 'auto' }}>
        {nav.map((mod) => {
          const isActiveMod = activeModule === mod.id;
          const isOpen = openGroups.has(mod.id);
          return (
            <div key={mod.id}>
              <button
                className={`gecko-nav-item${isActiveMod ? ' gecko-nav-item-active' : ''}`}
                aria-expanded={mod.children ? isOpen : undefined}
                aria-controls={mod.children ? `nav-group-${mod.id}` : undefined}
                onClick={() => { if (!collapsed) toggleGroup(mod.id); }}
                title={collapsed ? mod.label : ''}
              >
                <Icon name={mod.icon} size={18} />
                {!collapsed && (
                  <>
                    <span className="gecko-flex-1 gecko-nav-item-label">{mod.label}</span>
                    {mod.children && (
                      <Icon name="chevronDown" size={14} className="gecko-nav-chevron" />
                    )}
                  </>
                )}
              </button>
              {!collapsed && isOpen && mod.children && (() => {
                // Find the child whose path is the longest match for the current pathname.
                // Without this, nested paths (e.g. /masters/vessels and /masters/vessels/schedule)
                // would both highlight when on /masters/vessels/schedule.
                const matches = mod.children.filter(c =>
                  pathname === c.path || pathname?.startsWith(c.path + '/')
                );
                const activeChildId = matches.length > 0
                  ? matches.reduce((longest, c) => c.path.length > longest.path.length ? c : longest).id
                  : null;
                return (
                  <div id={`nav-group-${mod.id}`} className="gecko-nav-children">
                    {mod.children.map((child) => {
                      const active = child.id === activeChildId;
                      return (
                        <Link
                          key={child.id}
                          href={child.path}
                          className={`gecko-nav-child${active ? ' gecko-nav-child-active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                        >
                          {child.label}
                        </Link>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          );
        })}
      </nav>

      {/* The account row IS the menu now. It used to carry a lone sign-out
          button beside the name, which meant two ways out of the app once the
          menu existed; the row opens the menu and the menu signs you out.

          The "Demo · reset data" button lived here too. It called seedDemoData(),
          which overwrote the yard layout with a fabricated one, and was hidden
          only by the old pilot flag. With one edition there is nowhere safe to
          show it: KORAKIT is live, and reseeding a live depot is not an
          undoable mistake. Removed 2026-10-05; src/lib/demo-seed.ts itself was
          deleted on 2026-10-30, when the yard layout moved to the server. */}
      <div className="gecko-sidebar-footer">
        <UserMenu collapsed={collapsed} />
      </div>
    </aside>
  );
}

type HeaderProps = { collapsed: boolean; onToggleSidebar: () => void; pageTitle?: string; breadcrumbs?: string[] };

/**
 * Depot → company → yard, as the header shows it.
 *
 * The depot row only appears for a tenant with more than one — KORAKIT has a
 * single depot, and a picker with one entry is furniture. The yard list may
 * legitimately be empty (a depot that has never had yards defined), which says
 * so rather than showing an empty picker.
 */
function FacilitySwitcher() {
  const { branches, branch, selectBranch, company, yards, yard, selectYard, loading } = useFacility();
  const [open, setOpen] = useState(false);

  const label = companyLabel(company);
  const mark = (label ?? branch?.branchCode ?? '—').trim().slice(0, 2).toUpperCase();

  if (!branch) {
    return (
      <button className="gecko-facility-switcher" disabled>
        <div className="gecko-facility-switcher-mark">—</div>
        <div className="gecko-facility-switcher-text">
          <div className="gecko-facility-switcher-line">
            <span>{loading ? 'Loading…' : 'No depot assigned'}</span>
          </div>
        </div>
      </button>
    );
  }

  return (
    <div className="gecko-dropdown">
      <button
        className="gecko-facility-switcher"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        title={`${branch.branchCode} — ${branch.displayName}`}
      >
        <div className="gecko-facility-switcher-mark">{mark}</div>
        <div className="gecko-facility-switcher-text">
          {label && <span className="gecko-facility-switcher-eyebrow">{label}</span>}
          <div className="gecko-facility-switcher-line">
            <span>{branch.displayName}</span>
            {yard && <>
              <span className="gecko-facility-switcher-sep">/</span>
              <span className="gecko-facility-switcher-sub">{yard.nameEn}</span>
            </>}
          </div>
        </div>
        <Icon name="chevronDown" size={12} className="gecko-text-secondary-icon" />
      </button>

      {open && <>
        <div className="gecko-dropdown-backdrop" onClick={() => setOpen(false)} />
        <div className="gecko-dropdown-menu gecko-dropdown-menu-right gecko-facility-menu" role="menu">
          {branches.length > 1 && <>
            <div className="gecko-dropdown-label">Depot</div>
            {branches.map(b => (
              <button
                key={b.branchId}
                className={`gecko-dropdown-item ${b.branchId === branch.branchId ? 'gecko-dropdown-item-active' : ''}`}
                onClick={() => { selectBranch(b.branchId); setOpen(false); }}
              >
                <span className="gecko-facility-menu-code">{b.branchCode}</span>
                <span className="gecko-facility-menu-name">{b.displayName}</span>
              </button>
            ))}
            <div className="gecko-dropdown-divider" />
          </>}

          <div className="gecko-dropdown-label">Yard</div>
          {yards.length === 0
            ? <div className="gecko-dropdown-item gecko-dropdown-item-disabled">
                {loading ? 'Loading…' : 'No yards defined for this depot'}
              </div>
            : <>
                <button
                  className={`gecko-dropdown-item ${yard === null ? 'gecko-dropdown-item-active' : ''}`}
                  onClick={() => { selectYard(null); setOpen(false); }}
                >
                  <span className="gecko-facility-menu-name">All yards</span>
                </button>
                {yards.map(y => (
                  <button
                    key={y.yardId}
                    className={`gecko-dropdown-item ${y.yardId === yard?.yardId ? 'gecko-dropdown-item-active' : ''}`}
                    onClick={() => { selectYard(y.yardId); setOpen(false); }}
                  >
                    <span className="gecko-facility-menu-code">{y.yardCode}</span>
                    <span className="gecko-facility-menu-name">{y.nameEn}</span>
                    <span className="gecko-facility-menu-meta">{y.yardType}</span>
                  </button>
                ))}
              </>}
        </div>
      </>}
    </div>
  );
}

function Header({ onToggleSidebar, pageTitle = "Dashboard", breadcrumbs = ["Workspace", "Overview"] }: HeaderProps) {
  return (
    <header className="gecko-header gecko-header-sticky" role="banner">
      <button className="gecko-btn gecko-btn-ghost gecko-btn-icon gecko-btn-sm" onClick={onToggleSidebar} title="Toggle sidebar">
        <Icon name="menu" size={18} />
      </button>

      <div className="gecko-header-title-block">
        <nav className="gecko-breadcrumb gecko-header-breadcrumb" aria-label="Breadcrumb">
          {breadcrumbs.map((b: string, i: number) => (
            <React.Fragment key={i}>
              {i > 0 && <span className="gecko-breadcrumb-sep" />}
              {i === breadcrumbs.length - 1
                ? <span className="gecko-breadcrumb-current">{b}</span>
                : <span className="gecko-breadcrumb-item">{b}</span>
              }
            </React.Fragment>
          ))}
        </nav>
        <div className="gecko-header-page-title">{pageTitle}</div>
      </div>

      {/* Global search and Ask Gecko are hidden until they are backed by the API
          (there is no search endpoint yet, and Ask Gecko answers from mock data). */}

      {/* Language, notifications, help and the theme toggle were four buttons
          in a row here. None of them is touched during a shift, and together
          they crowded the depot switcher, which is. They are all in the account
          menu at the FOOT OF THE SIDEBAR now (owner 2026-10-15), where the
          account already lived. The header keeps only the depot switcher. */}
      <div className="gecko-ml-auto gecko-row gecko-header-right">
        <FacilitySwitcher />
      </div>
    </header>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const pathname = usePathname();
  const { pageTitle, breadcrumbs } = useNavMatch(pathname);

  // Drive the browser tab title from the same source as the in-app header.
  // The metadata.title.template in app/layout.tsx appends " · Gecko TOS" for
  // server-rendered HTML; this useEffect keeps client-side navigation in sync.
  useEffect(() => {
    if (typeof document !== 'undefined' && pageTitle) {
      document.title = `${pageTitle} · Gecko TOS`;
    }
  }, [pageTitle]);

  // autoSeedIfEmpty() ran here. It wrote a fabricated yard layout into every
  // user's localStorage on first load, for /config/yard-zones and
  // /dashboard/yard-glance to read. Removed 2026-10-05, and on 2026-10-30 both
  // those screens were bound to the API — the layout is gecko_master
  // org.yard_block now and the counts are the server's, so there is no browser
  // copy of a yard left to seed. demo-seed.ts is deleted.

  // Auth-shaped pages render bare — no sidebar, no header, no breadcrumbs.
  // Currently /login; future /forgot, /reset, /onboarding follow the same pattern.
  // Gate kiosk is also chromeless: it runs full-screen on a gatehouse display.
  if (pathname?.startsWith('/login')) {
    return <ToastProvider>{children}</ToastProvider>;
  }
  // The kiosk is chromeless too, but it is a SIGNED-IN depot screen and it
  // names its own depot on the gatehouse display. Without the provider round
  // it, useFacility() throws and the kiosk white-screens; with it, the kiosk
  // reads the same depot as every other screen.
  if (pathname?.startsWith('/gate/kiosk')) {
    return <ToastProvider><FacilityProvider>{children}</FacilityProvider></ToastProvider>;
  }

  return (
    <ToastProvider>
      <AskGeckoProvider>
       <FacilityProvider>
        <div className="gecko-app" style={{ position: 'relative', minHeight: '100vh', background: 'var(--gecko-bg-subtle)' }}>
          <Sidebar
            collapsed={collapsed}
            onToggle={() => setCollapsed(c => !c)}
          />
          <div className={`gecko-main ${collapsed ? 'gecko-main-collapsed' : ''}`} style={{
            marginLeft: collapsed ? 'var(--gecko-sidebar-width-collapsed)' : 'var(--gecko-sidebar-width)',
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column'
          }}>
            <Header
              collapsed={collapsed}
              onToggleSidebar={() => setCollapsed(c => !c)}
              pageTitle={pageTitle}
              breadcrumbs={breadcrumbs}
            />
            <main className="gecko-content" style={{ flex: 1, padding: 'var(--gecko-space-6)', overflowX: 'auto' }}>
              {children}
            </main>
          </div>
        </div>
       </FacilityProvider>
      </AskGeckoProvider>
    </ToastProvider>
  );
}
