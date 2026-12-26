import { ApiError, offlineError, toApiError } from "./problem";

/**
 * THE ONLY PLACE THAT TALKS TO Gecko.Api.
 *
 * ADR-006: the access token lives in a JavaScript variable for its 15 minutes
 * and is never written to localStorage or a readable cookie — a stored token is
 * one XSS away from being someone else's. The refresh token is an HttpOnly
 * cookie this code cannot see and never handles; the browser attaches it to
 * /auth/refresh by itself.
 *
 * Requests are same-origin: next.config.ts proxies /api and /auth to the API.
 */

export interface AccessToken {
  token: string;
  expiresAt: number; // epoch ms
}

export interface Me {
  userId: string;
  tenantId: string;
  userType: string | null;
  /**
   * WHO THE PERSON IS, as opposed to what they may do.
   *
   * Sent by /auth/me since 2026-10-21 (docs/AUTH_ME_IDENTITY_FOR_API.md).
   * Optional because an account need not have a name or an e-mail set, and
   * `firstName` holds the WHOLE name — `lastName` is always null. Every screen
   * that shows a person reads `displayName()` rather than these fields, so one
   * place decides what to call someone.
   */
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  /**
   * The sign-in user ID, e.g. "PLA" — null on accounts that sign in with an
   * e-mail only. It is what the clerk types at the lane, so it is the thing
   * they recognise their own account by, and it is shown beside the e-mail.
   */
  userName?: string | null;
  branches: string[];
  modules: string[];
  roles: string[];
  permissions: string[];
  /** `bpm`: permissions held only at named branches, as "p1,p2@branchId,branchId". */
  branchPermissions: string[];
}

let accessToken: AccessToken | null = null;
let refreshInFlight: Promise<AccessToken | null> | null = null;

/** Refresh a little early, so a request never leaves with a token that expires mid-flight. */
const EXPIRY_SKEW_MS = 30_000;

function isUsable(token: AccessToken | null): token is AccessToken {
  return token !== null && token.expiresAt - EXPIRY_SKEW_MS > Date.now();
}

function store(payload: { accessToken: string; expiresAt: string }): AccessToken {
  accessToken = { token: payload.accessToken, expiresAt: new Date(payload.expiresAt).getTime() };
  return accessToken;
}

export function currentToken(): AccessToken | null {
  return accessToken;
}

export function forgetToken(): void {
  accessToken = null;
}

/**
 * One HTTP call. JSON unless told otherwise: a FormData body must leave
 * Content-Type to the browser (it writes the multipart boundary), and a file
 * download asks for whatever the server sends.
 */
async function send(path: string, init: RequestInit, token?: string, binary = false): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body !== undefined && !isForm && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (!headers.has("Accept")) headers.set("Accept", binary ? "*/*" : "application/json");
  return fetch(path, { ...init, headers, credentials: "same-origin" });
}

/**
 * Swaps the refresh cookie for a new access token. Concurrent callers share one
 * request: two tabs racing is a handled case in the API (RotationGraceSeconds),
 * but two requests from the SAME page racing would burn a rotation for nothing.
 */
export function refresh(): Promise<AccessToken | null> {
  refreshInFlight ??= (async () => {
    try {
      let response: Response;
      try {
        response = await send("/auth/refresh", { method: "POST" });
      } catch {
        // The API is not running. That is NOT "signed out": the caller shows the
        // mock screens rather than bouncing a developer to the login page.
        accessToken = null;
        throw new ApiError(0, process.env.NODE_ENV === "development"
          ? "The Gecko API is not reachable. Start Gecko.Api (http://localhost:5100)."
          : "The Gecko service is not reachable right now.");
      }
      if (!response.ok) {
        accessToken = null;
        return null;
      }
      return store(await response.json());
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

async function tokenForRequest(): Promise<string | null> {
  if (isUsable(accessToken)) return accessToken.token;
  const renewed = await refresh();
  return renewed?.token ?? null;
}

/**
 * Calls the API with a valid access token, refreshing first when the one in
 * hand has expired and once more if the API still says 401 (a role change, or a
 * token issued before a redeploy).
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authorised(path, init, false);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/**
 * A request that never reached the server at all — the network is down, the
 * laptop's wifi dropped, the API is stopped — throws a TypeError from fetch
 * with a browser-written message ("Failed to fetch", "NetworkError when
 * attempting to fetch resource"), which no clerk can act on. ONE place turns
 * that into one sentence they can, so every screen says the same thing.
 */
async function reach(path: string, init: RequestInit, token: string | undefined, binary: boolean): Promise<Response> {
  try {
    return await send(path, init, token, binary);
  } catch (e) {
    // The caller stopped waiting on purpose: that is not "offline".
    if (init.signal?.aborted) throw e;
    throw offlineError();
  }
}

/** Sends with the bearer token, refreshing once on 401; throws an ApiError for any failure. */
async function authorised(path: string, init: RequestInit, binary: boolean): Promise<Response> {
  const token = await tokenForRequest();
  let response = await reach(path, init, token ?? undefined, binary);

  if (response.status === 401 && token) {
    const renewed = await refresh();
    if (renewed) response = await reach(path, init, renewed.token, binary);
  }

  if (response.status === 403 && (init.method ?? 'GET').toUpperCase() !== 'GET') signalForbidden();
  if (!response.ok) throw await toApiError(response);
  return response;
}

/**
 * A BUTTON WAS REFUSED (403). Rights are one per button since 2026-12-26 and a
 * role can change while a clerk works, so the session is read again — once,
 * by SessionProvider, which listens for this. The action itself is never
 * retried and the screen keeps what was typed; it shows the API's title.
 */
export const FORBIDDEN_EVENT = 'gecko:forbidden';
function signalForbidden(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FORBIDDEN_EVENT));
}

export const apiGet = <T>(path: string) => api<T>(path);
export const apiSend = <T>(method: string, path: string, body?: unknown, idempotencyKey?: string,
  signal?: AbortSignal) =>
  api<T>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
    signal,
  });

