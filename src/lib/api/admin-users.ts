"use client";
/**
 * WHO MAY SIGN IN, AND WHAT THEY MAY DO.
 *
 * The Platform API's own user and role administration — the same endpoints the
 * tenant owner uses to add a clerk, move them between depots, take a right
 * away, or give somebody a new password when they have lost theirs.
 *
 * Two things about this API are worth knowing before reading the screens:
 *
 * 1. `/api/roles` and `/api/permissions` answer a BARE ARRAY, not the paged
 *    envelope every other list uses. So they are read with `useApi<T[]>`, not
 *    `useApiList<T>`, which would unwrap an `items` that is not there and show
 *    an empty screen.
 *
 * 2. The OpenAPI document spells the paging keys `Page`, `PageSize`, `Search`
 *    and `IncludeTotal`, beside lower-case `status` and `branchId`. The casing
 *    does NOT matter — checked against the running API, which answers the same
 *    for `pageSize=1` and `PageSize=1` — so the users list goes through
 *    `useServerList`, the same helper every other register uses, rather than
 *    getting a hand-built query of its own.
 */
import { apiSend } from './client';
import { useApi } from './use-api';
import { useSession } from '../auth/session';
import { RIGHTS } from '../auth/rights';

// ── What the reads answer ──────────────────────────────────────────────────

/** A row of `GET /api/users`. `roles` holds role CODES, not display names. */
export interface UserSummary {
  userId: string;
  email: string;
  userName: string | null;
  fullName: string;
  jobTitle: string | null;
  userType: string;
  /** ACTIVE / DISABLED / … — the API's word, shown through `statusLabel()`. */
  status: string;
  isLocked: boolean;
  lastLoginAt: string | null;
  branchCount: number;
  roles: string[];
}

/** One depot a user may work at. */
export interface UserBranch {
  branchId: string;
  branchCode: string;
  displayName: string;
}

/**
 * One grant of a role. `branchId` null means EVERY depot — which is why the
 * grant, not the role, is what gets removed: the same role can be held once
 * for the whole tenant and again for a single depot.
 */
export interface UserRoleGrant {
  userRoleId: string;
  roleId: string;
  roleCode: string;
  branchId: string | null;
  branchCode: string | null;
}

/** `GET /api/users/{id}` — the whole account. */
export interface UserDetail {
  userId: string;
  email: string;
  userName: string | null;
  fullName: string;
  phone: string | null;
  jobTitle: string | null;
  userType: string;
  status: string;
  defaultBranchId: string | null;
  locale: string | null;
  timezone: string | null;
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
  failedLoginCount: number;
  lockedUntil: string | null;
  branches: UserBranch[];
  roles: UserRoleGrant[];
  createdAt: string;
  updatedAt: string;
}

/** A row of `GET /api/roles`. */
export interface RoleSummary {
  roleId: string;
  roleCode: string;
  displayName: string;
  description: string | null;
  /** Gecko's own role: it cannot be deleted or deactivated, and comes with a standard set of rights. */
  isSystem: boolean;
  isTenantAdmin: boolean;
  isActive: boolean;
  permissionCount: number;
  userCount: number;
  /**
   * May its rights be changed? False only for the Owner role (the tenant
   * admin), which must always be able to manage users and roles. Absent from
   * an API older than feat/editable-builtin-roles: see rightsEditable() below.
   */
  rightsEditable?: boolean;
  /** A built-in role whose rights were changed since it was last reset. */
  rightsCustomised?: boolean;
  rightsCustomisedAt?: string | null;
}

/** `GET /api/roles/{id}` — the summary plus the rights themselves. */
export interface RoleDetail extends Omit<RoleSummary, 'permissionCount' | 'userCount'> {
  permissions: string[];
  /** Gecko's standard rights for this built-in role that it does not hold; empty for a custom role. */
  missingStandardRights?: string[];
  missingStandardRightsCount?: number;
  /**
   * Rights it holds in modules this company does not use. Kept by the server:
   * never shown, never sent, never removed by a save or a reset.
   */
  hiddenPermissionCount?: number;
  createdAt: string;
  updatedAt: string;
}

