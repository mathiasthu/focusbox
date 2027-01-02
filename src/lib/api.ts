import { SYNC_API_URL } from "./config";
import type { KdfParams } from "./crypto";

export interface SignupBody {
  email: string;
  auth_hash: string;
  wrapped_adk: string;
  recovery_wrapped_adk: string;
  recovery_auth_hash: string;
  kdf_params: KdfParams;
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
}

export interface LoginResult extends Tokens {
  wrapped_adk: string;
  recovery_wrapped_adk: string;
  kdf_params: KdfParams;
}

export interface RecoverStartResult {
  recovery_wrapped_adk: string;
  kdf_params: KdfParams;
}

export interface RecoverCompleteBody {
  email: string;
  recovery_auth_hash: string;
  new_auth_hash: string;
  new_wrapped_adk: string;
  kdf_params: KdfParams;
  // A recovery-key reset burns the key that authorized it: whoever ran this flow proved
  // they hold the old key, so leaving it valid means an attacker who used it keeps a
  // permanent second credential (and the legitimate owner can only ping-pong the password
  // back). Optional on the wire so an older server ignores it rather than 422-ing.
  new_recovery_wrapped_adk?: string;
  new_recovery_auth_hash?: string;
}

/** Authenticated recovery-key rotation: re-wraps the SAME ADK under fresh recovery bytes.
 * No blob is re-encrypted and other devices are unaffected. */
export interface RecoveryRotateBody {
  /** The login proof made from the current password. The key is a way into the account by
   * itself, so holding a login token is not enough to replace it. Older servers ignore it. */
  auth_hash: string;
  recovery_wrapped_adk: string;
  recovery_auth_hash: string;
}

export interface ManifestEntry {
  key: string;
  version: number;
  updated_at: string;
}

export interface BlobData {
  key: string;
  ciphertext: string;
  nonce: string;
  version: number;
  updated_at: string;
}

export interface PushBody {
  key: string;
  ciphertext: string;
  nonce: string;
  base_version?: number;
  // No device_id: the server accepts one, but sending a stable per-device UUID on every
  // push builds a per-device activity timeline out of metadata the sync design otherwise
  // keeps out of its hands. Nothing server-side needs it.
}

export interface PushResult {
  key: string;
  version: number;
}

export class ApiError extends Error {
  status: number;
  /** The server's own reason (`detail.error`), when it gave one. */
  code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = "unauthorized") {
    super(401, message);
    this.name = "UnauthorizedError";
  }
}

export class ConflictError extends ApiError {
  currentVersion: number;
  constructor(currentVersion: number) {
    super(409, "version_conflict", "version_conflict");
    this.name = "ConflictError";
    this.currentVersion = currentVersion;
  }
}

/** Thrown when a write is rejected because the subscription is inactive (402). */
export class PaymentRequiredError extends ApiError {
  constructor(message = "sync_inactive") {
    super(402, message);
    this.name = "PaymentRequiredError";
  }
}

export interface AccountInfo {
  email: string;
  billing_enabled: boolean;
  sync_enabled: boolean;
  subscription_status: string;
  current_period_end: string | null;
  /** May this account still start the free trial? Missing on older servers: counts as yes. */
  trial_available?: boolean;
}

export type Plan = "monthly" | "annual";

/** Authenticated account management (billing + account-level credentials). */
export interface BillingApi {
  getAccount(token: string, timeoutMs?: number): Promise<AccountInfo>;
  createCheckout(token: string, plan: Plan): Promise<{ url: string }>;
  createPortal(token: string): Promise<{ url: string }>;
  deleteAccount(token: string): Promise<void>;
  rotateRecovery(token: string, body: RecoveryRotateBody): Promise<void>;
}

/** The blob-sync surface the orchestrator depends on (injectable for tests). */
export interface SyncApi {
  getManifest(token: string, timeoutMs?: number): Promise<ManifestEntry[]>;
  getBlob(token: string, key: string): Promise<BlobData>;
  pushBlob(token: string, body: PushBody): Promise<PushResult>;
  deleteBlob(token: string, key: string): Promise<void>;
}

export interface AuthApi {
  signup(email: string, body: Omit<SignupBody, "email">): Promise<Tokens>;
  login(email: string, authHash: string): Promise<LoginResult>;
  /** `refresh_token` is a new one, good for another 30 days. Missing on older servers. */
  refresh(refreshToken: string): Promise<{ access_token: string; refresh_token?: string }>;
  recoverStart(email: string, recoveryAuthHash: string): Promise<RecoverStartResult>;
  recoverComplete(body: RecoverCompleteBody): Promise<Tokens>;
}

/** A fetch-compatible function. In the Tauri app we inject `@tauri-apps/plugin-http`'s
 * fetch (Rust-side, no CORS); in the browser/tests the global `fetch` is used. */
export type FetchImpl = typeof fetch;

/**
 * How long one request may take, reading the answer included. Long enough for a large note
 * on a slow line; without a limit, a server that accepts a request and never answers leaves
 * sync on "Syncing" until the app is restarted.
 */
export const REQUEST_TIMEOUT_MS = 120_000;