/**
 * One key per USER ACTION, reused for every retry of that action.
 *
 * It is what lets a create be retried safely. Without it the caller cannot tell
 * "the request failed" from "it succeeded and I lost the answer", so it cannot
 * retry at all — and a user who presses Save twice gets two bookings, or pays
 * twice.
 *
 * Replaying a key returns the SAME 201 with whatever that booking or receipt
 * looks like now. A key used with a DIFFERENT body answers 422, so a new
 * action must take a new key — see `newIdempotencyKey`.
 *
 * A request that FAILED (400 / 409) did not spend its key: fix the input and
 * send the same key again.
 */
export const newIdempotencyKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

/** multipart/form-data POST (a file upload); the answer is JSON. */
export async function apiUpload<T>(path: string, form: FormData, method = "POST"): Promise<T> {
  const response = await authorised(path, { method, body: form }, false);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export interface Download {
  blob: Blob;
  /** From Content-Disposition (RFC 5987 filename* first); null when the server named none. */
  filename: string | null;
  contentType: string | null;
}

/**
 * A file (a PDF, a workbook) as a Blob with the name the server gave it. GET,
 * or POST with a JSON body when one is given (a statement of the ticked
 * orders, several receipts in one PDF).
 */
export async function apiDownload(path: string, body?: unknown): Promise<Download> {
  const response = await authorised(path,
    body === undefined ? { method: "GET" } : { method: "POST", body: JSON.stringify(body) }, true);
  return {
    blob: await response.blob(),
    filename: filenameOf(response.headers.get("Content-Disposition")),
    contentType: response.headers.get("Content-Type"),
  };
}

export function filenameOf(disposition: string | null): string | null {
  if (!disposition) return null;
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(disposition);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // A malformed escape falls through to the plain name.
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain ? plain[1].trim() : null;
}

/** Hands a Blob to the browser as a download. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Email + password for an access token; the refresh cookie is set by the response. */
export async function login(email: string, password: string): Promise<AccessToken> {
  const response = await reach("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }, undefined, false);
  if (!response.ok) throw await toApiError(response);
  return store(await response.json());
}

/**
 * CHANGE YOUR OWN PASSWORD.
 *
 * `POST /auth/password`, and it REQUIRES A SIGNED-IN SESSION: the access token
 * is what proves who is asking, which is why there is no email and no current
 * password in the body. Just the new one, typed twice (owner 2026-10-10).
 *
 * This used to be posted anonymously from the login page, to
 * `/auth/change-password` with an email and a current password. No such route
 * exists and never did — that card could only ever have answered 404. The
 * control now lives in the account menu, where the caller has a token.
 *
 * The old password stops working at once; this session stays signed in, so
 * nothing has to be re-entered afterwards. 400 on `newPassword` when the
 * tenant's policy refuses it, worded for the person typing.
 */
/**
 * THE TENANT'S PASSWORD RULE, in one place.
 *
 * 6 to 18 (owner 2026-10-21). The API refuses anything else with a 400 on
 * `newPassword` reading "Password must be 6-18 characters.", so every screen
 * that sets a password reads these rather than writing a number of its own —
 * a literal in a form is a rule that drifts from the server silently.
 *
 * NOT for the sign-in form. A password already in use was set under whatever
 * rule applied then, and refusing to post a 20-character one would lock out
 * the person who has it.
 */
export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 18;

export async function changePassword(newPassword: string, confirmPassword: string): Promise<void> {
  /**
   * api(), not send(). `send` only sets Authorization when a token is handed
   * to it, and this was handing it none — so the one endpoint on this file
   * that REQUIRES a signed-in caller was the one posting without a bearer, and
   * answered 401 every time.
   *
   * The three neighbours are right to use `send`: /auth/login, /auth/refresh
   * and /auth/logout are all AllowAnonymous and work off the HttpOnly cookie.
   * /auth/password is RequireAuthorization, because the token is what proves
   * whose password is being changed.
   *
   * api() -> authorised() adds the header, refreshes once on 401, gives back
   * undefined on the 204, and throws an ApiError on a 400 so the dialog still
   * shows the server's own wording.
   */
  await api<void>('/auth/password', {
    method: 'POST',
    body: JSON.stringify({ newPassword, confirmPassword }),
  });
}

/** Ends the session server-side and clears the cookie; the local token goes either way. */
export async function logout(): Promise<void> {
  try {
    await send("/auth/logout", { method: "POST" });
  } finally {
    accessToken = null;
  }
}

export const me = () => apiGet<Me>("/auth/me");

export { ApiError };