/** One right, as the platform defines it. */
export interface PermissionDef {
  permissionCode: string;
  moduleCode: string;
  displayName: string;
  description: string | null;
  /**
   * The module's display name and its place in the list ("Terminal Operating
   * System", 10). Sent since hotfix/mgmt-reports-roles 033bc26; an older API
   * leaves them out and the screen names modules itself (MODULE_NAMES).
   */
  moduleName?: string | null;
  moduleSortOrder?: number | null;
  /**
   * The page the right belongs to ("Customers", "Gate In (EIR)", "Older rights
   * (replaced)") — gecko_identity 70 / 77. The Roles screen shows one block per
   * section inside each module; null / absent = the block "Other".
   */
  section?: string | null;
}

/** A pending invitation — how Gecko adds a user who has an e-mail. */
export interface Invitation {
  invitationId: string;
  email: string;
  fullName: string | null;
  roleId: string;
  roleCode: string;
  branchId: string | null;
  status: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  resentCount: number;
  createdAt: string;
}

/**
 * What `POST /api/users/{id}/password` answers when it was asked to INVENT a
 * password. The running API publishes no 200 schema for this call, so every
 * field is optional and the screens show the password only if one actually
 * arrives — never a blank box captioned "give this to them".
 */
export interface GeneratedPassword {
  userId?: string;
  email?: string;
  userName?: string | null;
  fullName?: string;
  password?: string;
}

// ── The rights that gate these screens ─────────────────────────────────────

/**
 * ONE RIGHT PER BUTTON (owner 2026-12-26): the pages open on their View right
 * (`admin.user.view`, `admin.role.view`) and every button asks for its own —
 * see RIGHTS.user / RIGHTS.role. The old `admin.user.manage` /
 * `admin.role.manage` are no longer checked anywhere.
 */
export const VIEW_USERS = RIGHTS.user.view;
export const VIEW_ROLES = RIGHTS.role.view;

/**
 * May the signed-in person OPEN the users / roles pages, and each button on
 * them? Users-page buttons also need admin.user.view (owner rule), so they
 * are all false without it.
 */
export function useAdminRights() {
  const { can, permissionsReady } = useSession();
  const users = can(VIEW_USERS);
  const u = (code: string) => users && can(code);
  return {
    users,
    roles: can(VIEW_ROLES),
    // `ready`: a "not yours" page waits for it, or it flashes at admins on reload.
    ready: permissionsReady,
    user: {
      create: u(RIGHTS.user.create),
      edit: u(RIGHTS.user.edit),
      save: u(RIGHTS.user.save),
      disable: u(RIGHTS.user.disable),
      resetPassword: u(RIGHTS.user.resetPassword),
      assignRole: u(RIGHTS.user.assignRole),
      delete: u(RIGHTS.user.delete),
    },
    role: {
      create: can(RIGHTS.role.create),
      edit: can(RIGHTS.role.edit),
      save: can(RIGHTS.role.save),
      reset: can(RIGHTS.role.reset),
      delete: can(RIGHTS.role.delete),
    },
  };
}

// ── Paths ──────────────────────────────────────────────────────────────────

export const USERS_PATH = '/api/users';
export const userPath = (userId: string) => `/api/users/${encodeURIComponent(userId)}`;
export const ROLES_PATH = '/api/roles';
export const PERMISSIONS_PATH = '/api/permissions';
export const INVITATIONS_PATH = '/api/invitations';
export const rolePath = (roleId: string) => `/api/roles/${encodeURIComponent(roleId)}`;

// ── Reads ──────────────────────────────────────────────────────────────────

const NO_ROLES: RoleSummary[] = [];
const NO_PERMISSIONS: PermissionDef[] = [];

/**
 * Every role this tenant has. Read by the users screen as well as the roles
 * one — a user's row carries role CODES, and only this list knows what to
 * call them. Both reads hit the api-cache, so the second one is free.
 */
export function useRoles(enabled = true): { roles: RoleSummary[]; loading: boolean; reload: () => void } {
  const { data, loading, reload } = useApi<RoleSummary[]>(enabled ? ROLES_PATH : null);
  return { roles: data ?? NO_ROLES, loading, reload };
}

/** The whole catalogue of rights, for the matrix. */
export function usePermissions(enabled = true): { permissions: PermissionDef[]; loading: boolean } {
  const { data, loading } = useApi<PermissionDef[]>(enabled ? PERMISSIONS_PATH : null);
  return { permissions: data ?? NO_PERMISSIONS, loading };
}