/** The parts of an error answer the app acts on. `detail` can also be a plain sentence. */
function readReason(text: string): { code: string | null; currentVersion: unknown } {
  try {
    const detail = JSON.parse(text)?.detail;
    return {
      code: typeof detail?.error === "string" ? detail.error : null,
      currentVersion: detail?.current_version,
    };
  } catch {
    return { code: null, currentVersion: undefined };
  }
}

/** One request, start to end. Returns the parsed answer, or undefined with `noReply`.
 * Rejects with an ApiError when the server answered no, and with a TypeError when there was
 * no usable answer at all. */
async function request<T>(
  baseUrl: string,
  path: string,
  fetchImpl: FetchImpl,
  opts: { method?: string; token?: string; body?: unknown; noReply?: boolean; timeoutMs?: number } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
  const abort = new AbortController();
  // The API never redirects. The desktop plugin checks its allowed addresses only for the
  // first one, so following a redirect would let the server point the app at anything else
  // on the user's network. `maxRedirections` is the plugin's option, `redirect` the browser's.
  const init: RequestInit & { maxRedirections: number } = {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    redirect: "error",
    maxRedirections: 0,
    signal: abort.signal,
  };
  let status: number;
  let ok: boolean;
  let text: string;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new TypeError("the request took too long"));
      }, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
    });
    const answer = async () => {
      const resp = await fetchImpl(`${baseUrl}${path}`, init);
      return { status: resp.status, ok: resp.ok, text: await resp.text() };
    };
    ({ status, ok, text } = await Promise.race([answer(), timeout]));
  } catch (e) {
    // A browser rejects with a TypeError, the desktop plugin with plain text. Callers retry
    // on a TypeError, so give both the same shape.
    throw e instanceof TypeError ? e : new TypeError(e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
  if (status === 401 || status === 403) throw new UnauthorizedError();
  if (status === 402) throw new PaymentRequiredError();
  if (!ok) {
    const { code, currentVersion } = readReason(text);
    // Other 409s exist (a used email address, a running subscription) and mean something else.
    if (status === 409 && code === "version_conflict") throw new ConflictError(currentVersion as number);
    throw new ApiError(status, `request failed: ${status}`, code);
  }
  if (opts.noReply) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    // A 200 that isn't ours, such as the log-in page of a hotel network.
    throw new TypeError("the answer was not readable");
  }
}

export function createHttpApi(
  baseUrl: string = SYNC_API_URL,
  fetchImpl: FetchImpl = fetch,
): SyncApi & AuthApi & BillingApi {
  return {
    async signup(email, body) {
      return request(baseUrl, "/v1/auth/signup", fetchImpl, {
        method: "POST",
        body: { email, ...body },
      });
    },
    async login(email, authHash) {
      return request(baseUrl, "/v1/auth/login", fetchImpl, {
        method: "POST",
        body: { email, auth_hash: authHash },
      });
    },
    async refresh(refreshToken) {
      return request(baseUrl, "/v1/auth/refresh", fetchImpl, {
        method: "POST",
        body: { refresh_token: refreshToken },
      });
    },
    async recoverStart(email, recoveryAuthHash) {
      return request(baseUrl, "/v1/auth/recover/start", fetchImpl, {
        method: "POST",
        body: { email, recovery_auth_hash: recoveryAuthHash },
      });
    },
    async recoverComplete(body) {
      return request(baseUrl, "/v1/auth/recover/complete", fetchImpl, {
        method: "POST",
        body,
      });
    },
    async getManifest(token, timeoutMs) {
      const r = await request<{ blobs?: ManifestEntry[] } | null>(baseUrl, "/v1/sync", fetchImpl, { token, timeoutMs });
      if (!Array.isArray(r?.blobs)) throw new TypeError("the answer was not readable");
      return r.blobs;
    },
    async getBlob(token, key) {
      return request(baseUrl, `/v1/sync/${encodeURIComponent(key)}`, fetchImpl, { token });
    },
    async pushBlob(token, body) {
      return request(baseUrl, "/v1/sync", fetchImpl, { method: "POST", token, body });
    },
    async deleteBlob(token, key) {
      await request(baseUrl, `/v1/sync/${encodeURIComponent(key)}`, fetchImpl, {
        method: "DELETE",
        token,
        noReply: true,
      });
    },
    async getAccount(token, timeoutMs) {
      const r = await request<AccountInfo | null>(baseUrl, "/v1/account/me", fetchImpl, { token, timeoutMs });
      // This answer opens or closes the paid plan, so something that isn't ours must not count as one.
      if (typeof r?.sync_enabled !== "boolean" || typeof r.subscription_status !== "string") {
        throw new TypeError("the answer was not readable");
      }
      return r;
    },
    async createCheckout(token, plan) {
      return request(baseUrl, "/v1/billing/checkout", fetchImpl, {
        method: "POST",
        token,
        body: { plan },
      });
    },
    async createPortal(token) {
      return request(baseUrl, "/v1/billing/portal", fetchImpl, { method: "POST", token });
    },
    async deleteAccount(token) {
      await request(baseUrl, "/v1/account", fetchImpl, { method: "DELETE", token, noReply: true });
    },
    async rotateRecovery(token, body) {
      await request(baseUrl, "/v1/account/recovery/rotate", fetchImpl, {
        method: "POST",
        token,
        body,
        noReply: true,
      });
    },
  };
}