// ── Writes ─────────────────────────────────────────────────────────────────

export interface ProfileEdit {
  fullName: string;
  phone?: string | null;
  jobTitle?: string | null;
  defaultBranchId?: string | null;
  locale?: string | null;
  timezone?: string | null;
}

export const saveProfile = (userId: string, body: ProfileEdit) =>
  apiSend<UserDetail>('PUT', userPath(userId), body);

/** A blank name CLEARS the sign-in id; 409 means somebody else has it. */
export const saveUserName = (userId: string, userName: string) =>
  apiSend<UserDetail>('PUT', `${userPath(userId)}/user-name`, { userName: userName.trim() || null });

export const saveBranches = (userId: string, branchIds: string[]) =>
  apiSend<UserDetail>('PUT', `${userPath(userId)}/branches`, { branchIds });

/** No branch = the role applies at every depot. */
export const addRole = (userId: string, roleId: string, branchId?: string | null) =>
  apiSend<UserDetail>('POST', `${userPath(userId)}/roles`, { roleId, branchId: branchId || null });

export const removeRole = (userId: string, userRoleId: string) =>
  apiSend<UserDetail>('DELETE', `${userPath(userId)}/roles/${encodeURIComponent(userRoleId)}`);

export const setUserActive = (userId: string, active: boolean) =>
  apiSend<UserDetail>('POST', `${userPath(userId)}/${active ? 'enable' : 'disable'}`);

export const unlockUser = (userId: string) =>
  apiSend<UserDetail>('POST', `${userPath(userId)}/unlock`);

export const deleteUser = (userId: string) =>
  apiSend<void>('DELETE', userPath(userId));

/**
 * SET A PASSWORD, or ask the API to invent one.
 *
 * Sending nothing is the "make one for me" case, and the answer carries the
 * password ONCE — it is never readable again, here or anywhere else. Either
 * way the API signs the person out everywhere and clears any lockout, and
 * they sign in with the new password without being asked to change it.
 */
export const resetPassword = (userId: string, pw?: { newPassword: string; confirmPassword: string }) =>
  apiSend<GeneratedPassword>('POST', `${userPath(userId)}/password`, pw ?? {});

/**
 * A USER MADE DIRECTLY, WITH A PASSWORD — no e-mail, no invitation (owner
 * 2026-12-18). `POST /api/users` (user.manage). The account is ACTIVE at once;
 * the person signs in with this password and changes it later. 409 USER_EXISTS
 * when the e-mail or user name is taken in the tenant. An API without it answers
 * 404, and the dialog says so.
 */
export interface CreateUserRequest {
  fullName: string;
  /** Optional; sign-in accepts the e-mail or this. Upper-cased. */
  userName: string | null;
  email: string;
  /** 6–18 characters, the change-password rule. */
  password: string;
  roleCode: string;
  /** Required for a branch role; null for TENANT_OWNER. */
  branchId: string | null;
}
export interface CreatedUser {
  userId: string;
  email: string;
  userName: string | null;
  fullName: string;
  status: string;
  roles: unknown[];
}
export const createUser = (body: CreateUserRequest, signal?: AbortSignal) =>
  apiSend<CreatedUser>('POST', USERS_PATH, body, undefined, signal);
export const PASSWORD_MIN = 6;
export const PASSWORD_MAX = 18;

export const inviteUser = (body: { email: string; roleId: string; fullName?: string | null; branchId?: string | null }) =>
  apiSend<Invitation>('POST', INVITATIONS_PATH, body);

export const resendInvitation = (invitationId: string) =>
  apiSend<Invitation>('POST', `${INVITATIONS_PATH}/${encodeURIComponent(invitationId)}/resend`);

export const revokeInvitation = (invitationId: string) =>
  apiSend<void>('DELETE', `${INVITATIONS_PATH}/${encodeURIComponent(invitationId)}`);

export const createRole = (body: { roleCode: string; displayName: string; permissions: string[]; description?: string | null }) =>
  apiSend<RoleDetail>('POST', ROLES_PATH, body);

export const saveRole = (roleId: string, body: { displayName: string; isActive: boolean; description?: string | null }) =>
  apiSend<RoleDetail>('PUT', rolePath(roleId), body);

export const saveRolePermissions = (roleId: string, permissions: string[]) =>
  apiSend<RoleDetail>('PUT', `${rolePath(roleId)}/permissions`, { permissions });

/**
 * MAY THIS ROLE'S RIGHTS BE CHANGED?
 *
 * Since feat/editable-builtin-roles the API says so itself, and only the Owner
 * role answers false. An API without the field is the older one, where a
 * built-in role's rights were fixed: fall back to that rule rather than offer
 * a Save the server would refuse.
 */
export const rightsEditable = (r: Pick<RoleSummary, 'isSystem' | 'rightsEditable'>) =>
  r.rightsEditable ?? !r.isSystem;

/** Gecko's standard set back on a built-in role (not Owner, not a custom role: 409). */
export const resetRoleRights = (roleId: string) =>
  apiSend<RoleDetail>('POST', `${rolePath(roleId)}/reset`);

export const deleteRole = (roleId: string) =>
  apiSend<void>('DELETE', rolePath(roleId));

// ── Saying it in words ─────────────────────────────────────────────────────

/** ACTIVE → Active. The API shouts; a table should not. */
export function statusLabel(status: string): string {
  if (!status) return '—';
  return status.charAt(0).toUpperCase() + status.slice(1).toLowerCase().replace(/_/g, ' ');
}

export type StatusTone = 'success' | 'neutral' | 'danger';

export function statusTone(status: string): StatusTone {
  const s = status.toUpperCase();
  if (s === 'ACTIVE') return 'success';
  if (s === 'DISABLED' || s === 'SUSPENDED' || s === 'DELETED') return 'danger';
  return 'neutral';
}

/**
 * What to call a role on a user's row. The user read gives codes only, so an
 * unknown code is shown AS the code rather than dropped — a right nobody can
 * see is worse than an ugly one.
 */
export function roleLabel(code: string, roles: RoleSummary[]): string {
  return roles.find(r => r.roleCode === code)?.displayName ?? code;
}

/**
 * THE MODULE A RIGHT BELONGS TO.
 *
 * `moduleCode` is the API's grouping and is right for 91 of the 99 rights. The
 * eight `admin.*` ones — including the two that gate these very screens — are
 * filed under NOTIFICATION, so grouping by `moduleCode` alone files "Invite,
 * edit and remove users" under Notification, where no admin would look for it.
 *
 * The permission CODE's own prefix is the honest answer and agrees with
 * `moduleCode` everywhere else, so it wins. Raised with the API team in
 * docs/PERMISSION_MODULE_FOR_API.md; when that lands this falls back to
 * `moduleCode` on its own and nothing on screen moves.
 */
/**
 * The 42 management-report rights (`tos.report.mgmt.v02` …) are TOS codes, but
 * as a list of 42 inside Terminal operations they bury the gate's own rights.
 * They get a group of their own, right after it, with its own All / None
 * (owner, 2026-12-09).
 */
export const MGMT_REPORT_PREFIX = 'tos.report.mgmt.';
const MGMT_REPORT_GROUP = 'TOS_MGMT_REPORTS';

export function moduleOf(p: PermissionDef): string {
  if (p.permissionCode.startsWith(MGMT_REPORT_PREFIX)) return MGMT_REPORT_GROUP;
  const prefix = p.permissionCode.split('.')[0]?.toUpperCase();
  return prefix === 'ADMIN' ? 'ADMIN' : (p.moduleCode || prefix || 'OTHER');
}

const MODULE_NAMES: Record<string, string> = {
  ADMIN: 'Administration',
  TOS: 'Terminal operations',
  [MGMT_REPORT_GROUP]: 'Terminal operations · Management Reports',
  MDM: 'Master data',
  REVENUE: 'Revenue & billing',
  EDI: 'EDI',
  NOTIFICATION: 'Notifications',
  TRUCKING: 'Trucking',
  MNR: 'Maintenance & repair',
};

export function moduleName(code: string): string {
  return MODULE_NAMES[code] ?? (code.charAt(0) + code.slice(1).toLowerCase());
}

/** The section older, replaced rights carry (gecko_identity 77): shown last, read only. */
export const OLDER_RIGHTS_SECTION = 'Older rights (replaced)';
const OLDER_RIGHTS_GROUP = 'OLDER_RIGHTS';
/** The block of rights that name no section. */
export const OTHER_SECTION = 'Other';

/** One page's rights inside a module: the block the Roles screen draws. */
export interface PermissionSection {
  name: string;
  permissions: PermissionDef[];
}

/** The rights of one section of the panel, in the order a person reads them. */
export interface PermissionGroup {
  /** The section: a module, or ADMIN / the management reports lifted out of theirs. */
  moduleCode: string;
  name: string;
  /**
   * The module filter's choice this section belongs to. The management reports
   * follow Terminal operations; Administration is a choice of its own, since
   * the API files its rights under Notification (see moduleOf).
   */
  filterCode: string;
  permissions: PermissionDef[];
  /** The same rights, one block per page (`section`), "Other" last. */
  sections: PermissionSection[];
  /** The older, replaced rights: shown last, collapsed and read only; never dropped from a save. */
  legacy?: boolean;
}

/** One block per `section`, by name, the block "Other" (no section) last. */
function sectionsOf(perms: PermissionDef[]): PermissionSection[] {
  const by = new Map<string, PermissionDef[]>();
  for (const p of perms) {
    const name = p.section?.trim() || OTHER_SECTION;
    const list = by.get(name);
    if (list) list.push(p); else by.set(name, [p]);
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a === OTHER_SECTION ? 1 : 0) - (b === OTHER_SECTION ? 1 : 0) || a.localeCompare(b))
    .map(([name, list]) => ({ name, permissions: list }));
}

/** A choice in the module filter, in the order of the sections. */
export interface ModuleChoice { code: string; name: string }

const filterCodeOf = (section: string) => section === MGMT_REPORT_GROUP ? 'TOS' : section;

/**
 * GROUP THE CATALOGUE INTO THE PANEL'S SECTIONS.
 *
 * An API that sends `moduleSortOrder` / `moduleName` (hotfix/mgmt-reports-roles)
 * decides the order and the names: sections follow the lowest sort order of
 * their rights, so the management reports sit right after Terminal operations.
 * Administration always comes first: it is what this screen is for. An older
 * API sends neither, and the fixed order and names above apply.
 */
export function groupPermissions(permissions: PermissionDef[]): PermissionGroup[] {
  const fixed = Object.keys(MODULE_NAMES);
  const by = new Map<string, { perms: PermissionDef[]; sort: number; apiName: string | null }>();
  const older = permissions.filter(p => p.section === OLDER_RIGHTS_SECTION);
  for (const p of permissions) {
    if (p.section === OLDER_RIGHTS_SECTION) continue;
    const m = moduleOf(p);
    const sort = p.moduleSortOrder ?? Number.MAX_SAFE_INTEGER;
    const g = by.get(m);
    if (g) { g.perms.push(p); g.sort = Math.min(g.sort, sort); }
    else by.set(m, { perms: [p], sort, apiName: m === p.moduleCode ? (p.moduleName ?? null) : null });
  }
  const tosName = permissions.find(p => p.moduleCode === 'TOS')?.moduleName;
  const nameOf = (code: string, apiName: string | null) =>
    code === MGMT_REPORT_GROUP && tosName ? `${tosName} · Management Reports`
      : apiName ?? moduleName(code);
  const rank = (code: string, sort: number) => {
    if (code === 'ADMIN') return -1;
    if (sort !== Number.MAX_SAFE_INTEGER) return sort + (code === MGMT_REPORT_GROUP ? 0.5 : 0);
    const i = fixed.indexOf(code);
    return i === -1 ? 1e9 : i;
  };
  const byCode = (a: PermissionDef, b: PermissionDef) => a.permissionCode.localeCompare(b.permissionCode);
  const groups: PermissionGroup[] = [...by.entries()]
    .sort((x, y) => rank(x[0], x[1].sort) - rank(y[0], y[1].sort) || x[0].localeCompare(y[0]))
    .map(([moduleCode, g]) => {
      const perms = [...g.perms].sort(byCode);
      return {
        moduleCode,
        name: nameOf(moduleCode, g.apiName),
        filterCode: filterCodeOf(moduleCode),
        permissions: perms,
        sections: sectionsOf(perms),
      };
    });
  // The replaced rights go LAST, as one group of their own, whatever module they came from.
  if (older.length > 0) {
    const perms = [...older].sort(byCode);
    groups.push({
      moduleCode: OLDER_RIGHTS_GROUP, name: OLDER_RIGHTS_SECTION, filterCode: OLDER_RIGHTS_GROUP,
      permissions: perms, sections: [{ name: OLDER_RIGHTS_SECTION, permissions: perms }], legacy: true,
    });
  }
  return groups;
}

/**
 * A right's name inside its block: "Customers: Edit" shows as "Edit" when the
 * block already says "Customers".
 */
export function shortName(p: PermissionDef, section: string): string {
  const lead = `${section}: `;
  return p.displayName.startsWith(lead) ? p.displayName.slice(lead.length) : p.displayName;
}

/** The five standard buttons of a page, as the Roles screen's columns, in this order. */
export const STANDARD_BUTTONS = [
  { key: 'view', label: 'View' },
  { key: 'create', label: 'New' },
  { key: 'edit', label: 'Edit' },
  { key: 'save', label: 'Save' },
  { key: 'delete', label: 'Delete' },
] as const;
export type StandardButton = typeof STANDARD_BUTTONS[number]['key'];

/** One row of a block's grid: the standard rights of one code stem (`mdm.port` …). */
export interface StandardRow {
  stem: string;
  cells: Partial<Record<StandardButton, PermissionDef>>;
}

/**
 * SPLIT A BLOCK INTO ITS GRID AND ITS OTHER RIGHTS.
 *
 * A right is standard when its code ends in .view / .create / .edit / .save /
 * .delete; the code before that ending is its stem. The stem of the block's
 * View right always gets a grid row; another stem only when it has two or
 * more standard rights (so `tos.gate.out.create`, "Save gate-out", stays a
 * named tick box beside the Gate grid rather than a row with one cell).
 * Everything else is a named tick box under the grid.
 */
export function splitSection(s: PermissionSection): { rows: StandardRow[]; others: PermissionDef[] } {
  const stems = new Map<string, StandardRow>();
  const ends = STANDARD_BUTTONS.map(b => b.key) as readonly string[];
  for (const p of s.permissions) {
    const dot = p.permissionCode.lastIndexOf('.');
    const end = p.permissionCode.slice(dot + 1);
    if (dot <= 0 || !ends.includes(end)) continue;
    const stem = p.permissionCode.slice(0, dot);
    const row = stems.get(stem) ?? { stem, cells: {} };
    row.cells[end as StandardButton] = p;
    stems.set(stem, row);
  }
  const viewStems = new Set([...stems.values()].filter(r => r.cells.view).map(r => r.stem));
  const rows = [...stems.values()]
    .filter(r => viewStems.has(r.stem) || Object.keys(r.cells).length >= 2)
    .sort((a, b) => Number(viewStems.has(b.stem)) - Number(viewStems.has(a.stem)) || a.stem.localeCompare(b.stem));
  const inGrid = new Set(rows.flatMap(r => Object.values(r.cells).map(p => p!.permissionCode)));
  return { rows, others: s.permissions.filter(p => !inGrid.has(p.permissionCode)) };
}

/** The module filter's choices: one per filter code, named by its first section. */
export function moduleChoices(groups: PermissionGroup[]): ModuleChoice[] {
  const out: ModuleChoice[] = [];
  for (const g of groups) {
    // The replaced rights are not a module: they show only under "All modules".
    if (g.legacy || out.some(c => c.code === g.filterCode)) continue;
    out.push({ code: g.filterCode, name: g.moduleCode === MGMT_REPORT_GROUP ? moduleName('TOS') : g.name });
  }
  return out;
}

/**
 * A ROLE CODE IS NOT FREE TEXT: A–Z, 0–9 and underscore, as the API demands.
 * Checked here so a typed code is refused on the form rather than by a 400
 * after the rest of the role has been filled in.
 */
export const ROLE_CODE_PATTERN = /^[A-Z0-9_]+$/;

export function roleCodeIssue(code: string): string | null {
  const c = code.trim();
  if (!c) return 'A code is required.';
  if (!ROLE_CODE_PATTERN.test(c)) return 'Capitals, digits and underscore only — e.g. GATE_SUPERVISOR.';
  return null;
}
