import { beforeAll, describe, expect, it } from "vitest";
import { adkFromBase64, createAccount, initCrypto, ownerTagFromAdk } from "./crypto";
import { appendNoteItem, setNoteItemDone } from "./mobileNotes";
import {
  ApiError,
  ConflictError,
  PaymentRequiredError,
  UnauthorizedError,
  type AccountInfo,
  type AuthApi,
  type BillingApi,
  type BlobData,
  type LoginResult,
  type ManifestEntry,
  type Plan,
  type PushBody,
  type PushResult,
  type SignupBody,
  type SyncApi,
  type Tokens,
} from "./api";
import {
  SyncManager,
  type LocalSnapshot,
  type MergedSnapshot,
} from "./syncManager";
import type { SyncPersist } from "./syncStore";
import type { OwnerRecord } from "./syncOwner";
import { PLAN_OFFLINE_MS, planState, type PlanRecord } from "./plan";
import type { SyncedTask } from "./syncTypes";
import { toggleDay, type Habit } from "./habits";

// A single shared backend implementing auth + per-user encrypted blob storage,
// mirroring the real server's optimistic-concurrency semantics.
class FakeBackend implements SyncApi, AuthApi, BillingApi {
  users = new Map<
    string,
    {
      auth_hash: string;
      wrapped_adk: string;
      recovery_wrapped_adk: string;
      recovery_auth_hash: string;
      kdf_params: unknown;
    }
  >();
  blobs = new Map<string, Map<string, { ciphertext: string; nonce: string; version: number }>>();
  private n = 0;
  failAuthOnce = false;
  breakRefresh = false;
  // billing gate: when billingEnabled && !syncAllowed, pushes 402 and /account/me
  // reports sync_enabled=false (mirrors the real server's gating).
  billingEnabled = false;
  syncAllowed = true;
  subscriptionStatus = "none";
  transientFail = 0; // when > 0, getManifest throws a network error and decrements
  gate: Promise<void> | null = null; // when set, getManifest blocks on it (simulate in-flight)
  pushGate: Promise<void> | null = null; // when set, the FIRST pushBlob blocks on it
  pushes = 0;
  /** the current server sends no new refresh token; the next one does */
  renewsRefresh = true;
  /** refresh tokens that ran out */
  expired = new Set<string>();
  copyLimit = 50;
  account: Partial<AccountInfo> = {};
  /** the account question gets no usable answer */
  accountError: Error | null = null;
  accountAsked = 0;
  checkoutError: Error | null = null;
  /** carry the next matching call out, but lose the answer */
  loseAnswer: string | null = null;
  offline = false;

  private lose(call: string): void {
    if (this.loseAnswer !== call) return;
    this.loseAnswer = null;
    throw new TypeError("Failed to fetch");
  }

  private mk(kind: string, email: string): string {
    return `${kind}:${email}:${this.n++}`;
  }
  private auth(token: string): string {
    if (this.failAuthOnce) {
      this.failAuthOnce = false;
      throw new UnauthorizedError();
    }
    const [kind, email] = token.split(":");
    if (kind !== "access" || !email || !this.users.has(email)) throw new UnauthorizedError();
    return email;
  }
  private bf(email: string) {
    let m = this.blobs.get(email);
    if (!m) {
      m = new Map();
      this.blobs.set(email, m);
    }
    return m;
  }

  async signup(email: string, body: Omit<SignupBody, "email">): Promise<Tokens> {
    if (this.users.has(email)) throw new ApiError(409, "exists");
    this.users.set(email, {
      auth_hash: body.auth_hash,
      wrapped_adk: body.wrapped_adk,
      recovery_wrapped_adk: body.recovery_wrapped_adk,
      recovery_auth_hash: body.recovery_auth_hash,
      kdf_params: body.kdf_params,
    });
    return { access_token: this.mk("access", email), refresh_token: this.mk("refresh", email), token_type: "bearer" };
  }
  async login(email: string, authHash: string): Promise<LoginResult> {
    if (this.offline) throw new TypeError("Failed to fetch");
    const u = this.users.get(email);
    if (!u || u.auth_hash !== authHash) throw new UnauthorizedError();
    return {
      access_token: this.mk("access", email),
      refresh_token: this.mk("refresh", email),
      token_type: "bearer",
      wrapped_adk: u.wrapped_adk,
      recovery_wrapped_adk: u.recovery_wrapped_adk,
      kdf_params: u.kdf_params as LoginResult["kdf_params"],
    };
  }
  async refresh(refreshToken: string): Promise<{ access_token: string; refresh_token?: string }> {
    if (this.breakRefresh || this.expired.has(refreshToken)) throw new UnauthorizedError();
    const [kind, email] = refreshToken.split(":");
    if (kind !== "refresh" || !this.users.has(email)) throw new UnauthorizedError();
    const access_token = this.mk("access", email);
    return this.renewsRefresh ? { access_token, refresh_token: this.mk("refresh", email) } : { access_token };
  }
  async recoverStart(email: string, recoveryAuthHash: string) {
    const u = this.users.get(email);
    if (!u || u.recovery_auth_hash !== recoveryAuthHash) throw new UnauthorizedError();
    return { recovery_wrapped_adk: u.recovery_wrapped_adk, kdf_params: u.kdf_params as LoginResult["kdf_params"] };
  }
  async recoverComplete(body: {
    email: string;
    recovery_auth_hash: string;
    new_auth_hash: string;
    new_wrapped_adk: string;
    kdf_params: unknown;
    new_recovery_wrapped_adk?: string;
    new_recovery_auth_hash?: string;
  }): Promise<Tokens> {
    const u = this.users.get(body.email);
    if (!u || u.recovery_auth_hash !== body.recovery_auth_hash) throw new UnauthorizedError();
    u.auth_hash = body.new_auth_hash;
    u.wrapped_adk = body.new_wrapped_adk;
    u.kdf_params = body.kdf_params;
    // Mirrors the server: both replacement fields move together or neither does.
    if (body.new_recovery_wrapped_adk && body.new_recovery_auth_hash) {
      u.recovery_wrapped_adk = body.new_recovery_wrapped_adk;
      u.recovery_auth_hash = body.new_recovery_auth_hash;
    }
    this.lose("recoverComplete");
    return { access_token: this.mk("access", body.email), refresh_token: this.mk("refresh", body.email), token_type: "bearer" };
  }
  async rotateRecovery(
    token: string,
    body: { auth_hash?: string; recovery_wrapped_adk: string; recovery_auth_hash: string },
  ): Promise<void> {
    const email = this.auth(token);
    const u = this.users.get(email)!;
    if (!body.auth_hash) throw new ApiError(400, "refused", "password_required");
    if (body.auth_hash !== u.auth_hash) throw new ApiError(400, "refused", "wrong_password");
    u.recovery_wrapped_adk = body.recovery_wrapped_adk;
    u.recovery_auth_hash = body.recovery_auth_hash;
    this.lose("rotateRecovery");
  }
  async getManifest(token: string): Promise<ManifestEntry[]> {
    if (this.gate) await this.gate;
    if (this.transientFail > 0) {
      this.transientFail--;
      throw new TypeError("network down");
    }
    const email = this.auth(token);
    return [...this.bf(email).entries()].map(([key, b]) => ({
      key,
      version: b.version,
      updated_at: String(b.version),
    }));
  }
  async getBlob(token: string, key: string): Promise<BlobData> {
    const email = this.auth(token);
    const b = this.bf(email).get(key);
    if (!b) throw new ApiError(404, "not found");
    return { key, ciphertext: b.ciphertext, nonce: b.nonce, version: b.version, updated_at: String(b.version) };
  }
  async pushBlob(token: string, body: PushBody): Promise<PushResult> {
    this.pushes++;
    if (this.pushGate && this.pushes === 1) await this.pushGate;
    const email = this.auth(token);
    if (this.billingEnabled && !this.syncAllowed) throw new PaymentRequiredError();
    if (body.key.startsWith("notes_conflict:") && this.conflictKeys(email).length >= this.copyLimit) {
      throw new ApiError(413, "too many notes backups");
    }
    const m = this.bf(email);
    const base = body.base_version ?? 0;
    const cur = m.get(body.key);
    if (!cur) {
      if (base !== 0) throw new ConflictError(0);
      m.set(body.key, { ciphertext: body.ciphertext, nonce: body.nonce, version: 1 });
      return { key: body.key, version: 1 };
    }
    if (base !== cur.version) throw new ConflictError(cur.version);
    cur.version += 1;
    cur.ciphertext = body.ciphertext;
    cur.nonce = body.nonce;
    return { key: body.key, version: cur.version };
  }
  async deleteBlob(token: string, key: string): Promise<void> {
    const email = this.auth(token);
    this.bf(email).delete(key);
  }
  async getAccount(token: string): Promise<AccountInfo> {
    this.accountAsked++;
    if (this.accountError) throw this.accountError;
    const email = this.auth(token);
    return {
      email,
      billing_enabled: this.billingEnabled,
      sync_enabled: this.billingEnabled ? this.syncAllowed : true,
      subscription_status: this.subscriptionStatus,
      current_period_end: null,
      ...this.account,
    };
  }
  async createCheckout(token: string, plan: Plan): Promise<{ url: string }> {
    this.auth(token);
    if (this.checkoutError) throw this.checkoutError;
    return { url: `https://checkout.stripe.com/c/${plan}` };
  }
  async createPortal(token: string): Promise<{ url: string }> {
    this.auth(token);
    return { url: "https://billing.stripe.com/p/test" };
  }
  async deleteAccount(token: string): Promise<void> {
    const email = this.auth(token);
    this.users.delete(email);
    this.blobs.delete(email);
  }
  conflictKeys(email: string): string[] {
    return [...this.bf(email).keys()].filter((k) => k.startsWith("notes_conflict:"));
  }
}

let clock = 1000;
const now = () => ++clock;

/** A real notes document. Sync refuses anything that isn't one (see notesDoc.ts). */
const doc = (...lines: string[]) => ({
  type: "doc",
  content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

function makeFakeScheduler() {
  const tasks: { id: number; fn: () => void; ms: number }[] = [];
  let id = 0;
  return {
    scheduler: {
      set: (fn: () => void, ms: number) => {
        const t = { id: id++, fn, ms };
        tasks.push(t);
        return t.id;
      },
      clear: (h: unknown) => {
        const i = tasks.findIndex((t) => t.id === h);
        if (i >= 0) tasks.splice(i, 1);
      },
    },
    // Fire the oldest pending timer, then flush all microtasks (so the async syncNow
    // it triggers runs to completion before we assert).
    runNext: async () => {
      const t = tasks.shift();
      if (t) t.fn();
      await new Promise((r) => setTimeout(r, 0));
    },
    pending: () => tasks.length,
    lastMs: () => (tasks.length ? tasks[tasks.length - 1].ms : null),
  };
}

/** Flush pending microtasks after a fire-and-forget (void) async call. */
const flush = () => new Promise((r) => setTimeout(r, 0));

interface Device {
  mgr: SyncManager;
  local: LocalSnapshot;
  persist: { value: SyncPersist | null };
  plan: { value: PlanRecord | null; states: string[] };
  ctl: {
    failSave: boolean;
    /** Reading the saved session fails. */
    unreadable: boolean;
    /** the notes can't be saved on this device */
    failFlush: boolean;
    /** runs while the session is being saved, before the save is done */
    duringSave: (() => void) | null;
    failErase: boolean;
    ownerSaved: ((r: OwnerRecord) => void) | null;
    erased: { includeKeys: boolean; allAccounts: boolean }[];
    restarts: number;
  };
}

/** One physical install: app data + the owner marker, both shared by every account that
 * signs in on it. Two devices built with the same Install model a shared machine. */
interface Install {
  state: LocalSnapshot;
  owner: { value: OwnerRecord | null; failLoad: boolean };
  /** the remembered plan, and the state after every change of it */
  plan?: { value: PlanRecord | null; states: string[] };
  /** what is really saved of `state`: the app writes it half a second later, or on request */
  disk?: LocalSnapshot;
}

function makeInstall(local?: Partial<LocalSnapshot>): Install {
  return {
    state: {
      tasks: [],
      notesDoc: null,
      habits: [],
      settings: { theme: "system", accent: "clay", spotifyEnabled: true, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell" },
      ...local,
    },
    owner: { value: null, failLoad: false },
  };
}

function makeDevice(
  api: FakeBackend,
  name: string,
  local?: Partial<LocalSnapshot>,
  scheduler?: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void },
  install?: Install,
  /** browser tabs: the saved session they all share */
  sharedSession?: { value: SyncPersist | null },
  debounceMs = 0,
  preserveRemoteTheme = () => false,
): Device {
  const shared = install ?? makeInstall(local);
  const state: LocalSnapshot = shared.state;
  const ownerStore = shared.owner;
  const plan = (shared.plan ??= { value: null, states: [] });
  const putPlan = (r: PlanRecord | null) => {
    plan.value = r;
    plan.states.push(planState(r, clock));
  };
  const persist = sharedSession ?? { value: null as SyncPersist | null };
  const ctl: Device["ctl"] = { failSave: false, failFlush: false, duringSave: null, failErase: false, ownerSaved: null, erased: [], restarts: 0, unreadable: false };
  const mgr = new SyncManager({
    api,
    now,
    debounceMs,
    preserveRemoteTheme,
    persist: {
      load: async () => (ctl.unreadable ? null : persist.value),
      unreadable: () => ctl.unreadable,
      save: async (p) => {
        if (ctl.failSave) throw new Error("disk full");
        const during = ctl.duringSave;
        ctl.duringSave = null;
        during?.();
        persist.value = JSON.parse(JSON.stringify(p)) as SyncPersist;
      },
      clear: async () => {
        persist.value = null;
      },
      newDeviceId: () => `dev-${name}`,
      shared: sharedSession !== undefined,
    },
    eraseDevice: async (opts) => {
      if (ctl.failErase) throw new Error("busy");
      ctl.erased.push(opts);
    },
    restart: () => {
      ctl.restarts++;
    },
    owner: {
      load: async () => {
        if (ownerStore.failLoad) throw new Error("store unavailable");
        return ownerStore.value;
      },
      save: async (r) => {
        ownerStore.value = r;
        ctl.ownerSaved?.(r);
      },
    },
    plan: { load: () => plan.value, save: putPlan, forget: () => putPlan(null) },
    flushLocal: async () => {
      if (ctl.failFlush) return false;
      shared.disk = JSON.parse(JSON.stringify(state)) as LocalSnapshot;
      return true;
    },
    getLocal: () => state,
    onMerged: (m: MergedSnapshot) => {
      state.tasks = m.tasks;
      state.notesDoc = m.notesDoc;
      state.habits = m.habits;
      state.settings = m.settings;
    },
    onChange: () => {},
    ...(scheduler ? { scheduler } : {}),
  });
  return { mgr, local: state, persist, plan, ctl };
}

const task = (id: string, over: Partial<SyncedTask> = {}): SyncedTask => ({
  id,
  text: id,
  done: false,
  order: 0,
  updated_at: now(),
  ...over,
});

beforeAll(async () => {
  await initCrypto();
});

describe("SyncManager", () => {
  it("signup pushes local tasks; a second device login adopts them with NO conflict copy", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("t1")], notesDoc: doc("hello") });
    await a.mgr.signup("User@Example.com", "pw");
    expect(a.mgr.snapshot().status).toBe("idle");
    expect(a.mgr.snapshot().recoveryKey).toBeTypeOf("string"); // shown once
    expect(a.persist.value).not.toBeNull(); // session persisted

    const b = makeDevice(api, "B");
    await b.mgr.login("user@example.com", "pw");
    expect(b.mgr.snapshot().status).toBe("idle");
    expect(b.local.tasks.map((t) => t.id)).toEqual(["t1"]);
    expect(b.local.notesDoc).toEqual(doc("hello"));
    expect(api.conflictKeys("user@example.com")).toHaveLength(0); // null-doc guard worked
  });

  it("propagates a task created on device B back to device A", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("two@e.com", "pw");
    const b = makeDevice(api, "B");
    await b.mgr.login("two@e.com", "pw");

    b.local.tasks = [task("fromB")];
    b.mgr.notifyTasksChanged();
    await b.mgr.syncNow();
    await a.mgr.syncNow();
    expect(a.local.tasks.map((t) => t.id)).toContain("fromB");
  });

  it("recovers from a 401 by refreshing the access token and retrying", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("t1")] });
    await a.mgr.signup("r@e.com", "pw");
    api.failAuthOnce = true; // next sync's first call 401s
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("idle");
    expect(a.mgr.snapshot().lastError).toBeNull();
  });

  it("goes to needs-relogin when the refresh also fails", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("nr@e.com", "pw");
    api.failAuthOnce = true;
    api.breakRefresh = true;
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("needs-relogin");
  });

  it("logout clears the persisted session and returns to signed-out", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("out@e.com", "pw");
    expect(a.persist.value).not.toBeNull();
    await a.mgr.logout();
    expect(a.mgr.snapshot().status).toBe("signed-out");
    expect(a.mgr.snapshot().email).toBeNull();
    expect(a.persist.value).toBeNull();
  });

  it("surfaces a friendly error for a duplicate signup", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("dup@e.com", "pw");
    const b = makeDevice(api, "B");
    await expect(b.mgr.signup("dup@e.com", "pw")).rejects.toThrow();
    expect(b.mgr.snapshot().lastError).toMatch(/already exists/i);
  });

  it("surfaces a sync error when local persistence fails (not a false 'synced')", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("t1")] });
    a.ctl.failSave = true; // make the on-disk write fail: a sync cycle must NOT report success
    await a.mgr.signup("persistfail@e.com", "pw");
    expect(a.mgr.snapshot().status).toBe("error");
    expect(a.mgr.snapshot().lastError).toBeTruthy();
  });

  it("pauses (does not push) when the subscription is inactive, then resumes once active", async () => {
    const api = new FakeBackend();
    api.billingEnabled = true;
    api.syncAllowed = false; // no active subscription yet
    const a = makeDevice(api, "A", { tasks: [task("t1")] });
    await a.mgr.signup("pause@e.com", "pw");
    expect(a.mgr.snapshot().status).toBe("paused");
    expect(a.mgr.snapshot().billingEnabled).toBe(true);
    expect(a.mgr.snapshot().syncEnabled).toBe(false);
    expect(api.blobs.get("pause@e.com")?.get("tasks")).toBeUndefined(); // nothing pushed

    // subscription becomes active; a refresh + sync now pushes
    api.syncAllowed = true;
    await a.mgr.refreshAccount();
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("idle");
    expect(api.blobs.get("pause@e.com")?.get("tasks")).toBeDefined();
  });

  it("transitions to paused if a push is rejected mid-session (402)", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("t1")] });
    await a.mgr.signup("lapse@e.com", "pw"); // billing off at signup -> idle
    expect(a.mgr.snapshot().status).toBe("idle");
    // subscription lapses
    api.billingEnabled = true;
    api.syncAllowed = false;
    a.local.tasks = [...a.local.tasks, task("t2")];
    a.mgr.notifyTasksChanged();
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("paused");
    expect(a.mgr.snapshot().syncEnabled).toBe(false);
  });

  it("startCheckout and openPortal return Stripe URLs", async () => {
    const api = new FakeBackend();
    api.billingEnabled = true;
    const a = makeDevice(api, "A");
    await a.mgr.signup("buy@e.com", "pw");
    expect(await a.mgr.startCheckout("monthly")).toMatch(/checkout\.stripe\.com/);
    expect(await a.mgr.openPortal()).toMatch(/billing\.stripe\.com/);
  });

  it("surfaces a friendly error for a wrong-password login", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("wp@e.com", "right");
    const b = makeDevice(api, "B");
    await expect(b.mgr.login("wp@e.com", "wrong")).rejects.toThrow();
    expect(b.mgr.snapshot().lastError).toMatch(/incorrect/i);
  });

  it("recovers the password with the recovery key and unlocks existing data", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("t1")], notesDoc: doc("secret") });
    await a.mgr.signup("rec@e.com", "old");
    const recoveryKey = a.mgr.snapshot().recoveryKey!;

    const b = makeDevice(api, "B");
    await b.mgr.recover("rec@e.com", recoveryKey, "newpass");
    expect(b.mgr.snapshot().status).toBe("idle");
    expect(b.local.tasks.map((t) => t.id)).toEqual(["t1"]);
    expect(b.local.notesDoc).toEqual(doc("secret"));

    const c = makeDevice(api, "C");
    await expect(c.mgr.login("rec@e.com", "old")).rejects.toThrow(); // old password dead
    const d = makeDevice(api, "D");
    await d.mgr.login("rec@e.com", "newpass"); // new password works
    expect(d.mgr.snapshot().status).toBe("idle");
  });

  it("rejects recovery with a wrong recovery key (friendly error)", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("rk@e.com", "pw");
    const wrong = (await createAccount("other@e.com", "pw")).recoveryKey;
    const b = makeDevice(api, "B");
    await expect(b.mgr.recover("rk@e.com", wrong, "new")).rejects.toThrow();
    expect(b.mgr.snapshot().lastError).toMatch(/recovery key/i);
  });

  it("lists, restores (swap+backup), and discards notes conflict copies", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("current") });
    await a.mgr.signup("cf@e.com", "pw");
    const ckey = await a.mgr.seedConflictForTest({ doc: doc("older"), updated_at: 100 });

    const list = await a.mgr.listConflicts();
    expect(list.map((c) => c.key)).toContain(ckey);

    await a.mgr.restoreConflict(ckey);
    expect(a.local.notesDoc).toEqual(doc("older")); // restored into the app

    const after = await a.mgr.listConflicts();
    expect(after.map((c) => c.key)).not.toContain(ckey); // restored copy removed
    expect(after).toHaveLength(1); // the previous current note was backed up
  });

  it("discards a conflict copy", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("cf2@e.com", "pw");
    const ckey = await a.mgr.seedConflictForTest({ doc: doc("x"), updated_at: 5 });
    await a.mgr.discardConflict(ckey);
    expect((await a.mgr.listConflicts()).map((c) => c.key)).not.toContain(ckey);
  });

  it("restore propagates the restored doc to other devices even if getLocal lags (async setState)", async () => {
    const api = new FakeBackend();
    // Device A wired like React: getLocal() returns `committed`, which onMerged does NOT
    // update synchronously (mimics setState not flushing before the continuation). The OLD
    // code's syncNow would read the stale `committed` note and overwrite the restore.
    const committed: LocalSnapshot = {
      tasks: [],
      notesDoc: doc("current"),
      habits: [],
      settings: { theme: "system", accent: "clay", spotifyEnabled: true, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell" },
    };
    let applied: MergedSnapshot | null = null;
    const persist = { value: null as SyncPersist | null };
    const ownerRec = { value: null as OwnerRecord | null };
    const mgrA = new SyncManager({
      api,
      now,
      debounceMs: 0,
      persist: {
        load: async () => persist.value,
        save: async (p) => {
          persist.value = p;
        },
        clear: async () => {
          persist.value = null;
        },
        newDeviceId: () => "dev-async",
      },
      owner: {
        load: async () => ownerRec.value,
        save: async (r) => {
          ownerRec.value = r;
        },
      },
      getLocal: () => committed, // never reflects the restore
      onMerged: (m) => {
        applied = m;
      },
      onChange: () => {},
    });
    await mgrA.signup("async@e.com", "pw");
    const ckey = await mgrA.seedConflictForTest({ doc: doc("older"), updated_at: 100 });
    await mgrA.restoreConflict(ckey);
    expect((applied as MergedSnapshot | null)?.notesDoc).toEqual(doc("older")); // applied into the app

    // Device B logs in fresh: the SERVER must hold the restored doc, not the stale "current".
    const b = makeDevice(api, "B");
    await b.mgr.login("async@e.com", "pw");
    expect(b.local.notesDoc).toEqual(doc("older"));
  });

  it("deletes the account, signs out, and leaves local data intact", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("keep")], notesDoc: doc("mine") });
    await a.mgr.signup("del@e.com", "pw");
    expect(api.users.has("del@e.com")).toBe(true);

    await a.mgr.deleteAccount();
    expect(api.users.has("del@e.com")).toBe(false); // server account gone
    expect(a.mgr.snapshot().status).toBe("signed-out");
    expect(a.persist.value).toBeNull(); // session cleared
    expect(a.local.tasks.map((t) => t.id)).toEqual(["keep"]); // local data untouched
    expect(a.local.notesDoc).toEqual(doc("mine"));
  });

  it("retries a transient failure after backoff, then succeeds", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("off@e.com", "pw"); // first sync succeeds (transientFail=0)
    api.transientFail = 1;
    a.local.tasks = [...a.local.tasks, task("t2")];
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("error");
    expect(a.mgr.snapshot().lastError).toMatch(/retry/i);
    expect(fk.pending()).toBe(1);
    expect(fk.lastMs()).toBe(2000);
    await fk.runNext(); // backoff fires, this time the manifest succeeds
    expect(a.mgr.snapshot().status).toBe("idle");
  });

  it("grows backoff exponentially and caps at 60s", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("cap@e.com", "pw");
    api.transientFail = 100; // always fails
    await a.mgr.syncNow();
    const seen = [fk.lastMs()];
    for (let i = 0; i < 6; i++) {
      await fk.runNext();
      seen.push(fk.lastMs());
    }
    expect(seen).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  });

  it("a successful sync resets the backoff", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("reset@e.com", "pw");
    api.transientFail = 1;
    await a.mgr.syncNow();
    expect(fk.lastMs()).toBe(2000);
    await fk.runNext(); // succeeds -> reset
    expect(a.mgr.snapshot().status).toBe("idle");
    api.transientFail = 1;
    await a.mgr.syncNow();
    expect(fk.lastMs()).toBe(2000); // base again, not 4000
  });

  it("does not auto-retry on terminal needs-relogin", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("term@e.com", "pw");
    api.failAuthOnce = true;
    api.breakRefresh = true;
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("needs-relogin");
    expect(fk.pending()).toBe(0); // no backoff timer
  });

  it("onOnline cancels backoff and syncs immediately", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("on@e.com", "pw");
    api.transientFail = 1;
    await a.mgr.syncNow();
    expect(fk.pending()).toBe(1);
    api.transientFail = 0;
    a.mgr.onOnline();
    await flush();
    expect(fk.pending()).toBe(0); // backoff cancelled
    expect(a.mgr.snapshot().status).toBe("idle");
  });

  it("logout clears a pending backoff timer", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("lo@e.com", "pw");
    api.transientFail = 5;
    await a.mgr.syncNow();
    expect(fk.pending()).toBe(1);
    await a.mgr.logout();
    expect(fk.pending()).toBe(0);
    expect(a.mgr.snapshot().status).toBe("signed-out");
  });

  it("logout during an in-flight (then succeeding) sync stays signed-out", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("race1@e.com", "pw");
    let release!: () => void;
    api.gate = new Promise<void>((r) => (release = r));
    const p = a.mgr.syncNow(); // blocks inside getManifest
    await flush();
    await a.mgr.logout(); // sign out while the cycle is awaiting
    api.gate = null;
    release();
    await p;
    expect(a.mgr.snapshot().status).toBe("signed-out"); // not "idle"
    expect(fk.pending()).toBe(0);
  });

  it("logout during an in-flight (then failing) sync leaves no error status or orphaned backoff", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("race2@e.com", "pw");
    let release!: () => void;
    api.gate = new Promise<void>((r) => (release = r));
    api.transientFail = 1; // it will throw a transient error once the gate releases
    const p = a.mgr.syncNow();
    await flush();
    await a.mgr.logout();
    api.gate = null;
    release();
    await p;
    expect(a.mgr.snapshot().status).toBe("signed-out"); // not "error"
    expect(fk.pending()).toBe(0); // no orphaned backoff timer
  });

  it("a settings change made DURING an in-flight sync is not reverted by the completing cycle", async () => {
    // Repro of the theme-toggle revert: the user flips the theme while a sync cycle
    // (whose snapshot was frozen BEFORE the flip) is still in flight. The completing
    // cycle must NOT roll the user's choice back to the stale snapshot value.
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(
      api,
      "A",
      { settings: { theme: "dark", accent: "clay", spotifyEnabled: true, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell" } },
      fk.scheduler,
    );
    await a.mgr.signup("theme-race@e.com", "pw"); // initial push: settings(theme=dark)
    expect(a.local.settings.theme).toBe("dark");

    // Start a cycle that blocks in-flight; its snapshot is frozen at theme=dark.
    let release!: () => void;
    api.gate = new Promise<void>((r) => (release = r));
    const p = a.mgr.syncNow();
    await flush(); // reach the gated getManifest

    // User switches the theme while the cycle is in flight (mirrors changeTheme()).
    a.local.settings = { ...a.local.settings, theme: "light" };
    a.mgr.notifySettingsChanged(now());

    // Cycle completes.
    api.gate = null;
    release();
    await p;

    expect(a.local.settings.theme).toBe("light"); // the user's choice must survive
  });

  it("a task ADDED during an in-flight sync is not reverted by the completing cycle", async () => {
    // Repro of "add a task and it disappears": the user adds a task while a sync cycle
    // (snapshot frozen BEFORE the add) is in flight. The completing cycle must NOT roll
    // the list back to the stale snapshot, dropping the new task.
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("task-add-race@e.com", "pw"); // initial push: tasks=[t1]
    expect(a.local.tasks.map((t) => t.id)).toEqual(["t1"]);

    // Start a cycle that blocks in-flight; its snapshot is frozen at [t1].
    let release!: () => void;
    api.gate = new Promise<void>((r) => (release = r));
    const p = a.mgr.syncNow();
    await flush(); // reach the gated getManifest

    // User adds t2 while the cycle is in flight (mirrors App.updateTasks()).
    a.local.tasks = [...a.local.tasks, task("t2")];
    a.mgr.notifyTasksChanged();

    api.gate = null;
    release();
    await p;

    expect(a.local.tasks.map((t) => t.id)).toContain("t2"); // the add must survive
  });

  it("a task DELETED during an in-flight sync is not reverted by the completing cycle", async () => {
    // Repro of "remove a task and it comes back": the user tombstones a task while a sync
    // cycle (snapshot frozen BEFORE the delete) is in flight. The completing cycle must NOT
    // resurrect it from the stale snapshot.
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1"), task("t2")] }, fk.scheduler);
    await a.mgr.signup("task-del-race@e.com", "pw"); // initial push: [t1, t2]

    let release!: () => void;
    api.gate = new Promise<void>((r) => (release = r));
    const p = a.mgr.syncNow();
    await flush();

    // User deletes t2 (tombstone) while the cycle is in flight (mirrors updateTasks()).
    a.local.tasks = a.local.tasks.map((t) =>
      t.id === "t2" ? { ...t, deleted: true, updated_at: now() } : t,
    );
    a.mgr.notifyTasksChanged();

    api.gate = null;
    release();
    await p;

    expect(a.local.tasks.find((t) => t.id === "t2")?.deleted).toBe(true); // stays deleted
  });
});

// F1: on a shared install, logout deliberately leaves tasks/notes behind. A DIFFERENT
// account signing in afterwards must not adopt them (they'd be pushed into that
// account's cloud blobs), and must not destroy them either.
describe("SyncManager — shared-install account switching", () => {
  it("does not push the previous account's tasks into a newly created account", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice notes") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout(); // by design: Alice's tasks/notes stay in the app

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");

    // Read Bob's account from a clean install: none of Alice's data may be in it.
    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.tasks.map((t) => t.id)).toEqual([]);
    expect(c.local.notesDoc).toBeNull();
  });

  it("does not push the previous account's tasks into an existing account on login", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone", { tasks: [task("bob-1")] });
    await bobsPhone.mgr.signup("bob@example.com", "pw");

    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice notes") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login("bob@example.com", "pw");

    // The shared install now shows Bob's cloud data only.
    expect(install.state.tasks.filter((t) => !t.deleted).map((t) => t.id)).toEqual(["bob-1"]);
    expect(install.state.notesDoc).not.toEqual(doc("alice notes"));

    // And Bob's cloud account never received Alice's task.
    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.tasks.map((t) => t.id)).toEqual(["bob-1"]);
  });

  it("preserves the previous account's unsynced local data instead of wiping it", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice notes") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();
    // Alice keeps working locally after signing out — this is unsynced, unrecoverable data.
    install.state.tasks = [...install.state.tasks, task("alice-offline")];
    install.state.notesDoc = doc("alice edited offline");

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    await b.mgr.logout();

    // Alice signs back in on the same install: her offline work comes back.
    const a2 = makeDevice(api, "A2", undefined, undefined, install);
    await a2.mgr.login("alice@example.com", "pw");
    expect(install.state.tasks.filter((t) => !t.deleted).map((t) => t.id).sort()).toEqual([
      "alice-1",
      "alice-offline",
    ]);
    expect(install.state.notesDoc).toEqual(doc("alice edited offline"));
  });

  it("keeps adopting local data for the same account signing back in", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();
    install.state.tasks = [...install.state.tasks, task("alice-2")];

    const a2 = makeDevice(api, "A2", undefined, undefined, install);
    await a2.mgr.login("alice@example.com", "pw");

    // Same owner → normal adopt-and-push, so the new task reaches the cloud.
    const c = makeDevice(api, "C");
    await c.mgr.login("alice@example.com", "pw");
    expect(c.local.tasks.map((t) => t.id).sort()).toEqual(["alice-1", "alice-2"]);
  });

  it("does not leak the previous account's data through a password recovery", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone");
    await bobsPhone.mgr.signup("bob@example.com", "pw");
    const recoveryKey = bobsPhone.mgr.snapshot().recoveryKey!;

    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice notes") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.recover("bob@example.com", recoveryKey, "newpw");

    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "newpw");
    expect(c.local.tasks.map((t) => t.id)).toEqual([]);
    expect(c.local.notesDoc).toBeNull();
  });

  it("records an owner marker that survives logout and never stores the email", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");

    const afterLogin = install.owner.value;
    expect(afterLogin?.tag).toBeTypeOf("string");
    await a.mgr.logout();
    expect(install.owner.value?.tag).toBe(afterLogin?.tag); // marker outlives the session
    expect(JSON.stringify(install.owner.value)).not.toContain("alice@example.com");
  });
});

// The owner marker is what keeps accounts apart, so a marker that can't be read must not
// silently degrade into "this data belongs to nobody" — that is the leak again.
describe("SyncManager — unreadable owner marker", () => {
  it("fails the login instead of adopting local data when the marker can't be read", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone");
    await bobsPhone.mgr.signup("bob@example.com", "pw");

    const install = makeInstall({ tasks: [task("alice-1")] });
    const b = makeDevice(api, "B", undefined, undefined, install);
    install.owner.failLoad = true;

    await expect(b.mgr.login("bob@example.com", "pw")).rejects.toThrow();
    expect(b.mgr.snapshot().status).toBe("error");

    // Bob's account is untouched by Alice's task.
    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.tasks.map((t) => t.id)).toEqual([]);
  });

  it("treats a malformed marker as an unknown owner: preserves the data, adopts nothing", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone");
    await bobsPhone.mgr.signup("bob@example.com", "pw");

    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice notes") });
    install.owner.value = { garbage: true } as unknown as OwnerRecord;
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login("bob@example.com", "pw");

    expect(b.mgr.snapshot().status).toBe("idle"); // sign-in still works
    const stashedTasks = Object.values(install.owner.value!.stash).flatMap((s) => s.tasks);
    expect(stashedTasks.map((t) => t.id)).toEqual(["alice-1"]); // nothing destroyed

    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.tasks.map((t) => t.id)).toEqual([]); // nothing leaked
  });
});

// The sign-in swap holds an authoritative copy of the working data (the app applies it
// asynchronously). restoreConflict() replaces the note through a different path, so that
// copy must not survive to overwrite the restore on the next cycle.
describe("SyncManager — restore after a sign-in swap", () => {
  it("keeps a restored conflict copy as the current note after the next sync cycle", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone", { notesDoc: doc("bob current") });
    await bobsPhone.mgr.signup("bob@example.com", "pw");

    // Bob signs in on a shared install where Alice's data was left behind → swap path.
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice notes") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login("bob@example.com", "pw");
    expect(install.state.notesDoc).toEqual(doc("bob current")); // Bob's own note pulled

    const ckey = await b.mgr.seedConflictForTest({ doc: doc("restored"), updated_at: 100 });
    await b.mgr.restoreConflict(ckey);
    expect(install.state.notesDoc).toEqual(doc("restored"));

    await b.mgr.syncNow();
    expect(install.state.notesDoc).toEqual(doc("restored")); // not reverted locally

    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.notesDoc).toEqual(doc("restored")); // and not reverted on the server
  });
});

// ---------------------------------------------------------------------------
// Audit follow-ups: the set-aside data is now visible and recoverable (M1), the
// ownership marker is established on every startup path (L7), and the recovery
// key can be replaced (M3).
// ---------------------------------------------------------------------------

describe("SyncManager — set-aside data is visible and restorable (M1)", () => {
  it("delete-account then a new signup lists the old data instead of silently dropping it", async () => {
    // The reported shape of the bug: deleteAccount() calls logout(), which deliberately
    // leaves owner.tag pointing at the now-deleted account. The next account created here
    // is a tag mismatch, so the user's own tasks and notes are stashed and the app is
    // handed {tasks: [], notesDoc: null}. There was no in-app route back — the stash key
    // is the owner tag of an account whose server record is gone, and re-registering the
    // same email mints a fresh ADK and therefore a different tag.
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("mine-1")], notesDoc: doc("my notes") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("me@example.com", "pw");
    await a.mgr.deleteAccount();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("me@example.com", "pw"); // same email, brand new account
    expect(install.state.tasks.filter((t) => !t.deleted)).toEqual([]); // app looks empty…

    const snap = b.mgr.snapshot();
    expect(snap.dataSetAsideThisSession).toBe(true); // …and says so
    expect(snap.stashedOwners).toHaveLength(1);
    expect(snap.stashedOwners[0].taskCount).toBe(1);
    expect(snap.stashedOwners[0].notePreview).toBe("my notes");
  });

  it("restoreStash brings the data back and pushes it to the signed-in account", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("mine-1")], notesDoc: doc("my notes") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("me@example.com", "pw");
    await a.mgr.deleteAccount();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("me@example.com", "pw");
    const [stashed] = b.mgr.snapshot().stashedOwners;

    await b.mgr.restoreStash(stashed.tag);
    expect(install.state.tasks.filter((t) => !t.deleted).map((t) => t.id)).toEqual(["mine-1"]);
    expect(install.state.notesDoc).toEqual(doc("my notes"));
    expect(b.mgr.snapshot().dataSetAsideThisSession).toBe(false);

    // It reaches the cloud, so another device sees it too.
    await b.mgr.syncNow();
    const c = makeDevice(api, "C");
    await c.mgr.login("me@example.com", "pw");
    expect(c.local.tasks.filter((t) => !t.deleted).map((t) => t.id)).toEqual(["mine-1"]);
    expect(c.local.notesDoc).toEqual(doc("my notes"));
  });

  it("restoreStash parks the current data so the swap is reversible", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    install.state.tasks = [task("bob-1")];
    b.mgr.notifyTasksChanged(); // a real user edit; the app's state is live again

    const [alice] = b.mgr.snapshot().stashedOwners;
    await b.mgr.restoreStash(alice.tag);
    expect(install.state.tasks.map((t) => t.id)).toEqual(["alice-1"]);

    // Bob's data went into the stash rather than being discarded.
    const [bob] = b.mgr.snapshot().stashedOwners;
    expect(bob).toBeDefined();
    await b.mgr.restoreStash(bob.tag);
    expect(install.state.tasks.map((t) => t.id)).toEqual(["bob-1"]);
  });

  it("discardStash removes an entry permanently", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    const [alice] = b.mgr.snapshot().stashedOwners;
    await b.mgr.discardStash(alice.tag);
    expect(b.mgr.snapshot().stashedOwners).toEqual([]);
  });

  it("deleteAccount(alsoEraseLocal) clears the working data and every stash", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    install.state.tasks = [task("bob-1")];
    expect(b.mgr.snapshot().stashedOwners).toHaveLength(1);

    await b.mgr.deleteAccount(true);
    expect(install.state.tasks).toEqual([]);
    expect(install.state.notesDoc).toBeNull();
    expect(b.mgr.snapshot().stashedOwners).toEqual([]);
    expect(install.owner.value).toEqual({ tag: null, stash: {} });
  });

  it("the stash survives sign-out, because the data does", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    expect(b.mgr.snapshot().stashedOwners).toHaveLength(1);
    await b.mgr.logout();
    expect(b.mgr.snapshot().stashedOwners).toHaveLength(1);
  });
});

describe("SyncManager — ownership marker on the no-session startup path (L7)", () => {
  it("marks pre-existing data as unowned when an install has never recorded an owner", async () => {
    // init() returned before claimResumedSession() when no session was persisted, so an
    // install that signed out before upgrading never got the migration backfill on ANY
    // launch. Its data stayed "unowned", and the next account to sign in adopted it — and
    // pushed someone else's tasks and notes into its own cloud blobs.
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("someone-elses")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.init();
    expect(install.owner.value?.tag).toBe("unknown-owner");

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("newcomer@example.com", "pw");
    // Not adopted: set aside intact, and offered back through the stash UI.
    expect(install.state.tasks.filter((t) => !t.deleted)).toEqual([]);
    expect(b.mgr.snapshot().stashedOwners).toHaveLength(1);

    const c = makeDevice(api, "C");
    await c.mgr.login("newcomer@example.com", "pw");
    expect(c.local.tasks.filter((t) => !t.deleted)).toEqual([]);
  });

  it("leaves a genuinely empty install adoptable, so a first signup keeps its tasks", async () => {
    // The other half: on a fresh install there is nothing to protect, so the tasks someone
    // types before creating an account must still come with them.
    const api = new FakeBackend();
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.init();
    expect(install.owner.value).toEqual({ tag: null, stash: {} });

    install.state.tasks = [task("typed-before-signup")];
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("first@example.com", "pw");
    expect(install.state.tasks.map((t) => t.id)).toEqual(["typed-before-signup"]);

    const c = makeDevice(api, "C");
    await c.mgr.login("first@example.com", "pw");
    expect(c.local.tasks.map((t) => t.id)).toEqual(["typed-before-signup"]);
  });

  it("does not overwrite an ownership marker that already exists", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    const tag = install.owner.value?.tag;
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.init(); // no session persisted for B
    expect(install.owner.value?.tag).toBe(tag); // still Alice's, not "unknown-owner"
  });
});

describe("SyncManager — recovery key rotation (M3)", () => {
  it("replaces the recovery key and kills the old one", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("rot@example.com", "pw");
    const original = a.mgr.snapshot().recoveryKey!;
    a.mgr.dismissRecoveryKey();

    a.mgr.prepareRecoveryKey();
    const replacement = a.mgr.snapshot().newRecoveryKey!;
    expect(replacement).toBeTypeOf("string");
    expect(replacement).not.toBe(original);
    await a.mgr.activateRecoveryKey("pw");
    expect(a.mgr.snapshot().newRecoveryKey).toBeNull();

    // The old key no longer recovers the account…
    const b = makeDevice(api, "B");
    await expect(b.mgr.recover("rot@example.com", original, "new-password-here")).rejects.toThrow();
    // …and the replacement does, unwrapping the SAME ADK (so nothing was re-encrypted).
    const c = makeDevice(api, "C");
    await c.mgr.recover("rot@example.com", replacement, "new-password-here");
    expect(c.mgr.snapshot().status).toBe("idle");
  });

  it("leaves the password alone when only the recovery key rotates", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("t1")] });
    await a.mgr.signup("rot2@example.com", "pw");
    a.mgr.dismissRecoveryKey();
    a.mgr.prepareRecoveryKey();
    await a.mgr.activateRecoveryKey("pw");

    const b = makeDevice(api, "B");
    await b.mgr.login("rot2@example.com", "pw");
    expect(b.local.tasks.map((t) => t.id)).toEqual(["t1"]); // same ADK, blobs still readable
  });

  it("a password reset burns the recovery key it used", async () => {
    // Whoever ran the reset proved they hold the key. Leaving it valid hands an attacker a
    // permanent second credential, and leaves the real owner able only to ping-pong the
    // password back and forth.
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("burn@example.com", "pw");
    const used = a.mgr.snapshot().recoveryKey!;
    a.mgr.dismissRecoveryKey();

    const b = makeDevice(api, "B");
    await b.mgr.recover("burn@example.com", used, "brand-new-password");
    const replacement = b.mgr.snapshot().recoveryKey!;
    expect(replacement).not.toBe(used);
    expect(b.mgr.snapshot().recoveryKeyIsRotation).toBe(true);

    const c = makeDevice(api, "C");
    await expect(c.mgr.recover("burn@example.com", used, "another-password")).rejects.toThrow();
  });
});

describe("SyncManager — signing out mid-cycle must not corrupt the account", () => {
  it("does not push a blob sealed under a zeroed key", async () => {
    // logout() zeroes the ADK buffer in place, and a sync cycle holds that same reference
    // across six-plus awaited round trips. Most of the time a mid-cycle sign-out is caught
    // by the next pull, which fails to decrypt and aborts — but the FIRST sync of a new
    // account performs no pulls at all (every blob is a create), so there is nothing to
    // abort: tasks is pushed with the real key, logout lands, and settings and notes are
    // then sealed under 32 zero bytes and accepted by the server (the access token was
    // captured before sign-out, and logout is client-side). The account's settings and
    // notes ciphertext is now undecryptable by every device, forever.
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("t1")], notesDoc: doc("real notes") });

    let release!: () => void;
    api.pushGate = new Promise<void>((r) => {
      release = r;
    });
    const signup = a.mgr.signup("midflight@example.com", "pw");
    await flush(); // reaches the gated first push (tasks)
    await a.mgr.logout(); // lands between the tasks push and the settings encrypt
    release();
    api.pushGate = null;
    await signup.catch(() => {});

    // Every blob the interrupted cycle wrote must still open with the real key.
    const b = makeDevice(api, "B");
    await b.mgr.login("midflight@example.com", "pw");
    expect(b.mgr.snapshot().lastError).toBeNull();
    expect(b.mgr.snapshot().status).toBe("idle");
  });
});

// Habits travel everywhere tasks do: the same blob-per-account sync, the same owner
// marker and stash. Each leak test below mirrors a task one above; the first test is the
// positive control that habits DO reach another device of the same account, so the "C
// sees nothing" assertions can't pass just because habits never sync at all.
describe("SyncManager — habits", () => {
  const habit = (id: string, over: Partial<Habit> = {}): Habit => {
    const t = now();
    return { id, name: id, order: 0, created_at: t, updated_at: t, meta_at: t, days: {}, ...over };
  };
  const live = (hs: Habit[]) => hs.filter((h) => !h.deleted).map((h) => h.id).sort();

  it("signup pushes local habits and a second device of the same account gets them", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { habits: [toggleDay(habit("gym"), "2026-12-08", now())] });
    await a.mgr.signup("habits@example.com", "pw");
    const b = makeDevice(api, "B");
    await b.mgr.login("habits@example.com", "pw");
    expect(live(b.local.habits)).toEqual(["gym"]);
    expect(b.local.habits[0].days["2026-12-08"]?.done).toBe(true);
  });

  it("a habit change notified on device B reaches device A", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { habits: [habit("gym")] });
    await a.mgr.signup("habits2@example.com", "pw");
    const b = makeDevice(api, "B");
    await b.mgr.login("habits2@example.com", "pw");

    b.local.habits = [toggleDay(b.local.habits[0], "2026-12-08", now()), habit("read", { order: 1 })];
    b.mgr.notifyHabitsChanged();
    await b.mgr.syncNow();
    await a.mgr.syncNow();
    expect(live(a.local.habits)).toEqual(["gym", "read"]);
    expect(a.local.habits.find((h) => h.id === "gym")?.days["2026-12-08"]?.done).toBe(true);
  });

  it("a habit added during an in-flight sync is not reverted by the completing cycle", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { habits: [habit("h1")] }, fk.scheduler);
    await a.mgr.signup("habit-race@e.com", "pw");

    let release!: () => void;
    api.gate = new Promise<void>((r) => (release = r));
    const p = a.mgr.syncNow();
    await flush();
    a.local.habits = [...a.local.habits, habit("h2", { order: 1 })];
    a.mgr.notifyHabitsChanged();
    api.gate = null;
    release();
    await p;
    expect(live(a.local.habits)).toEqual(["h1", "h2"]);
  });

  it("does not push the previous account's habits into a newly created account", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ habits: [habit("alice-habit")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    expect(live(install.state.habits)).toEqual([]);
    expect(b.mgr.snapshot().dataSetAsideThisSession).toBe(true);

    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.habits).toEqual([]);
  });

  it("does not push the previous account's habits into an existing account on login", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone", { habits: [habit("bob-habit")] });
    await bobsPhone.mgr.signup("bob@example.com", "pw");

    const install = makeInstall({ habits: [habit("alice-habit")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login("bob@example.com", "pw");
    expect(live(install.state.habits)).toEqual(["bob-habit"]);

    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(live(c.local.habits)).toEqual(["bob-habit"]);
  });

  it("does not leak the previous account's habits through a password recovery", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone");
    await bobsPhone.mgr.signup("bob@example.com", "pw");
    const recoveryKey = bobsPhone.mgr.snapshot().recoveryKey!;

    const install = makeInstall({ habits: [habit("alice-habit")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.recover("bob@example.com", recoveryKey, "newpw");

    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "newpw");
    expect(c.local.habits).toEqual([]);
  });

  it("preserves the previous account's unsynced habits and gives them back on re-login", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ habits: [habit("alice-1")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();
    install.state.habits = [...install.state.habits, habit("alice-offline", { order: 1 })];

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    await b.mgr.logout();

    const a2 = makeDevice(api, "A2", undefined, undefined, install);
    await a2.mgr.login("alice@example.com", "pw");
    expect(live(install.state.habits)).toEqual(["alice-1", "alice-offline"]);
  });

  it("a malformed owner marker sets habits aside and adopts none of them", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone");
    await bobsPhone.mgr.signup("bob@example.com", "pw");

    const install = makeInstall({ habits: [habit("alice-habit")] });
    install.owner.value = { garbage: true } as unknown as OwnerRecord;
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login("bob@example.com", "pw");

    const stashed = Object.values(install.owner.value!.stash).flatMap((s) => s.habits ?? []);
    expect(stashed.map((h) => h.id)).toEqual(["alice-habit"]);
    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.habits).toEqual([]);
  });

  it("an install holding only habits and no owner marker is set aside as unknown-owner (L7)", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ habits: [habit("someone-elses")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.init();
    expect(install.owner.value?.tag).toBe("unknown-owner");

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("newcomer@example.com", "pw");
    expect(live(install.state.habits)).toEqual([]);
    expect(b.mgr.snapshot().stashedOwners[0].habitCount).toBe(1);
    expect(b.mgr.snapshot().dataSetAsideReason).toBe("unknown");

    const c = makeDevice(api, "C");
    await c.mgr.login("newcomer@example.com", "pw");
    expect(c.local.habits).toEqual([]);
  });

  it("restoreStash brings habits back, pushes them to the signed-in account, and parks the current ones", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ habits: [habit("mine")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("me@example.com", "pw");
    await a.mgr.deleteAccount();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("me@example.com", "pw");
    install.state.habits = [habit("new-account-habit")];
    b.mgr.notifyHabitsChanged();
    const [old] = b.mgr.snapshot().stashedOwners;
    expect(old.habitCount).toBe(1);

    await b.mgr.restoreStash(old.tag);
    expect(live(install.state.habits)).toEqual(["mine"]);
    await b.mgr.syncNow();
    const c = makeDevice(api, "C");
    await c.mgr.login("me@example.com", "pw");
    // restoring merges into the account like tasks: both the restored and the one that
    // had already synced to this account are there
    expect(live(c.local.habits)).toContain("mine");

    // what was on screen went into the stash, so the swap is reversible
    const [parked] = b.mgr.snapshot().stashedOwners;
    expect(parked.habitCount).toBe(1);
  });

  it("discardStash removes set-aside habits", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ habits: [habit("alice-habit")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    const [alice] = b.mgr.snapshot().stashedOwners;
    await b.mgr.discardStash(alice.tag);
    expect(b.mgr.snapshot().stashedOwners).toEqual([]);
    expect(JSON.stringify(install.owner.value)).not.toContain("alice-habit");
  });

  it("deleteAccount(alsoEraseLocal) erases habits too", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ habits: [habit("alice-habit")] });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@example.com", "pw");
    install.state.habits = [habit("bob-habit")];
    await b.mgr.deleteAccount(true);
    expect(install.state.habits).toEqual([]);
    expect(install.owner.value).toEqual({ tag: null, stash: {} });
  });

  it("a stash record written before habits synced (no habits key) still lists and restores", async () => {
    const api = new FakeBackend();
    const install = makeInstall();
    install.owner.value = {
      tag: "unknown-owner",
      stash: { "old-tag": { tasks: [task("legacy")], notesDoc: null, savedAt: 5 } },
    };
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("legacy@example.com", "pw");
    const old = b.mgr.snapshot().stashedOwners.find((s) => s.tag === "old-tag")!;
    expect(old).toMatchObject({ taskCount: 1, habitCount: 0 });

    install.state.habits = [habit("current")];
    b.mgr.notifyHabitsChanged();
    await b.mgr.restoreStash("old-tag");
    expect(install.state.tasks.map((t) => t.id)).toEqual(["legacy"]);
    expect(install.state.habits).toEqual([]);
    // the habit that was on screen is parked, not lost
    const parked = install.owner.value!.stash[install.owner.value!.tag!];
    expect((parked.habits ?? []).map((h) => h.id)).toEqual(["current"]);
  });
});

// ---------------------------------------------------------------------------
// Security and bug scan of 23 December 2026.
// ---------------------------------------------------------------------------

/** Hold back the next answer to `call`, and say when to let it go. */
function hold(api: FakeBackend, call: "getManifest" | "pushBlob" | "refresh" | "getAccount") {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const real = (api[call] as (...a: unknown[]) => Promise<unknown>).bind(api);
  let used = false;
  (api as unknown as Record<string, unknown>)[call] = async (...args: unknown[]) => {
    if (used) return real(...args);
    used = true;
    const answer = await real(...args); // carried out now, answered later
    await gate;
    return answer;
  };
  return release;
}

const notesOf = async (api: FakeBackend, email: string, pw = "pw") => {
  const d = makeDevice(api, "reader");
  await d.mgr.login(email, pw);
  const copies: unknown[] = [];
  for (const c of await d.mgr.listConflicts()) copies.push((await d.mgr.getConflict(c.key)).doc);
  return { note: d.local.notesDoc, tasks: d.local.tasks.filter((t) => !t.deleted).map((t) => t.id), copies };
};

describe("SyncManager: the sign-in renews itself (5)", () => {
  it("stores the new refresh token, so an app in use never runs out", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("renew@e.com", "pw");
    const first = a.persist.value!.refreshToken;
    api.failAuthOnce = true;
    await a.mgr.syncNow();
    const second = a.persist.value!.refreshToken;
    expect(second).not.toBe(first);
    // 30 days later the first one is over, and it doesn't matter any more
    api.expired.add(first);
    api.failAuthOnce = true;
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("idle");
    expect(a.mgr.snapshot().signInExpired).toBe(false);
  });

  it("keeps the token it has when the server sends none, or nonsense", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("renew2@e.com", "pw");
    const first = a.persist.value!.refreshToken;
    api.renewsRefresh = false; // the server as it is today
    api.failAuthOnce = true;
    await a.mgr.syncNow();
    expect(a.persist.value!.refreshToken).toBe(first);
    const real = api.refresh.bind(api);
    for (const junk of ["", null, 7]) {
      api.refresh = async (t) => ({ ...(await real(t)), refresh_token: junk as never });
      api.failAuthOnce = true;
      await a.mgr.syncNow();
      expect(a.persist.value!.refreshToken).toBe(first);
      expect(a.mgr.snapshot().status).toBe("idle");
    }
  });

  it("says so when it did run out, without blinking at every new try", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("out@e.com", "pw");
    api.failAuthOnce = true;
    api.breakRefresh = true;
    await a.mgr.syncNow();
    expect(a.mgr.snapshot()).toMatchObject({ status: "needs-relogin", signInExpired: true, lastError: null });

    const release = hold(api, "getManifest");
    api.failAuthOnce = true;
    const again = a.mgr.syncNow();
    await flush();
    expect(a.mgr.snapshot()).toMatchObject({ status: "needs-relogin", signInExpired: true });
    release();
    await again;

    // A wrong password keeps the notice up; the right one takes it away.
    await expect(a.mgr.login("out@e.com", "wrong")).rejects.toThrow();
    expect(a.mgr.snapshot().signInExpired).toBe(true);
    expect(a.mgr.snapshot().lastError).toMatch(/incorrect/i);
    api.breakRefresh = false;
    await a.mgr.login("out@e.com", "pw");
    expect(a.mgr.snapshot()).toMatchObject({ status: "idle", signInExpired: false });
  });

  it("logging in again does not put this device's old note over newer ones", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("january") });
    await a.mgr.signup("again@e.com", "pw");
    const b = makeDevice(api, "B");
    await b.mgr.login("again@e.com", "pw");
    api.failAuthOnce = true;
    api.breakRefresh = true;
    await b.mgr.syncNow(); // b's sign-in is over
    api.breakRefresh = false;
    a.local.notesDoc = doc("january", "written since");
    a.mgr.notifyNotesChanged(now());
    await a.mgr.syncNow();

    await b.mgr.login("again@e.com", "pw");
    expect(b.local.notesDoc).toEqual(doc("january", "written since"));
    await a.mgr.syncNow();
    expect(a.local.notesDoc).toEqual(doc("january", "written since"));
    expect(api.conflictKeys("again@e.com")).toHaveLength(0);
  });

  it("text typed on this device while it was signed out of sync still gets there", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("one") });
    await a.mgr.signup("offline@e.com", "pw");
    api.failAuthOnce = true;
    api.breakRefresh = true;
    await a.mgr.syncNow();
    a.local.notesDoc = doc("one", "two");
    a.mgr.notifyNotesChanged(now());
    api.breakRefresh = false;
    await a.mgr.login("offline@e.com", "pw");
    expect((await notesOf(api, "offline@e.com")).note).toEqual(doc("one", "two"));
  });
});

describe("SyncManager: several tabs of the web app (6a)", () => {
  function twoTabs(api: FakeBackend, install = makeInstall({ tasks: [task("t1")], notesDoc: doc("private") })) {
    const saved = { value: null as SyncPersist | null };
    // Each tab has its own memory of the app data; the owner record is shared storage.
    const tab = (name: string, state = install.state) =>
      makeDevice(api, name, undefined, undefined, { state: { ...state }, owner: install.owner }, saved);
    return { saved, tab, install };
  }

  it("logging out in one tab ends the other one, also when it slept through it", async () => {
    const api = new FakeBackend();
    const { saved, tab } = twoTabs(api);
    const one = tab("1");
    await one.mgr.signup("alice@e.com", "pw");
    const two = tab("2");
    await two.mgr.init();
    expect(two.mgr.snapshot().status).toBe("idle");

    await one.mgr.logout();
    expect(saved.value).toBeNull();
    await two.mgr.refreshAccount(); // what the window does when it gets the focus
    await two.mgr.syncNow();
    expect(saved.value).toBeNull(); // used to be back, with tokens and key
    expect(two.mgr.snapshot()).toMatchObject({ status: "signed-out", email: null });
    expect(two.ctl.restarts).toBe(1);
  });

  it("nor does a sync that was already running put the session back", async () => {
    const api = new FakeBackend();
    const { saved, tab } = twoTabs(api);
    const one = tab("1");
    await one.mgr.signup("alice@e.com", "pw");
    const two = tab("2");
    await two.mgr.init();
    const release = hold(api, "getManifest");
    const run = two.mgr.syncNow();
    await flush();
    await one.mgr.logout();
    release();
    await run;
    expect(saved.value).toBeNull();
    expect(two.mgr.snapshot().status).toBe("signed-out");
  });

  it("the browser's message about the change is enough", async () => {
    const api = new FakeBackend();
    const { saved, tab } = twoTabs(api);
    const one = tab("1");
    await one.mgr.signup("alice@e.com", "pw");
    const two = tab("2");
    await two.mgr.init();
    const mine = saved.value;
    await one.mgr.logout();
    saved.value = mine; // tab two was just saving when tab one logged out
    await two.mgr.savedSessionChanged(true);
    expect(saved.value).toBeNull();
    expect(two.mgr.snapshot().status).toBe("signed-out");
    expect(two.ctl.restarts).toBe(1);
  });

  it("someone else signing in ends the old tab and leaves their session alone", async () => {
    const api = new FakeBackend();
    const { saved, tab, install } = twoTabs(api);
    const one = tab("1");
    await one.mgr.signup("alice@e.com", "pw");
    const old = tab("old");
    await old.mgr.init();
    await one.mgr.logout();
    await one.mgr.signup("bob@e.com", "pw2");
    one.local.notesDoc = doc("bob's secret");
    one.mgr.notifyNotesChanged(now());
    await one.mgr.syncNow();
    const bobs = JSON.stringify(saved.value);

    await old.mgr.syncNow();
    expect(JSON.stringify(saved.value)).toBe(bobs);
    expect(old.mgr.snapshot().status).toBe("signed-out");
    expect(install.owner.value?.tag).toBeTypeOf("string");
    expect(JSON.stringify(await notesOf(api, "alice@e.com"))).not.toContain("bob");
  });

  it("a session an older version put back does not adopt the next person's data", async () => {
    // A tab with the old code can still do this until it is reloaded.
    const api = new FakeBackend();
    const { saved, tab, install } = twoTabs(api);
    const one = tab("1");
    await one.mgr.signup("alice@e.com", "pw");
    const alices = saved.value;
    await one.mgr.logout();
    await one.mgr.signup("bob@e.com", "pw2");
    saved.value = alices;

    const next = tab("next", { ...install.state, tasks: [task("bob-task")], notesDoc: doc("bob's secret") });
    await next.mgr.init();
    expect(next.local.notesDoc).toEqual(doc("private")); // alice's own, from what was set aside
    expect(next.mgr.snapshot().stashedOwners).toHaveLength(1); // bob's is kept for bob
    expect(JSON.stringify(await notesOf(api, "alice@e.com"))).not.toContain("bob");
  });

  it("stays signed in when the same account is used in both, and takes over renewed tokens", async () => {
    const api = new FakeBackend();
    const { saved, tab } = twoTabs(api);
    const one = tab("1");
    await one.mgr.signup("alice@e.com", "pw");
    const two = tab("2");
    await two.mgr.init();
    const old = two.persist.value!.refreshToken;
    api.failAuthOnce = true;
    await one.mgr.syncNow();
    expect(saved.value!.refreshToken).not.toBe(old);
    api.expired.add(old);
    await two.mgr.savedSessionChanged(false);
    api.failAuthOnce = true;
    await two.mgr.syncNow();
    expect(two.mgr.snapshot().status).toBe("idle");
    expect(two.ctl.restarts + one.ctl.restarts).toBe(0);
  });

  it("a signed-out tab starts again when another one signs in, but never while it signs in itself", async () => {
    const api = new FakeBackend();
    const { tab } = twoTabs(api);
    const one = tab("1");
    const two = tab("2");
    await two.mgr.init();
    await one.mgr.signup("alice@e.com", "pw");
    await two.mgr.savedSessionChanged(false);
    expect(two.ctl.restarts).toBe(1);

    const three = tab("3");
    const release = hold(api, "getAccount");
    const signingIn = three.mgr.login("alice@e.com", "pw");
    await flush();
    await three.mgr.savedSessionChanged(true);
    await three.mgr.savedSessionChanged(false);
    release();
    await signingIn;
    expect(three.ctl.restarts).toBe(0);
    expect(three.mgr.snapshot().status).toBe("idle");
  });

  it("a session that could not be saved yet is not mistaken for a sign-out", async () => {
    const api = new FakeBackend();
    const { saved, tab } = twoTabs(api);
    const one = tab("1");
    one.ctl.failSave = true;
    await one.mgr.signup("alice@e.com", "pw");
    expect(one.mgr.snapshot().email).toBe("alice@e.com");
    one.ctl.failSave = false;
    await one.mgr.syncNow();
    expect(one.mgr.snapshot().status).toBe("idle");
    expect(saved.value).not.toBeNull();
  });
});

describe("SyncManager: switching accounts, step by step on disk", () => {
  async function aliceLeft(api: FakeBackend) {
    const install = makeInstall({ tasks: [task("alice-task")], notesDoc: doc("alice private") });
    install.disk = JSON.parse(JSON.stringify(install.state)) as LocalSnapshot;
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@e.com", "pw");
    await a.mgr.logout();
    return install;
  }

  it("the previous person's data is off the disk before the next one's session is saved", async () => {
    // Saving the session makes every other tab reload, and they read the disk. This used to
    // leave half a second in which they found the old notes under the new name.
    const api = new FakeBackend();
    const install = await aliceLeft(api);
    const b = makeDevice(api, "B", undefined, undefined, install);
    let atSave = "";
    b.ctl.duringSave = () => (atSave = JSON.stringify(install.disk));
    await b.mgr.signup("bob@e.com", "pw");
    expect(atSave).not.toBe("");
    expect(atSave).not.toContain("alice");
  });

  it("closing the app at any step in between mixes nobody's data up", async () => {
    for (let step = 1; ; step++) {
      const api = new FakeBackend();
      const install = await aliceLeft(api);
      const bobsPhone = makeDevice(api, "phone", { notesDoc: doc("bob private") });
      await bobsPhone.mgr.signup("bob@e.com", "pw");
      // Bob was here before, and his own copy is set aside as well.
      const b0 = makeDevice(api, "B0", undefined, undefined, install);
      await b0.mgr.login("bob@e.com", "pw");
      await b0.mgr.logout();
      const a1 = makeDevice(api, "A1", undefined, undefined, install);
      await a1.mgr.login("alice@e.com", "pw");
      await a1.mgr.logout();

      // Now Bob signs in, and the app is closed right after the n-th write to the owner record.
      const b = makeDevice(api, "B", undefined, undefined, install);
      let n = 0;
      let left: { disk: LocalSnapshot; owner: OwnerRecord } | null = null;
      b.ctl.ownerSaved = (r) => {
        if (++n === step) left = JSON.parse(JSON.stringify({ disk: install.disk, owner: r }));
      };
      await b.mgr.login("bob@e.com", "pw");
      if (!left) {
        expect(step).toBeGreaterThan(2); // there is more than one step to be closed at
        return;
      }
      const { disk, owner } = left as { disk: LocalSnapshot; owner: OwnerRecord };
      for (const [who, other] of [["alice", "bob"], ["bob", "alice"]]) {
        const reopened: Install = {
          state: JSON.parse(JSON.stringify(disk)) as LocalSnapshot,
          owner: { value: JSON.parse(JSON.stringify(owner)) as OwnerRecord, failLoad: false },
        };
        const d = makeDevice(api, `${who} again`, undefined, undefined, reopened);
        await d.mgr.login(`${who}@e.com`, "pw");
        const label = `${who} after step ${step}`;
        expect(JSON.stringify(reopened.state), label).toContain(`${who} private`);
        expect(JSON.stringify(reopened.state), label).not.toContain(`${other} private`);
      }
    }
  });
});

describe("SyncManager: an account switch on a device that can't save (full disk)", () => {
  it.each([
    [false, false],
    [true, false],
    [false, true],
  ])("the first person's data never becomes the second one's (used here before: %s, saving works again: %s)", async (before, recovers) => {
    const api = new FakeBackend();
    const install = makeInstall();
    const session = { value: null as SyncPersist | null };
    const anna = makeDevice(api, "anna", undefined, undefined, install);
    const ben = makeDevice(api, "ben", undefined, undefined, install, session);
    await ben.mgr.signup("ben@e.com", "pw");
    if (!before) install.owner.value = null; // Ben's account is from another device
    await ben.mgr.logout();
    install.state.tasks = [];
    install.state.notesDoc = null;
    await anna.mgr.signup("anna@e.com", "pw");
    install.state.tasks = [task("anna's secret")];
    install.state.notesDoc = doc("anna's note");
    install.disk = JSON.parse(JSON.stringify(install.state)) as LocalSnapshot;
    await anna.mgr.logout();

    ben.ctl.failFlush = true;
    await ben.mgr.login("ben@e.com", "pw");
    if (recovers) {
      // There is room again before the app is closed.
      ben.ctl.failFlush = false;
      install.state.tasks = [task("ben's own")];
      ben.mgr.notifyTasksChanged();
      await ben.mgr.syncNow();
      expect(install.owner.value!.tag).not.toBe("unknown-owner");
      expect(Object.keys(install.owner.value!.stash)).toHaveLength(1); // Anna's, no empty one of Ben's
      const next = makeDevice(api, "ben", undefined, undefined, install, session);
      await next.mgr.init();
      expect(install.state.tasks.map((t) => t.id)).toEqual(["ben's own"]);
      return;
    }
    // Closed and opened again: the app starts from what was really stored, which is Anna's.
    Object.assign(install.state, JSON.parse(JSON.stringify(install.disk)));
    const later = makeDevice(api, "ben", undefined, undefined, install, session);
    await later.mgr.init();
    await later.mgr.syncNow();
    const phone = makeDevice(api, "phone");
    await phone.mgr.login("ben@e.com", "pw");
    expect(JSON.stringify([phone.local.tasks, phone.local.notesDoc])).not.toContain("anna");
    expect(JSON.stringify(install.owner.value!.stash)).toContain("anna's note"); // hers is set aside, not lost
  });
});

describe("SyncManager: an account switch cut short while an older session is still saved", () => {
  it("does not take the next person's data for the first one's", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ notesDoc: doc("alice private") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@e.com", "pw");
    const tag = install.owner.value!.tag!;
    // Her sign-in had run out, bob was signing in, and the app closed after his data was put in.
    install.owner.value = {
      tag: "unknown-owner",
      stash: { [tag]: { tasks: [], notesDoc: doc("alice private"), habits: [], savedAt: 5 } },
    };
    install.state.notesDoc = doc("bob private");
    const next = makeDevice(api, "A2", undefined, undefined, install);
    next.persist.value = a.persist.value;
    await next.mgr.init();
    expect(install.state.notesDoc).toEqual(doc("alice private"));
    expect(JSON.stringify(await notesOf(api, "alice@e.com"))).not.toContain("bob");
    expect(JSON.stringify(install.owner.value)).toContain("bob private"); // set aside, not lost
  });
});

describe("SyncManager: log out and erase (6b), delete and erase (39)", () => {
  it("removes this account's data and nobody else's", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@e.com", "pw");
    await a.mgr.logout();
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@e.com", "pw");
    install.state.notesDoc = doc("bob");
    b.mgr.notifyNotesChanged(now());

    expect(await b.mgr.logoutAndErase()).toBe(true);
    expect(install.state.notesDoc).toBeNull();
    expect(install.state.tasks).toEqual([]);
    expect(b.persist.value).toBeNull();
    expect(b.mgr.snapshot().status).toBe("signed-out");
    expect(b.ctl.erased).toEqual([{ includeKeys: false, allAccounts: false }]);
    expect(b.ctl.restarts).toBe(1);
    expect(JSON.stringify(install.owner.value)).not.toContain('"bob"');
    expect(b.mgr.snapshot().stashedOwners.map((s) => s.notePreview)).toEqual(["alice"]);
    // and it was uploaded first
    expect((await notesOf(api, "bob@e.com")).note).toEqual(doc("bob"));
  });

  it("restoring set-aside data after an erase keeps what was written since", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ notesDoc: doc("bob") });
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("bob@e.com", "pw");
    const others = (note: string, savedAt: number) => ({ tasks: [], notesDoc: doc(note), habits: [], savedAt });
    install.owner.value = { ...install.owner.value!, stash: { a: others("alice", 1), c: others("carol", 2) } };
    expect(await b.mgr.logoutAndErase(true)).toBe(true);

    // Nobody owns the data in the app now, so there is no account to set it aside for.
    install.state.notesDoc = doc("written without an account");
    await b.mgr.restoreStash("a");
    await b.mgr.restoreStash("c");
    expect(install.state.notesDoc).toEqual(doc("carol"));
    expect(b.mgr.snapshot().stashedOwners.map((s) => s.notePreview).sort()).toEqual([
      "alice",
      "written without an account",
    ]);
  });

  it("erases nothing while something is only here, until told to", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("one") });
    await a.mgr.signup("only@e.com", "pw");
    expect(a.mgr.snapshot().notUploaded).toBe(false);
    a.local.notesDoc = doc("one", "two");
    a.mgr.notifyNotesChanged(now());
    expect(a.mgr.snapshot().notUploaded).toBe(true);
    api.transientFail = 5;
    expect(await a.mgr.logoutAndErase()).toBe(false);
    expect(a.local.notesDoc).toEqual(doc("one", "two"));
    expect(a.mgr.snapshot().email).toBe("only@e.com");
    expect(a.ctl.erased).toEqual([]);
    expect(await a.mgr.logoutAndErase(true)).toBe(true);
    expect(a.local.notesDoc).toBeNull();
  });

  it("an account without a subscription has never uploaded anything", async () => {
    const api = new FakeBackend();
    api.billingEnabled = true;
    api.syncAllowed = false;
    const a = makeDevice(api, "A", { notesDoc: doc("only copy") });
    await a.mgr.signup("free@e.com", "pw");
    expect(a.mgr.snapshot()).toMatchObject({ status: "paused", notUploaded: true });
    expect(await a.mgr.logoutAndErase()).toBe(false);
    expect(a.local.notesDoc).toEqual(doc("only copy"));
  });

  it("a sync that is still running can't bring the data back", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("one") });
    await a.mgr.signup("late@e.com", "pw");
    const release = hold(api, "getManifest");
    const run = a.mgr.syncNow();
    await flush();
    const erased = a.mgr.logoutAndErase(true);
    release();
    await run;
    await erased;
    await a.mgr.syncNow();
    expect(a.local.notesDoc).toBeNull();
    expect(a.persist.value).toBeNull();
  });

  it("deleting the account with erase also clears the rest of the device, and the saved keys", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("one") });
    await a.mgr.signup("gone@e.com", "pw");
    await a.mgr.deleteAccount(true);
    expect(a.ctl.erased).toEqual([{ includeKeys: true, allAccounts: true }]);
    expect(a.ctl.restarts).toBe(1);

    const b = makeDevice(api, "B", { notesDoc: doc("one") });
    await b.mgr.signup("gone2@e.com", "pw");
    await b.mgr.deleteAccount(true, false);
    expect(b.ctl.erased).toEqual([{ includeKeys: false, allAccounts: true }]);

    const c = makeDevice(api, "C", { notesDoc: doc("one") });
    await c.mgr.signup("gone3@e.com", "pw");
    await c.mgr.deleteAccount();
    expect(c.ctl.erased).toEqual([]);
    expect(c.ctl.restarts).toBe(0);
  });

  it("says so when something couldn't be erased, and signs out all the same", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("one") });
    await a.mgr.signup("stuck@e.com", "pw");
    a.ctl.failErase = true;
    await expect(a.mgr.deleteAccount(true)).rejects.toMatchObject({ code: "erase_incomplete" });
    expect(api.users.has("stuck@e.com")).toBe(false);
    expect(a.mgr.snapshot().status).toBe("signed-out");
    expect(a.persist.value).toBeNull();
    expect(a.ctl.restarts).toBe(0); // the message has to stay on screen
  });

  it("what couldn't be erased still belongs to the account, not to the next person", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ notesDoc: doc("left behind") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("left@e.com", "pw");
    a.ctl.failErase = true;
    await expect(a.mgr.logoutAndErase(true)).rejects.toMatchObject({ code: "erase_incomplete" });
    install.state.notesDoc = doc("left behind"); // the disk still had it
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("next@e.com", "pw");
    expect(install.state.notesDoc).toBeNull();
    expect((await notesOf(api, "next@e.com")).note).toBeNull();
  });
});

describe("SyncManager: replacing the recovery key (13, 36)", () => {
  it("needs the current password, and changes nothing without it", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("key@e.com", "pw");
    const old = a.mgr.snapshot().recoveryKey!;
    a.mgr.prepareRecoveryKey();
    const next = a.mgr.snapshot().newRecoveryKey!;
    await expect(a.mgr.activateRecoveryKey("not it")).rejects.toMatchObject({ code: "wrong_password" });
    // Still signed in, the key stays on screen, and typing the right password uses that one.
    expect(a.mgr.snapshot()).toMatchObject({ status: "idle", newRecoveryKey: next, newRecoveryKeyUnsure: false });
    const b = makeDevice(api, "B");
    await b.mgr.recover("key@e.com", old, "pw"); // the old key still works
    const c = makeDevice(api, "C");
    await c.mgr.login("key@e.com", "pw");
    c.mgr.prepareRecoveryKey();
    const mine = c.mgr.snapshot().newRecoveryKey!;
    await c.mgr.activateRecoveryKey("pw");
    const d = makeDevice(api, "D");
    await d.mgr.recover("key@e.com", mine, "pw");
    expect(d.mgr.snapshot().status).toBe("idle");
  });

  it("shows the key first, so a lost answer can't lock anyone out", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("lost@e.com", "pw");
    a.mgr.prepareRecoveryKey();
    const next = a.mgr.snapshot().newRecoveryKey!;
    expect(next).toBeTypeOf("string"); // before anything was sent
    api.loseAnswer = "rotateRecovery";
    await expect(a.mgr.activateRecoveryKey("pw")).rejects.toMatchObject({ code: "no_answer" });
    expect(a.mgr.snapshot()).toMatchObject({ newRecoveryKey: next, newRecoveryKeyUnsure: true });
    // Neither closing nor starting over may take away what could be the only working key.
    a.mgr.cancelRecoveryKey();
    a.mgr.prepareRecoveryKey();
    expect(a.mgr.snapshot().newRecoveryKey).toBe(next);
    await a.mgr.activateRecoveryKey("pw");
    expect(a.mgr.snapshot()).toMatchObject({ newRecoveryKey: null, newRecoveryKeyUnsure: false });
    const b = makeDevice(api, "B");
    await b.mgr.recover("lost@e.com", next, "pw2");
    expect(b.mgr.snapshot().status).toBe("idle");
  });

  it("can be called off, and says when to wait", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("off@e.com", "pw");
    const old = a.mgr.snapshot().recoveryKey!;
    a.mgr.prepareRecoveryKey();
    api.rotateRecovery = async () => {
      throw new ApiError(429, "slow down");
    };
    await expect(a.mgr.activateRecoveryKey("pw")).rejects.toMatchObject({ code: "too_many_tries" });
    a.mgr.cancelRecoveryKey();
    expect(a.mgr.snapshot().newRecoveryKey).toBeNull();
    const b = makeDevice(api, "B");
    await b.mgr.recover("off@e.com", old, "pw2");
    expect(b.mgr.snapshot().status).toBe("idle");
  });
});

describe("SyncManager: a password reset whose answer gets lost (37)", () => {
  async function account(api: FakeBackend) {
    const a = makeDevice(api, "A", { notesDoc: doc("secret") });
    await a.mgr.signup("reset@e.com", "old");
    return a.mgr.snapshot().recoveryKey!;
  }

  it("finds out by itself that it worked, and shows the new recovery key", async () => {
    const api = new FakeBackend();
    const key = await account(api);
    const b = makeDevice(api, "B");
    api.loseAnswer = "recoverComplete";
    await b.mgr.recover("reset@e.com", key, "new");
    expect(b.mgr.snapshot().status).toBe("idle");
    expect(b.local.notesDoc).toEqual(doc("secret"));
    const next = b.mgr.snapshot().recoveryKey!;
    const c = makeDevice(api, "C");
    await c.mgr.recover("reset@e.com", next, "newer");
    expect(c.mgr.snapshot().status).toBe("idle");
  });

  it("without a connection it points to the new password, which then brings the new key", async () => {
    const api = new FakeBackend();
    const key = await account(api);
    const b = makeDevice(api, "B");
    api.loseAnswer = "recoverComplete";
    api.offline = true;
    await expect(b.mgr.recover("reset@e.com", key, "new")).rejects.toThrow();
    expect(b.mgr.snapshot().lastError).toMatch(/log in with your new password/i);
    expect(b.mgr.canAutoReload()).toBe(false); // the new key may only exist in this tab
    api.offline = false;
    // Trying the reset again fails, because it had worked. It must not blame the key.
    await expect(b.mgr.recover("reset@e.com", key, "new")).rejects.toThrow();
    expect(b.mgr.snapshot().lastError).toMatch(/already/i);
    await b.mgr.login("reset@e.com", "new");
    expect(b.mgr.snapshot()).toMatchObject({ status: "idle", recoveryKeyIsRotation: true });
    const c = makeDevice(api, "C");
    await c.mgr.recover("reset@e.com", b.mgr.snapshot().recoveryKey!, "newer");
    expect(c.mgr.snapshot().status).toBe("idle");
  });

  it("says so when the reset never reached the server, and the old key still works", async () => {
    const api = new FakeBackend();
    const key = await account(api);
    const b = makeDevice(api, "B");
    const real = api.recoverComplete.bind(api);
    api.recoverComplete = async () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(b.mgr.recover("reset@e.com", key, "new")).rejects.toMatchObject({ code: "not_done" });
    api.recoverComplete = real;
    await b.mgr.recover("reset@e.com", key, "new");
    expect(b.mgr.snapshot().status).toBe("idle");
  });
});

describe("SyncManager: changes made at an unlucky moment (18)", () => {
  it("while the sync state is being saved: tasks, habits, settings and notes all survive", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("first"), task("second")], notesDoc: doc("one") });
    await a.mgr.signup("save@e.com", "pw");
    const habit: Habit = { id: "h", name: "Walk", order: 0, created_at: now(), updated_at: now(), meta_at: now(), days: {} };
    a.ctl.duringSave = () => {
      a.local.tasks = [{ ...a.local.tasks[0], deleted: true, updated_at: now() }, a.local.tasks[1], task("third")];
      a.mgr.notifyTasksChanged();
      a.local.habits = [habit];
      a.mgr.notifyHabitsChanged();
      a.local.settings = { ...a.local.settings, theme: "dark" };
      a.mgr.notifySettingsChanged(now());
      a.local.notesDoc = doc("one", "two");
      a.mgr.notifyNotesChanged(now());
    };
    await a.mgr.syncNow();
    const live = () => a.local.tasks.filter((t) => !t.deleted).map((t) => t.id).sort();
    expect(live()).toEqual(["second", "third"]);
    expect(a.local.habits.map((h) => h.id)).toEqual(["h"]);
    expect(a.local.settings.theme).toBe("dark");
    expect(a.local.notesDoc).toEqual(doc("one", "two"));
    expect(a.mgr.snapshot().notUploaded).toBe(true);
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().notUploaded).toBe(false);
    const b = await notesOf(api, "save@e.com");
    expect(b.tasks.sort()).toEqual(["second", "third"]);
    expect(b.note).toEqual(doc("one", "two"));
  });

  it("typing on while another device's note comes in keeps a backup of that note", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("start") });
    await a.mgr.signup("type@e.com", "pw");
    const b = makeDevice(api, "B");
    await b.mgr.login("type@e.com", "pw");
    b.local.notesDoc = doc("start", "from b");
    b.mgr.notifyNotesChanged(now());
    await b.mgr.syncNow();

    const release = hold(api, "getManifest");
    const run = a.mgr.syncNow();
    await flush();
    a.local.notesDoc = doc("start", "typed on a");
    a.mgr.notifyNotesChanged(now());
    release();
    await run;
    await a.mgr.syncNow();
    const seen = await notesOf(api, "type@e.com");
    expect(seen.note).toEqual(doc("start", "typed on a"));
    expect(seen.copies).toEqual([doc("start", "from b")]); // was gone without a trace
  });

  it("typing on in our own note makes no backup of it", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("start") });
    await a.mgr.signup("own@e.com", "pw");
    for (let i = 0; i < 5; i++) {
      a.local.notesDoc = doc("start", `draft ${i}`);
      a.mgr.notifyNotesChanged(now());
      a.ctl.duringSave = () => {
        a.local.notesDoc = doc("start", `draft ${i} and more`);
        a.mgr.notifyNotesChanged(now());
      };
      await a.mgr.syncNow();
    }
    await a.mgr.syncNow();
    expect((await notesOf(api, "own@e.com")).note).toEqual(doc("start", "draft 4 and more"));
    expect(api.conflictKeys("own@e.com")).toHaveLength(0);
  });

  it("a change on a device whose clock runs behind counts as a change", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("one") });
    await a.mgr.signup("slow@e.com", "pw");
    a.local.notesDoc = doc("one", "two");
    a.mgr.notifyNotesChanged(1); // long before the time of the note it changes
    a.local.settings = { ...a.local.settings, theme: "dark" };
    a.mgr.notifySettingsChanged(1);
    await a.mgr.syncNow();
    const b = makeDevice(api, "B");
    await b.mgr.login("slow@e.com", "pw");
    expect(b.local.notesDoc).toEqual(doc("one", "two"));
    expect(b.local.settings.theme).toBe("dark");
  });

  it("restoring set-aside data while a sync is running is not undone by it", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("mine")], notesDoc: doc("mine") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("me@e.com", "pw");
    await a.mgr.deleteAccount();
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("me@e.com", "pw");
    const release = hold(api, "getManifest");
    const run = b.mgr.syncNow();
    await flush();
    await b.mgr.restoreStash(b.mgr.snapshot().stashedOwners[0].tag);
    release();
    await run;
    expect(install.state.notesDoc).toEqual(doc("mine"));
    expect(install.state.tasks.map((t) => t.id)).toEqual(["mine"]);
    await b.mgr.syncNow();
    expect((await notesOf(api, "me@e.com")).note).toEqual(doc("mine"));
  });
});

describe("SyncManager: closing the app before it could sync", () => {
  /** What comes back from the desktop app's file: every object with its fields sorted. */
  function fromFile<T>(v: T): T {
    const sort = (x: unknown): unknown =>
      Array.isArray(x)
        ? x.map(sort)
        : x !== null && typeof x === "object"
          ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, y]) => [k, sort(y)]))
          : x;
    return sort(JSON.parse(JSON.stringify(v))) as T;
  }

  /** The same app data and saved session, in a freshly started app. */
  function restart(api: FakeBackend, d: Device, install: Install, version?: "0.2.66") {
    install.state.notesDoc = fromFile(install.state.notesDoc);
    install.owner.value = fromFile(install.owner.value);
    const next = makeDevice(api, "restarted", undefined, undefined, install, undefined);
    next.persist.value = fromFile(d.persist.value);
    if (version) {
      // it saves no fingerprints
      const { versions, notesBaseUpdatedAt } = next.persist.value!.state;
      next.persist.value!.state = { versions, notesBaseUpdatedAt };
    }
    return next;
  }

  /** The app is killed: only what was really saved is there at the next start. */
  function kill(api: FakeBackend, d: Device, install: Install) {
    install.state.notesDoc = install.disk!.notesDoc;
    return restart(api, d, install);
  }

  it("a restart on its own uploads nothing and makes no backups", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "plain@e.com");
    let d = a;
    for (let i = 0; i < 4; i++) {
      const before = api.pushes;
      d = restart(api, d, install);
      await d.mgr.init();
      expect(api.pushes).toBe(before);
      // and the other device writing in between is an ordinary change
      b.local.notesDoc = doc("one", `from b ${i}`);
      b.mgr.notifyNotesChanged(now());
      await b.mgr.syncNow();
      d = restart(api, d, install);
      await d.mgr.init();
      expect(JSON.stringify(install.state.notesDoc)).toContain(`from b ${i}`);
    }
    expect(api.conflictKeys("plain@e.com")).toHaveLength(0);
  });

  async function twoDevices(api: FakeBackend, email: string) {
    const install = makeInstall({ notesDoc: doc("one") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup(email, "pw");
    const b = makeDevice(api, "B");
    await b.mgr.login(email, "pw");
    return { a, b, install };
  }

  async function phonePull(kind: "bullet" | "checkbox") {
    const api = new FakeBackend();
    const { scheduler } = makeFakeScheduler();
    const initial = kind === "bullet" ? appendNoteItem(null, "Sample") : {
      type: "doc", content: [{ type: "taskList", content: [
        { type: "taskItem", attrs: { checked: false }, content: doc("Sample").content },
      ] }],
    };
    const install = makeInstall({ notesDoc: initial });
    const session = { value: null as SyncPersist | null };
    const openPhone = () => makeDevice(api, "phone", undefined, scheduler, install, session);
    const phone = openPhone();
    const desktop = makeDevice(api, "desktop", undefined, scheduler);
    const email = "phone@example.com";
    await phone.mgr.signup(email, "pw");
    await desktop.mgr.login(email, "pw");
    const checked = setNoteItemDone(desktop.local.notesDoc, [0, 0], true);
    desktop.local.notesDoc = checked;
    desktop.mgr.notifyNotesChanged(now());
    await desktop.mgr.syncNow();
    await phone.mgr.syncNow();
    expect(phone.local.notesDoc).toEqual(checked);
    return { api, email, phone, desktop, initial, checked, openPhone, session };
  }

  it.each(["bullet", "checkbox"] as const)("a phone untick of a synced %s survives closing before upload", async (kind) => {
    const { api, email, phone, desktop, initial, openPhone } = await phonePull(kind);
    phone.local.notesDoc = setNoteItemDone(phone.local.notesDoc, [0, 0], false);
    phone.local.noteEdit = phone.mgr.notifyNotesChanged(now());
    expect(phone.local.notesDoc).toEqual(initial);
    // Page hide saves the local edit, but the upload timer never fires.
    await openPhone().mgr.init();
    await desktop.mgr.syncNow();
    expect(desktop.local.notesDoc).toEqual(initial);
    expect(api.conflictKeys(email)).toHaveLength(0);
  });

  it("keeps an untick when the preceding tick reached the server but its reply was lost", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const session = { value: null as SyncPersist | null };
    const initial = appendNoteItem(null, "Tripod");
    const install = makeInstall({ notesDoc: initial });
    const phone = makeDevice(api, "phone", undefined, fk.scheduler, install, session);
    const email = "late-reply@example.com";
    await phone.mgr.signup(email, "pw");
    const before = api.pushes;
    const release = hold(api, "pushBlob");
    phone.local.notesDoc = setNoteItemDone(initial, [0, 0], true);
    phone.local.noteEdit = phone.mgr.notifyNotesChanged(now(), true);
    const sending = phone.mgr.flushPending();
    await flush();
    expect(api.pushes).toBe(before + 1);
    phone.local.notesDoc = setNoteItemDone(phone.local.notesDoc, [0, 0], false);
    phone.local.noteEdit = phone.mgr.notifyNotesChanged(now(), true);
    expect(phone.local.notesDoc).toEqual(initial);
    // Only the saved state survives closing, including the old sync metadata.
    const reopened = makeDevice(api, "phone", undefined, fk.scheduler,
      makeInstall(JSON.parse(JSON.stringify(phone.local))), { value: JSON.parse(JSON.stringify(session.value)) });
    await reopened.mgr.init();
    release();
    await sending;
    expect(reopened.local.notesDoc).toEqual(initial);
    expect((await notesOf(api, email)).note).toEqual(initial);
  });

  it("keeps an unseen remote note when saving a background pull fails and the user edits", async () => {
    const api = new FakeBackend();
    const email = "full-device@example.com";
    const { a, b } = await twoDevices(api, email);
    b.local.notesDoc = doc("from phone");
    b.mgr.notifyNotesChanged(now());
    await b.mgr.syncNow();
    a.ctl.failSave = true;
    await a.mgr.checkForUpdates();
    expect(a.mgr.snapshot().status).toBe("error");
    expect(a.local.notesDoc).toEqual(doc("one"));
    a.ctl.failSave = false;
    a.local.notesDoc = doc("on desk");
    a.mgr.notifyNotesChanged(now());
    await a.mgr.syncNow();
    const result = await notesOf(api, email);
    expect(result.note).toEqual(doc("on desk"));
    expect(result.copies).toContainEqual(doc("from phone"));
  });

  it("never marks an edit as based on a note that is still arriving", async () => {
    const { phone, desktop } = await phonePull("checkbox");
    desktop.local.notesDoc = doc("another line");
    desktop.mgr.notifyNotesChanged(now());
    await desktop.mgr.syncNow();
    let during: LocalSnapshot["noteEdit"];
    phone.ctl.duringSave = () => {
      phone.local.notesDoc = doc("typed while saving");
      during = phone.mgr.notifyNotesChanged(now());
    };
    await phone.mgr.syncNow();
    expect(during).toBeTruthy();
    expect(during?.base).toBe(phone.mgr.notifyNotesChanged(now())?.base);
  });

  it.each(["missing", "older version", "other session", "other account"] as const)(
    "an interrupted incoming save keeps the desktop tick with %s edit evidence", async (reason) => {
      const start = clock;
      const { phone, desktop, initial, checked, openPhone, session } = await phonePull("checkbox");
      // The app closed before the pulled note reached disk. A stale edit record must not
      // promote the previous note, even when its words exactly match a deliberate untick.
      phone.local.notesDoc = initial;
      if (reason !== "missing") {
        phone.local.noteEdit = phone.mgr.notifyNotesChanged(now());
        expect(phone.local.noteEdit).toBeTruthy();
        if (reason === "older version") session.value!.state.versions.notes--;
        if (reason === "other session") session.value!.deviceId = "different-session";
        if (reason === "other account") {
          // Another account with matching timestamps, device ID and note contents.
          clock = start;
          const other = await phonePull("checkbox");
          expect(other.session.value!.state).toEqual(session.value!.state);
          phone.local.noteEdit = other.phone.mgr.notifyNotesChanged(now());
        }
      }
      await openPhone().mgr.init();
      await desktop.mgr.syncNow();
      expect(phone.local.notesDoc).toEqual(checked);
      expect(desktop.local.notesDoc).toEqual(checked);
    },
  );

  it("text typed just before is still there, and is uploaded", async () => {
    const api = new FakeBackend();
    const { a, install } = await twoDevices(api, "quit@e.com");
    install.state.notesDoc = doc("one", "last words");
    a.mgr.notifyNotesChanged(now()); // saved on disk, never synced
    const a2 = restart(api, a, install);
    await a2.mgr.init();
    expect(install.state.notesDoc).toEqual(doc("one", "last words"));
    const seen = await notesOf(api, "quit@e.com");
    expect(seen.note).toEqual(doc("one", "last words"));
    expect(seen.copies).toEqual([]);
  });

  it("and is kept as a backup when another device wrote something newer", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "quit2@e.com");
    install.state.notesDoc = doc("one", "last words");
    a.mgr.notifyNotesChanged(now());
    b.local.notesDoc = doc("one", "newer");
    b.mgr.notifyNotesChanged(now());
    await b.mgr.syncNow();
    const a2 = restart(api, a, install);
    await a2.mgr.init();
    const seen = await notesOf(api, "quit2@e.com");
    expect([seen.note, ...seen.copies]).toEqual(expect.arrayContaining([doc("one", "last words"), doc("one", "newer")]));
  });

  it("also with what 0.2.66 left behind, which has no fingerprint", async () => {
    const api = new FakeBackend();
    const { a, install } = await twoDevices(api, "quit3@e.com");
    install.state.notesDoc = doc("one", "typed before the update");
    const a2 = restart(api, a, install, "0.2.66");
    await a2.mgr.init();
    expect(install.state.notesDoc).toEqual(doc("one", "typed before the update"));
    expect((await notesOf(api, "quit3@e.com")).note).toEqual(doc("one", "typed before the update"));
  });

  it("an older note left by 0.2.66 never replaces the synced one without a backup", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "stale@e.com");
    b.local.notesDoc = doc("one", "from b");
    b.mgr.notifyNotesChanged(now());
    await b.mgr.syncNow();
    await a.mgr.syncNow();
    install.state.notesDoc = doc("one"); // 0.2.66 was closed before it saved the note it took
    const a2 = restart(api, a, install, "0.2.66");
    await a2.mgr.init();
    await b.mgr.syncNow();
    const seen = await notesOf(api, "stale@e.com");
    expect([seen.note, ...seen.copies]).toContainEqual(doc("one", "from b"));
  });

  it("the update itself, with nothing typed, makes no backup and settles at once", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "calm@e.com");
    await a.mgr.syncNow();
    const a2 = restart(api, a, install, "0.2.66");
    await a2.mgr.init();
    await b.mgr.syncNow();
    const before = api.pushes;
    await a2.mgr.syncNow();
    await b.mgr.syncNow();
    expect(api.pushes).toBe(before);
    expect(api.conflictKeys("calm@e.com")).toHaveLength(0);
  });

  it("a cursor in an untouched old note doesn't make it the newest", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "cursor@e.com");
    b.local.notesDoc = doc("one", "written later on b");
    b.mgr.notifyNotesChanged(now());
    await b.mgr.syncNow();
    const a2 = restart(api, a, install, "0.2.66");
    install.state.editingNotes = true;
    await a2.mgr.init();
    expect(install.state.notesDoc).toEqual(doc("one", "written later on b"));
    expect((await notesOf(api, "cursor@e.com")).note).toEqual(doc("one", "written later on b"));
  });

  it("the note is saved before the sync state that goes with it", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "kill@e.com");
    install.state.notesDoc = doc("one", "synced from a");
    a.mgr.notifyNotesChanged(now());
    await a.mgr.syncNow();
    const a2 = kill(api, a, install);
    await a2.mgr.init();
    await b.mgr.syncNow();
    const seen = await notesOf(api, "kill@e.com");
    expect(seen.note).toEqual(doc("one", "synced from a"));
    expect(seen.copies).toEqual([]);
  });

  it("a note that syncs but can't be saved here is not replaced by the old one at the next start", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "full@e.com");
    await a.mgr.syncNow();
    a.ctl.failFlush = true;
    for (const line of ["monday", "tuesday"]) {
      install.state.notesDoc = doc("one", line);
      a.mgr.notifyNotesChanged(now());
      await a.mgr.syncNow();
    }
    expect(a.mgr.snapshot().status).toBe("idle"); // sync is what keeps this text safe
    const a2 = kill(api, a, install);
    await a2.mgr.init();
    await b.mgr.syncNow();
    expect(install.state.notesDoc).toEqual(doc("one", "tuesday"));
    expect((await notesOf(api, "full@e.com")).note).toEqual(doc("one", "tuesday"));
  });

  it("a note that came in but was not saved yet is not replaced by the old one", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "quit4@e.com");
    b.local.notesDoc = doc("one", "from b");
    b.mgr.notifyNotesChanged(now());
    await b.mgr.syncNow();
    await a.mgr.syncNow();
    install.state.notesDoc = doc("one"); // the file still holds what it held before
    const a2 = restart(api, a, install);
    await a2.mgr.init();
    expect(install.state.notesDoc).toEqual(doc("one", "from b"));
    expect((await notesOf(api, "quit4@e.com")).note).toEqual(doc("one", "from b"));
  });

  it("closing after typing over a note that was just coming in loses neither", async () => {
    const api = new FakeBackend();
    const { a, b, install } = await twoDevices(api, "quit5@e.com");
    b.local.notesDoc = doc("one", "from b");
    b.mgr.notifyNotesChanged(now());
    await b.mgr.syncNow();
    for (const when of ["network", "save"]) {
      const type = () => {
        install.state.notesDoc = doc("one", `typed during ${when}`);
        a.mgr.notifyNotesChanged(now());
      };
      if (when === "save") a.ctl.duringSave = type;
      const release = hold(api, "getManifest");
      const run = a.mgr.syncNow();
      await flush();
      if (when === "network") type();
      release();
      await run;
      const a2 = restart(api, a, install);
      await a2.mgr.init();
      const seen = await notesOf(api, "quit5@e.com");
      expect([seen.note, ...seen.copies], when).toEqual(
        expect.arrayContaining([doc("one", "from b"), doc("one", `typed during ${when}`)]),
      );
    }
  });
});

describe("SyncManager: a full list of notes backups (19) and keepNotesCopy", () => {
  /** b edits the note without having seen a's longer text. */
  async function conflict(api: FakeBackend, email: string, install = makeInstall()) {
    const a = makeDevice(api, "A", { notesDoc: doc("start") });
    await a.mgr.signup(email, "pw");
    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login(email, "pw");
    a.local.notesDoc = doc("start", "a long paragraph");
    a.mgr.notifyNotesChanged(now());
    await a.mgr.syncNow();
    b.local.notesDoc = doc("start", "short");
    b.mgr.notifyNotesChanged(now());
    return { a, b, install };
  }

  it("the losing text stays on this device, is shown with the others and can be restored", async () => {
    const api = new FakeBackend();
    const { b, install } = await conflict(api, "full@e.com");
    api.copyLimit = 0;
    await b.mgr.syncNow();
    expect(b.mgr.snapshot()).toMatchObject({ status: "idle", keptNotes: 1, hadNotesConflict: true, notUploaded: true });
    const [copy] = await b.mgr.listConflicts();
    expect(copy.onThisDevice).toBe(true);
    expect((await b.mgr.getConflict(copy.key)).doc).toEqual(doc("start", "a long paragraph"));

    // It survives a restart and a sign-out, and stays with its account.
    await b.mgr.logout();
    expect(b.mgr.snapshot().keptNotes).toBe(0);
    const other = makeDevice(api, "other", undefined, undefined, install);
    await other.mgr.signup("someone@e.com", "pw");
    expect(other.mgr.snapshot().keptNotes).toBe(0);
    await other.mgr.logout();
    const again = makeDevice(api, "B2", undefined, undefined, install);
    await again.mgr.login("full@e.com", "pw");
    expect(again.mgr.snapshot().keptNotes).toBeGreaterThanOrEqual(1);
    const mine = (await again.mgr.listConflicts()).find((c) => c.onThisDevice)!;
    await again.mgr.restoreConflict(mine.key);
    expect(install.state.notesDoc).toEqual(doc("start", "a long paragraph"));
    expect((await notesOf(api, "full@e.com")).note).toEqual(doc("start", "a long paragraph"));
  });

  it("goes to the server as soon as there is room", async () => {
    const api = new FakeBackend();
    const { b } = await conflict(api, "room@e.com");
    const old = await b.mgr.seedConflictForTest({ doc: doc("old backup"), updated_at: 5 });
    api.copyLimit = 1;
    await b.mgr.syncNow();
    expect(b.mgr.snapshot().keptNotes).toBe(1);
    await b.mgr.discardConflict(old);
    expect(b.mgr.snapshot()).toMatchObject({ keptNotes: 0, notUploaded: false });
    expect((await notesOf(api, "room@e.com")).copies).toEqual([doc("start", "a long paragraph")]);
  });

  it("doesn't send a refused backup again with every sync", async () => {
    const api = new FakeBackend();
    const { b } = await conflict(api, "quiet@e.com");
    api.copyLimit = 0;
    await b.mgr.syncNow();
    const before = api.pushes;
    for (let i = 0; i < 5; i++) await b.mgr.syncNow();
    expect(api.pushes).toBe(before);
    expect(b.mgr.snapshot().keptNotes).toBe(1);
  });

  it("can be thrown away without a connection", async () => {
    const api = new FakeBackend();
    const { b } = await conflict(api, "toss@e.com");
    api.copyLimit = 0;
    await b.mgr.syncNow();
    api.transientFail = 9;
    const [copy] = await b.mgr.listConflicts();
    await b.mgr.discardConflict(copy.key);
    expect(b.mgr.snapshot().keptNotes).toBe(0);
  });

  it("keepNotesCopy uploads a note as a backup", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("mine") });
    await a.mgr.signup("copy@e.com", "pw");
    await a.mgr.keepNotesCopy(doc("came in while typing"), 42);
    const [c] = await a.mgr.listConflicts();
    expect(await a.mgr.getConflict(c.key)).toMatchObject({ doc: doc("came in while typing"), updatedAt: 42 });
    expect(a.mgr.snapshot()).toMatchObject({ keptNotes: 0, hadNotesConflict: true });
  });

  it("keepNotesCopy keeps it here when there is no connection, once, and uploads it later", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("mine") });
    await a.mgr.signup("copy2@e.com", "pw");
    const push = api.pushBlob.bind(api);
    api.pushBlob = async () => {
      throw new TypeError("Failed to fetch");
    };
    await a.mgr.keepNotesCopy(doc("incoming"), 42);
    await a.mgr.keepNotesCopy(doc("incoming"), 42);
    expect(a.mgr.snapshot().keptNotes).toBe(1);
    api.pushBlob = push;
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().keptNotes).toBe(0);
    expect((await notesOf(api, "copy2@e.com")).copies).toEqual([doc("incoming")]);
  });

  it("a note another tab typed and could not upload is kept, one it did upload is not", async () => {
    const api = new FakeBackend();
    const session = { value: null as SyncPersist | null };
    const a = makeDevice(api, "A", { notesDoc: doc("start") }, undefined, undefined, session);
    await a.mgr.signup("tabs2@e.com", "pw");
    await a.mgr.keepOverwrittenNote(doc("start"));
    expect(a.mgr.snapshot().keptNotes).toBe(0);
    expect(api.conflictKeys("tabs2@e.com")).toHaveLength(0);
    await a.mgr.keepOverwrittenNote(doc("typed in the other tab"));
    expect((await notesOf(api, "tabs2@e.com")).copies).toEqual([doc("typed in the other tab")]);
  });

  it("a note another tab typed AND uploaded is kept too when this tab never saw it, once", async () => {
    // The saved sync state is the other tab's then. After closing both, the note saved over it
    // looked like an edit of it, and the other tab's line was gone everywhere.
    const api = new FakeBackend();
    const session = { value: null as SyncPersist | null };
    const one = makeDevice(api, "one", { notesDoc: doc("start") }, undefined, undefined, session);
    await one.mgr.signup("tabs4@e.com", "pw");
    const two = makeDevice(api, "two", { notesDoc: doc("start") }, undefined, undefined, session);
    await two.mgr.init();
    two.local.notesDoc = doc("start", "from tab two");
    two.mgr.notifyNotesChanged(now());
    await two.mgr.syncNow();
    await one.mgr.keepOverwrittenNote(doc("start", "from tab two"));
    expect((await notesOf(api, "tabs4@e.com")).copies).toEqual([doc("start", "from tab two")]);
    one.local.notesDoc = doc("start", "from tab one");
    one.mgr.notifyNotesChanged(now());
    await one.mgr.syncNow();
    expect((await notesOf(api, "tabs4@e.com")).copies).toEqual([doc("start", "from tab two")]);
  });

  it("typing while another device's note is being stored: the sync state is saved before the typed text", async () => {
    // Closed in between, the typed text next to a state "based on the other note" would replace
    // that note everywhere without a copy.
    const api = new FakeBackend();
    const install = makeInstall({ notesDoc: doc("start") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("order@e.com", "pw");
    const phone = makeDevice(api, "phone");
    await phone.mgr.login("order@e.com", "pw");
    phone.local.notesDoc = doc("start", "from the phone");
    phone.mgr.notifyNotesChanged(now());
    await phone.mgr.syncNow();
    let onDisk = "";
    a.ctl.duringSave = () => {
      a.local.notesDoc = doc("start", "typed");
      a.mgr.notifyNotesChanged(now());
      a.ctl.duringSave = () => void (onDisk = JSON.stringify(install.disk));
    };
    await a.mgr.syncNow();
    expect(onDisk).toContain("start");
    expect(onDisk).not.toContain("typed");
  });

  it("a tab knows whether the stored data still is its own account's", async () => {
    const api = new FakeBackend();
    const session = { value: null as SyncPersist | null };
    const install = makeInstall({ notesDoc: doc("start") });
    const a = makeDevice(api, "A", undefined, undefined, install, session);
    expect(await a.mgr.ownsStoredData()).toBe(false); // nobody signed in
    await a.mgr.signup("mine@e.com", "pw");
    expect(await a.mgr.ownsStoredData()).toBe(true);
    const tag = install.owner.value!.tag;
    install.owner.value = { ...install.owner.value!, tag: "someone-else" }; // their sign-in has begun
    expect(await a.mgr.ownsStoredData()).toBe(false);
    install.owner.value = { ...install.owner.value!, tag };
    session.value = null; // logged out in another tab
    expect(await a.mgr.ownsStoredData()).toBe(false);
  });

  it("a tab left over from the previous account keeps nothing of the next one's", async () => {
    const api = new FakeBackend();
    const session = { value: null as SyncPersist | null };
    const old = makeDevice(api, "old", { notesDoc: doc("start") }, undefined, undefined, session);
    await old.mgr.signup("first@e.com", "pw");
    session.value = null; // logged out in another tab, where the next person signs in
    const next = makeDevice(api, "next", { notesDoc: doc("start") }, undefined, undefined, session);
    await next.mgr.signup("second@e.com", "pw");
    await old.mgr.keepOverwrittenNote(doc("private to the second"));
    await old.mgr.tookOtherTabsNote(doc("private to the second"));
    expect(api.conflictKeys("first@e.com")).toHaveLength(0);
    expect(old.mgr.snapshot()).toMatchObject({ status: "signed-out", keptNotes: 0 });
  });

  it("a note taken over from another tab counts as typed here, unless that tab uploaded it", async () => {
    const api = new FakeBackend();
    const session = { value: null as SyncPersist | null };
    const a = makeDevice(api, "A", { notesDoc: doc("start") }, undefined, undefined, session);
    await a.mgr.signup("tabs3@e.com", "pw");
    const tab2 = makeDevice(api, "tab2", { notesDoc: doc("start") }, undefined, undefined, session);
    await tab2.mgr.init();
    const phone = makeDevice(api, "phone");
    // A uploads; the phone goes on from there; then tab 2 hears what A saved.
    a.local.notesDoc = doc("start", "from a");
    a.mgr.notifyNotesChanged(now());
    await a.mgr.syncNow();
    await phone.mgr.login("tabs3@e.com", "pw");
    phone.local.notesDoc = doc("start", "from a", "from the phone");
    phone.mgr.notifyNotesChanged(now());
    await phone.mgr.syncNow();
    tab2.local.notesDoc = doc("start", "from a");
    await tab2.mgr.tookOtherTabsNote(doc("start", "from a"));
    await tab2.mgr.syncNow();
    expect(tab2.local.notesDoc).toEqual(doc("start", "from a", "from the phone"));
    // A types something it never gets to upload.
    tab2.local.notesDoc = doc("start", "never uploaded by a");
    await tab2.mgr.tookOtherTabsNote(doc("start", "never uploaded by a"));
    await tab2.mgr.syncNow();
    const seen = await notesOf(api, "tabs3@e.com");
    expect(seen.note).toEqual(doc("start", "never uploaded by a"));
    expect(seen.copies).toEqual([]);
  });

  it("keepNotesCopy does nothing when signed out or without a note", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ notesDoc: doc("mine") });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.init();
    await a.mgr.keepNotesCopy(doc("x"), 1);
    expect(JSON.stringify(install.owner.value)).not.toContain('"x"');
    await a.mgr.signup("copy3@e.com", "pw");
    await a.mgr.keepNotesCopy(null, 1);
    expect(api.conflictKeys("copy3@e.com")).toHaveLength(0);
  });

  it("a restore whose upload fails stays in the app and is uploaded later", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { notesDoc: doc("current") });
    await a.mgr.signup("late@e.com", "pw");
    const key = await a.mgr.seedConflictForTest({ doc: doc("older"), updated_at: 5 });
    const push = api.pushBlob.bind(api);
    api.pushBlob = async (t, body) => {
      if (body.key === "notes") throw new TypeError("Failed to fetch");
      return push(t, body);
    };
    await a.mgr.restoreConflict(key);
    expect(a.local.notesDoc).toEqual(doc("older")); // its backup is already gone from the server
    expect(a.mgr.snapshot().notUploaded).toBe(true);
    api.pushBlob = push;
    await a.mgr.syncNow();
    const seen = await notesOf(api, "late@e.com");
    expect(seen.note).toEqual(doc("older"));
    expect(seen.copies).toEqual([doc("current")]);
  });
});

describe("SyncManager: answers that arrive too late (29)", () => {
  it("one person's sync that ends after the next one signed in changes nothing of theirs", async () => {
    const api = new FakeBackend();
    const bobsPhone = makeDevice(api, "phone", { tasks: [task("bob-1")], notesDoc: doc("bob's note") });
    await bobsPhone.mgr.signup("bob@e.com", "pw");
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: doc("alice's note") });
    const pc = makeDevice(api, "pc", undefined, undefined, install);
    await pc.mgr.signup("alice@e.com", "pw");

    const release = hold(api, "getManifest");
    const late = pc.mgr.syncNow();
    await flush();
    await pc.mgr.logout();
    await pc.mgr.login("bob@e.com", "pw");
    release();
    await late;
    expect(install.state.notesDoc).toEqual(doc("bob's note"));
    expect(pc.persist.value!.email).toBe("bob@e.com");
    await pc.mgr.syncNow();
    expect(pc.mgr.snapshot().status).toBe("idle");
    const bob = await notesOf(api, "bob@e.com");
    expect(bob).toEqual({ note: doc("bob's note"), tasks: ["bob-1"], copies: [] });
  });

  it("nor does a token renewed for the one who left", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ notesDoc: doc("alice's note") });
    const pc = makeDevice(api, "pc", undefined, undefined, install);
    await pc.mgr.signup("alice@e.com", "pw");
    const release = hold(api, "refresh");
    api.failAuthOnce = true;
    const late = pc.mgr.syncNow();
    await flush();
    await pc.mgr.logout();
    await pc.mgr.signup("bob@e.com", "pw");
    release();
    await late;
    expect(pc.persist.value!.accessToken).toContain("bob@e.com");
    expect(pc.persist.value!.refreshToken).toContain("bob@e.com");
    install.state.notesDoc = doc("bob's note");
    pc.mgr.notifyNotesChanged(now());
    await pc.mgr.syncNow();
    expect((await notesOf(api, "alice@e.com")).note).toEqual(doc("alice's note"));
    expect((await notesOf(api, "bob@e.com")).note).toEqual(doc("bob's note"));
  });

  it("the late one doesn't let two syncs of the next person run at once", async () => {
    const api = new FakeBackend();
    const pc = makeDevice(api, "pc", { notesDoc: doc("x") });
    await pc.mgr.signup("alice@e.com", "pw");
    const releaseA = hold(api, "getManifest");
    const late = pc.mgr.syncNow();
    await flush();
    await pc.mgr.logout();
    await pc.mgr.signup("bob@e.com", "pw");
    const releaseB = hold(api, "getManifest");
    const running = pc.mgr.syncNow();
    await flush();
    releaseA();
    await late;
    expect(pc.mgr.snapshot().status).toBe("syncing"); // bob's is still going
    expect(pc.mgr.syncNow()).toBe(running); // joins it instead of starting a second one
    releaseB();
    await running;
    expect(pc.mgr.snapshot().status).toBe("idle");
  });
});

describe("SyncManager: honest about failures (31, 32)", () => {
  it("retries when another device was faster every time, and doesn't claim to be synced", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, fk.scheduler);
    await a.mgr.signup("busy@e.com", "pw");
    const last = a.mgr.snapshot().lastSyncedAt;
    const push = api.pushBlob.bind(api);
    api.pushBlob = async (_t, body) => {
      throw new ConflictError(body.base_version ?? 0);
    };
    a.local.tasks = [...a.local.tasks, task("t2")];
    a.mgr.notifyTasksChanged();
    await a.mgr.syncNow();
    expect(a.mgr.snapshot()).toMatchObject({ status: "error", lastSyncedAt: last, notUploaded: true });
    expect(a.mgr.snapshot().lastError).not.toMatch(/email/i);
    api.pushBlob = push;
    await fk.runNext();
    await flush();
    expect(a.mgr.snapshot()).toMatchObject({ status: "idle", notUploaded: false });
  });

  it("retries after too many requests at once", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "A", undefined, fk.scheduler);
    await a.mgr.signup("many@e.com", "pw");
    const real = api.getManifest.bind(api);
    api.getManifest = async () => {
      throw new ApiError(429, "slow down");
    };
    await a.mgr.syncNow();
    expect(fk.pending()).toBe(1);
    api.getManifest = real;
    await fk.runNext();
    expect(a.mgr.snapshot().status).toBe("idle");
  });

  it("only a sign-up can say that the address is taken", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("taken@e.com", "pw");
    api.getManifest = async () => {
      throw new ApiError(409, "odd");
    };
    await a.mgr.syncNow();
    expect(a.mgr.snapshot().status).toBe("error");
    expect(a.mgr.snapshot().lastError).not.toMatch(/exists/i);
  });
});

describe("SyncManager: billing (40, 42, 43)", () => {
  it("hands out only Stripe's own address for each button", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("pay@e.com", "pw");
    expect(await a.mgr.startCheckout("annual")).toBe("https://checkout.stripe.com/c/annual");
    for (const url of ["https://buy.stripe.com/x", "https://billing.stripe.com/x", "https://checkout.stripe.com.example/x"]) {
      api.createCheckout = async () => ({ url });
      await expect(a.mgr.startCheckout("annual"), url).rejects.toMatchObject({ code: "bad_address" });
    }
    api.createPortal = async () => ({ url: "https://checkout.stripe.com/x" });
    await expect(a.mgr.openPortal()).rejects.toMatchObject({ code: "bad_address" });
  });

  it("an existing subscription is said in words, and the account is read again", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("double@e.com", "pw");
    api.checkoutError = new ApiError(409, "refused", "already_subscribed");
    api.subscriptionStatus = "active";
    await expect(a.mgr.startCheckout("monthly")).rejects.toMatchObject({
      code: "already_subscribed",
      message: "You already have a subscription.",
    });
    expect(a.mgr.snapshot().subscriptionStatus).toBe("active");
  });

  it("offers the trial unless the server says it is used up", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("trial@e.com", "pw");
    expect(a.mgr.snapshot().trialAvailable).toBe(true); // today's server doesn't say
    api.account = { trial_available: false };
    await a.mgr.refreshAccount();
    expect(a.mgr.snapshot().trialAvailable).toBe(false);
    api.account = { trial_available: true };
    await a.mgr.refreshAccount();
    expect(a.mgr.snapshot().trialAvailable).toBe(true);
  });
});

describe("SyncManager: damaged notes set aside earlier (24)", () => {
  it("are never put on screen, and never thrown away either", async () => {
    const api = new FakeBackend();
    const install = makeInstall();
    const bad = { type: "doc", content: [null] };
    install.owner.value = { tag: null, stash: { old: { tasks: [task("ok")], notesDoc: bad, habits: [], savedAt: 5 } } };
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("bad@e.com", "pw");
    await a.mgr.restoreStash("old");
    expect(install.state.tasks.map((t) => t.id)).toEqual(["ok"]);
    expect(install.state.notesDoc).toBeNull();
    expect(install.owner.value.stash.old.notesDoc).toEqual(bad);
  });
});

describe("SyncManager: updates while both screens stay open", () => {
  it("downloads just the edited list and any other list that changed remotely", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "phone", { notesDoc: doc("one") }, fk.scheduler);
    await a.mgr.signup("fast@example.com", "pw");
    const b = makeDevice(api, "desk", undefined, fk.scheduler);
    await b.mgr.login("fast@example.com", "pw");
    const read = api.getBlob.bind(api);
    const reads: string[] = [];
    api.getBlob = (t, key) => { reads.push(key); return read(t, key); };

    a.local.notesDoc = doc("two");
    a.mgr.notifyNotesChanged(now(), true);
    await a.mgr.flushPending();
    expect(reads).toEqual(["notes"]);
    b.local.tasks = [task("from desk")];
    b.mgr.notifyTasksChanged();
    await b.mgr.flushPending();
    reads.length = 0;
    a.local.habits = [{ id: "1", name: "Read", order: 0, created_at: 1, updated_at: 1, meta_at: 1, days: {} }];
    a.mgr.notifyHabitsChanged();
    await a.mgr.flushPending();
    expect(reads.sort()).toEqual(["habits", "tasks"]);
    expect(a.local.tasks[0].text).toBe("from desk");

    reads.length = 0;
    a.mgr.notifyNotesChanged(now(), true);
    a.mgr.notifyHabitsChanged();
    await a.mgr.flushPending();
    expect(reads).toHaveLength(4); // multiple local changes need a full pass
    reads.length = 0;
    a.mgr.notifyNotesChanged(now(), true);
    await a.mgr.syncNow();
    expect(reads).toHaveLength(4); // explicit sync always verifies the full account
  });

  it("coalesces a run of quick taps but caps the wait and respects rate limiting", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "phone", {}, fk.scheduler, undefined, undefined, 800);
    await a.mgr.signup("burst@example.com", "pw");
    a.mgr.notifyNotesChanged(now(), true);
    expect(fk.lastMs()).toBeLessThan(200);
    await fk.runNext();
    clock += 210;
    a.mgr.notifyNotesChanged(now(), true);
    expect(fk.lastMs()).toBeGreaterThan(300);
    for (let i = 0; i < 7; i++) {
      clock += 200;
      a.mgr.notifyNotesChanged(now(), true);
    }
    expect(fk.pending()).toBe(1);
    expect(fk.lastMs()).toBeLessThan(180);
    const read = api.getManifest.bind(api);
    api.getManifest = async () => { throw new ApiError(429, "back off"); };
    await fk.runNext();
    expect(fk.lastMs()).toBe(2000);
    a.local.notesDoc = doc("last tap");
    a.mgr.notifyNotesChanged(now(), true);
    expect(fk.lastMs()).toBe(2000);
    expect(fk.pending()).toBe(1);
    api.getManifest = read;
    await fk.runNext();
    expect(a.mgr.snapshot().notUploaded).toBe(false);
    expect((await notesOf(api, "burst@example.com")).note).toEqual(doc("last tap"));
  });

  it("pulls the edited note without a focus event, then leaves an unchanged session alone", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const phone = makeDevice(api, "phone", { notesDoc: doc("first") }, fk.scheduler);
    const desk = makeDevice(api, "desk");
    await phone.mgr.signup("open@example.com", "pw");
    await desk.mgr.login("open@example.com", "pw");
    phone.local.notesDoc = doc("second");
    phone.mgr.notifyNotesChanged(now(), true);
    await fk.runNext();

    const reads: string[] = [];
    const read = api.getBlob.bind(api);
    const list = api.getManifest.bind(api);
    let checks = 0;
    api.getBlob = (t, key) => { reads.push(key); return read(t, key); };
    api.getManifest = (t) => { checks++; return list(t); };
    await desk.mgr.checkForUpdates();
    expect(desk.local.notesDoc).toEqual(doc("second"));
    expect(checks).toBe(1);
    expect(reads).toEqual(["notes"]);
    const status = desk.mgr.snapshot();
    const saved = desk.persist.value;
    await desk.mgr.checkForUpdates();
    expect(desk.mgr.snapshot()).toEqual(status);
    expect(desk.persist.value).toBe(saved);
    expect(checks).toBe(2);
    expect(reads).toEqual(["notes"]);
  });

  it("a delayed check never blocks an edit, never overlaps another check, and cannot roll it back", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "phone", { notesDoc: doc("one") }, fk.scheduler);
    await a.mgr.signup("slow-check@example.com", "pw");
    const end = hold(api, "getManifest");
    const read = api.getManifest.bind(api);
    let calls = 0;
    api.getManifest = (t) => { calls++; return read(t); };
    const checking = a.mgr.checkForUpdates();
    await flush();
    await a.mgr.checkForUpdates();
    expect(calls).toBe(1);
    a.local.notesDoc = doc("two");
    a.mgr.notifyNotesChanged(now(), true);
    await a.mgr.checkForUpdates();
    expect(calls).toBe(1);
    await fk.runNext();
    expect(a.mgr.snapshot().notUploaded).toBe(false);
    expect(calls).toBe(2);
    end();
    await checking;
    expect(a.mgr.snapshot().status).toBe("idle");
    expect(a.local.notesDoc).toEqual(doc("two"));
    expect((await notesOf(api, "slow-check@example.com")).note).toEqual(doc("two"));
  });

  it("skips a busy, paused or signed-out device and drops a reply delivered after logout", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "desk");
    const list = api.getManifest.bind(api);
    let checks = 0;
    api.getManifest = (t) => { checks++; return list(t); };
    await a.mgr.checkForUpdates();
    expect(checks).toBe(0);
    await a.mgr.signup("paused-check@example.com", "pw");
    api.billingEnabled = true;
    api.syncAllowed = false;
    await a.mgr.refreshAccount();
    checks = 0;
    await a.mgr.checkForUpdates();
    expect(checks).toBe(0);
    api.syncAllowed = true;
    await a.mgr.refreshAccount();
    const release = hold(api, "getManifest");
    const sync = a.mgr.syncNow();
    await flush();
    await a.mgr.checkForUpdates();
    expect(checks).toBe(1);
    release();
    await sync;
    const releasePoll = hold(api, "getManifest");
    const pending = a.mgr.checkForUpdates();
    await flush();
    expect(checks).toBe(2);
    await a.mgr.logout();
    releasePoll();
    await pending;
    expect(a.mgr.snapshot().status).toBe("signed-out");
    expect(a.persist.value).toBeNull();
  });

  it("honors offline backoff and the normal sign-in refresh", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "phone", {}, fk.scheduler);
    await a.mgr.signup("retry-check@example.com", "pw");
    api.transientFail = 1;
    await a.mgr.checkForUpdates();
    expect(a.mgr.snapshot().status).toBe("error");
    expect(fk.lastMs()).toBe(2000);
    await a.mgr.checkForUpdates();
    expect(a.mgr.snapshot().status).toBe("error");
    await fk.runNext();
    expect(a.mgr.snapshot().status).toBe("idle");
    const old = a.persist.value?.refreshToken;
    // Keep the access token invalid until the normal authentication path has renewed it.
    const read = api.getManifest.bind(api);
    const access = a.persist.value?.accessToken;
    api.getManifest = async (t) => {
      if (t === access) throw new UnauthorizedError();
      return read(t);
    };
    await a.mgr.checkForUpdates();
    expect(a.persist.value?.refreshToken).not.toBe(old);
    expect(a.mgr.snapshot().status).toBe("idle");
  });

  it("reports a missing key as a rollback even when no version increased", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "desk", { notesDoc: doc("safe") });
    await a.mgr.signup("missing-check@example.com", "pw");
    api.blobs.get("missing-check@example.com")!.delete("notes");
    const before = api.pushes;
    await a.mgr.checkForUpdates();
    expect(a.mgr.snapshot().status).toBe("error");
    expect(a.mgr.snapshot().lastError).toContain("didn't match");
    expect(a.local.notesDoc).toEqual(doc("safe"));
    expect(api.pushes).toBe(before);
  });

  it("coalesces taps, uploads pending edits on hide, and never flushes an idle window", async () => {
    const api = new FakeBackend();
    const fk = makeFakeScheduler();
    const a = makeDevice(api, "phone", {}, fk.scheduler, undefined, undefined, 800);
    await a.mgr.signup("quick-check@example.com", "pw");
    a.mgr.notifyNotesChanged(now());
    expect(fk.lastMs()).toBe(800);
    a.mgr.notifyNotesChanged(now(), true);
    expect(fk.pending()).toBe(1);
    expect(fk.lastMs()).toBeLessThanOrEqual(180);
    a.local.notesDoc = doc("off");
    a.mgr.notifyNotesChanged(now(), true);
    expect(fk.pending()).toBe(1);
    await a.mgr.flushPending();
    expect(fk.pending()).toBe(0);
    expect(a.mgr.snapshot().notUploaded).toBe(false);
    const saved = a.persist.value;
    await a.mgr.flushPending();
    expect(a.persist.value).toBe(saved);
    a.mgr.notifyHabitsChanged();
    expect(fk.lastMs()).toBe(420); // still part of the burst
    await a.mgr.flushPending();
    clock += 1000;
    a.mgr.notifyHabitsChanged();
    expect(fk.lastMs()).toBeLessThanOrEqual(180);
  });
});

describe("SyncManager: switching between phone and desktop", () => {
  it("uses the settings editor's layout even after resizing and retrying", async () => {
    const api = new FakeBackend();
    const { scheduler } = makeFakeScheduler();
    let phone = false;
    const browser = makeDevice(api, "A", undefined, scheduler, undefined, undefined, 800, () => phone);
    const desktop = makeDevice(api, "B", undefined, scheduler);
    await browser.mgr.signup("size@example.com", "pw");
    browser.mgr.dismissRecoveryKey();
    await desktop.mgr.login("size@example.com", "pw");
    browser.local.settings.theme = "dark";
    browser.mgr.notifySettingsChanged(now(), true);
    phone = true;
    browser.local.settings.accent = "teal";
    browser.mgr.notifySettingsChanged(now());
    await browser.mgr.flushPending();
    await desktop.mgr.syncNow();
    expect(desktop.local.settings).toMatchObject({ theme: "dark", accent: "teal" });

    desktop.local.settings.theme = "light";
    desktop.mgr.notifySettingsChanged(now(), true);
    await desktop.mgr.syncNow();
    // The phone still has an old copy of the shared record.
    browser.local.settings.accent = "clay";
    browser.mgr.notifySettingsChanged(now());
    phone = false;
    api.transientFail = 1;
    await browser.mgr.flushPending();
    expect(browser.mgr.canAutoReload()).toBe(false);
    await browser.mgr.syncNow();
    expect(browser.mgr.canAutoReload()).toBe(true);
    await desktop.mgr.syncNow();
    expect(desktop.local.settings).toMatchObject({ theme: "light", accent: "clay" });
  });

  it("a desktop choice takes precedence over an earlier phone accent edit", async () => {
    const api = new FakeBackend();
    const { scheduler } = makeFakeScheduler();
    let phone = true;
    const a = makeDevice(api, "A", undefined, scheduler, undefined, undefined, 800, () => phone);
    await a.mgr.signup("both@example.com", "pw");
    a.local.settings.accent = "teal";
    a.mgr.notifySettingsChanged(now());
    phone = false;
    a.local.settings.theme = "light";
    a.mgr.notifySettingsChanged(now(), true);
    phone = true;
    await a.mgr.flushPending();
    expect(a.local.settings).toMatchObject({ theme: "light", accent: "teal" });
  });
});

describe("automatic phone updates", () => {
  it("waits for sign-in and unacknowledged recovery keys even with Settings closed", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    expect(a.mgr.canAutoReload()).toBe(true);
    const started = a.mgr.signup("autoupdate@example.com", "pw");
    expect(a.mgr.canAutoReload()).toBe(false);
    await started;
    expect(a.mgr.canAutoReload()).toBe(false);
    a.mgr.dismissRecoveryKey();
    expect(a.mgr.canAutoReload()).toBe(true);
    a.mgr.prepareRecoveryKey();
    expect(a.mgr.canAutoReload()).toBe(false);
    a.mgr.cancelRecoveryKey();
    expect(a.mgr.canAutoReload()).toBe(true);
  });
  it("does not wait for a sync account when a signed-out user changes the accent", () => {
    const a = makeDevice(new FakeBackend(), "A", undefined, undefined, undefined, undefined, 800, () => true);
    a.mgr.notifySettingsChanged(now());
    expect(a.mgr.canAutoReload()).toBe(true);
  });
  it("does not strand a new session when storage is unavailable", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", {}, makeFakeScheduler().scheduler);
    a.ctl.failSave = true;
    await a.mgr.signup("autoupdate-retry@example.com", "pw");
    a.mgr.dismissRecoveryKey();
    expect(a.mgr.canAutoReload()).toBe(false);
    a.ctl.failSave = false;
    await a.mgr.syncNow();
    expect(a.mgr.canAutoReload()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The paid plan: what this computer remembers of the server's answer (plan.ts).
// ---------------------------------------------------------------------------

describe("SyncManager: the remembered plan", () => {
  const tagOf = (d: Device) => ownerTagFromAdk(adkFromBase64(d.persist.value!.adk));
  const offline = new TypeError("Failed to fetch");

  /** A server that sells the plan. `none` with sync allowed is an account with free access. */
  function shop(allowed: boolean, status = "none") {
    const api = new FakeBackend();
    api.billingEnabled = true;
    api.syncAllowed = allowed;
    api.subscriptionStatus = status;
    return api;
  }
  /** The same computer, started again. */
  function restart(api: FakeBackend, d: Device, install: Install) {
    const next = makeDevice(api, "again", undefined, undefined, install);
    next.persist.value = d.persist.value;
    return next;
  }

  it("signing in remembers the answer, with whose it is and never the address", async () => {
    const api = shop(true);
    const a = makeDevice(api, "A");
    await a.mgr.init();
    expect(a.plan.value).toMatchObject({ account: "", active: false }); // nobody signed in
    await a.mgr.signup("owner@e.com", "pw");
    expect(a.plan.value).toMatchObject({ account: tagOf(a), active: true });
    expect(JSON.stringify(a.plan.value)).not.toContain("owner");
    expect(a.mgr.snapshot()).toMatchObject({ hasPlan: true, syncEnabled: true, subscriptionStatus: "none" });
  });

  it("a free account has no plan, also after a restart without a connection", async () => {
    const api = shop(false);
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("free@e.com", "pw");
    expect(a.plan.value).toMatchObject({ account: tagOf(a), active: false });
    expect(a.mgr.snapshot().hasPlan).toBe(false);
    api.accountError = offline;
    await restart(api, a, install).mgr.init();
    expect(planState(a.plan.value, clock)).toBe("no");
  });

  it("starting offline keeps the plan for 30 days after the last answer", async () => {
    const api = shop(true);
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("away@e.com", "pw");
    const before = a.plan.value!;
    a.plan.states.length = 0;
    api.accountError = offline;
    api.transientFail = 1;
    const b = restart(api, a, install);
    await b.mgr.init();
    expect(b.plan.value).toEqual(before); // not dated as if the server had answered
    expect(b.plan.states).toEqual([]);
    expect(b.mgr.snapshot().hasPlan).toBeNull();
    expect(planState(b.plan.value, before.checkedAt + PLAN_OFFLINE_MS)).toBe("yes");
    expect(planState(b.plan.value, before.checkedAt + PLAN_OFFLINE_MS + 1)).toBe("expired");
    await b.mgr.logout(); // the retry timer
  });

  it("more than 30 days away: it opens by itself when the connection is back", async () => {
    const api = shop(true);
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("month@e.com", "pw");
    a.plan.value = { ...a.plan.value!, checkedAt: clock - PLAN_OFFLINE_MS - 1 };
    api.accountError = offline;
    api.transientFail = 1;
    const b = restart(api, a, install);
    await b.mgr.init();
    expect(planState(b.plan.value, clock)).toBe("expired");
    api.accountError = null;
    const asked = api.accountAsked;
    b.mgr.onOnline();
    await b.mgr.syncNow();
    await flush();
    expect(planState(b.plan.value, clock)).toBe("yes");
    expect(api.accountAsked).toBe(asked + 1);
    await b.mgr.syncNow(); // known again: a sync asks nothing more
    await flush();
    expect(api.accountAsked).toBe(asked + 1);
  });

  it("the same after a sleep of a month, with the app still running", async () => {
    const api = shop(true);
    const a = makeDevice(api, "A");
    await a.mgr.signup("asleep@e.com", "pw");
    a.plan.value = { ...a.plan.value!, checkedAt: clock - PLAN_OFFLINE_MS - 1 };
    expect(a.mgr.snapshot().hasPlan).toBe(true);
    await a.mgr.syncNow();
    await flush();
    expect(planState(a.plan.value, clock)).toBe("yes");
  });

  it("a log-in whose question got no answer asks again after the sync", async () => {
    const api = shop(true);
    const a = makeDevice(api, "A");
    await a.mgr.signup("twice@e.com", "pw");
    await a.mgr.logout();
    api.accountError = new ApiError(500, "down");
    await a.mgr.login("twice@e.com", "pw");
    await flush();
    expect(planState(a.plan.value, clock)).toBe("no");
    api.accountError = null;
    await a.mgr.syncNow();
    await flush();
    expect(planState(a.plan.value, clock)).toBe("yes");
  });

  it("the first start after the update closes nothing while the answer is on its way", async () => {
    const api = shop(true);
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("slow@e.com", "pw");
    a.plan.value = null; // the version before this one remembered nothing
    a.plan.states.length = 0;
    const release = hold(api, "getAccount");
    const b = restart(api, a, install);
    const started = b.mgr.init();
    await flush();
    expect(planState(b.plan.value, clock)).toBe("unknown");
    release();
    await started;
    expect(b.plan.states).toEqual(["yes"]);
  });

  it.each([
    ["a server error", new ApiError(500, "down")],
    ["no connection", offline],
    ["a 402", new PaymentRequiredError()],
    ["too many requests", new ApiError(429, "slow down")],
  ])("%s is not an answer about the plan", async (_, error) => {
    const api = shop(true);
    const a = makeDevice(api, "A");
    await a.mgr.signup("odd@e.com", "pw");
    a.plan.states.length = 0;
    api.accountError = error;
    await a.mgr.refreshAccount();
    expect(a.plan.states).toEqual([]);
    expect(a.mgr.snapshot().hasPlan).toBe(true);
  });

  it("a refused upload only makes it ask, and the answer decides", async () => {
    const api = shop(true);
    const a = makeDevice(api, "A", { tasks: [task("t1")] });
    await a.mgr.signup("refused@e.com", "pw");
    a.plan.states.length = 0;
    const real = api.pushBlob.bind(api);
    api.pushBlob = async () => {
      throw new PaymentRequiredError();
    };
    api.accountError = new ApiError(500, "down");
    const asked = api.accountAsked;
    a.local.tasks = [...a.local.tasks, task("t2")];
    a.mgr.notifyTasksChanged();
    await a.mgr.syncNow();
    await flush();
    expect(api.accountAsked).toBe(asked + 1);
    expect(a.plan.states).toEqual([]);
    expect(a.mgr.snapshot()).toMatchObject({ status: "paused", hasPlan: true });
    api.accountError = null;
    api.pushBlob = real;
    await a.mgr.refreshAccount();
    expect(a.plan.states).toEqual(["yes"]);
  });

  it("a card that failed keeps the plan, and the end of it closes it at the next answer", async () => {
    const api = shop(true, "active");
    const a = makeDevice(api, "A");
    await a.mgr.signup("card@e.com", "pw");
    api.syncAllowed = false;
    api.subscriptionStatus = "past_due";
    await a.mgr.refreshAccount();
    await a.mgr.syncNow();
    expect(planState(a.plan.value, clock)).toBe("yes");
    expect(a.mgr.snapshot()).toMatchObject({ hasPlan: true, syncEnabled: false, status: "paused" });
    api.subscriptionStatus = "unpaid";
    await a.mgr.refreshAccount();
    expect(planState(a.plan.value, clock)).toBe("no");
    expect(a.mgr.snapshot().hasPlan).toBe(false);
  });

  it("logging out ends it, also when an answer was still on its way", async () => {
    const api = shop(true);
    const a = makeDevice(api, "A");
    await a.mgr.signup("leaves@e.com", "pw");
    const release = hold(api, "getAccount");
    const asking = a.mgr.refreshAccount();
    await flush();
    await a.mgr.logout();
    release();
    await asking;
    expect(a.plan.value).toMatchObject({ account: "", active: false });
    expect(a.mgr.snapshot().hasPlan).toBeNull();
  });

  it("deleting the account ends it too", async () => {
    const a = makeDevice(shop(true), "A");
    await a.mgr.signup("gone@e.com", "pw");
    await a.mgr.deleteAccount();
    expect(planState(a.plan.value, clock)).toBe("no");
  });

  it("an expired sign-in keeps it, and logging in again never closes it for a moment", async () => {
    const api = shop(true);
    const a = makeDevice(api, "A");
    await a.mgr.signup("expired@e.com", "pw");
    a.plan.states.length = 0;
    api.failAuthOnce = true;
    api.breakRefresh = true;
    await a.mgr.refreshAccount();
    expect(a.mgr.snapshot().signInExpired).toBe(true);
    expect(planState(a.plan.value, clock)).toBe("yes");
    api.breakRefresh = false;
    await a.mgr.login("expired@e.com", "pw");
    expect(new Set(a.plan.states)).toEqual(new Set(["yes"]));
  });

  it("someone else signing in on an expired sign-in doesn't get it", async () => {
    const api = shop(true);
    const other = makeDevice(api, "other");
    await other.mgr.signup("free2@e.com", "pw");
    const a = makeDevice(api, "A");
    await a.mgr.signup("paid@e.com", "pw");
    const first = tagOf(a);
    api.failAuthOnce = true;
    api.breakRefresh = true;
    await a.mgr.refreshAccount();
    api.breakRefresh = false;
    api.syncAllowed = false;
    api.accountError = new ApiError(500, "down");
    await a.mgr.login("free2@e.com", "pw");
    expect(planState(a.plan.value, clock)).toBe("no"); // before its own answer
    expect(a.mgr.snapshot()).toMatchObject({ hasPlan: null, billingEnabled: false });
    api.accountError = null;
    await a.mgr.refreshAccount();
    expect(a.plan.value).toMatchObject({ account: tagOf(a), active: false });
    expect(tagOf(a)).not.toBe(first);
  });

  it("a start that can't read the saved sign-in leaves the plan as it was", async () => {
    const api = shop(true);
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("hiccup@e.com", "pw");
    a.plan.states.length = 0;
    const b = restart(api, a, install);
    b.ctl.unreadable = true;
    await b.mgr.init();
    expect(b.mgr.snapshot().status).toBe("signed-out");
    expect(planState(b.plan.value, clock)).toBe("yes");
    expect(b.plan.states).toEqual([]); // nothing was written
  });

  it("a start that couldn't read the saved sign-in doesn't lock the next one", async () => {
    const api = shop(true);
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("unlucky@e.com", "pw");
    await makeDevice(api, "blind", undefined, undefined, install).mgr.init(); // finds nothing
    expect(planState(install.plan!.value, clock)).toBe("no");
    api.accountError = offline;
    const b = restart(api, a, install);
    await b.mgr.init();
    expect(planState(b.plan.value, clock)).toBe("unknown"); // open until the server answers
    api.accountError = null;
    await b.mgr.refreshAccount();
    expect(planState(b.plan.value, clock)).toBe("yes");
  });

  it("stays when start-up can't set another account's data aside: the sign-in is still saved", async () => {
    const api = shop(true);
    const install = makeInstall();
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("shared@e.com", "pw");
    a.plan.states.length = 0;
    install.owner.value = { tag: "someone-else", stash: {} };
    const b = restart(api, a, install);
    b.ctl.ownerSaved = () => {
      throw new Error("disk full");
    };
    await b.mgr.init();
    expect(b.mgr.snapshot().status).toBe("signed-out");
    expect(b.plan.states).toEqual([]);
    expect(planState(b.plan.value, clock)).toBe("yes");
  });
});

describe("SyncManager: waiting for a payment", () => {
  const MINUTE = 60_000;

  async function buyer() {
    const api = new FakeBackend();
    api.billingEnabled = true;
    api.syncAllowed = false;
    const timers = makeFakeScheduler();
    const a = makeDevice(api, "A", { tasks: [task("t1")] }, timers.scheduler);
    await a.mgr.signup("buyer@e.com", "pw");
    await a.mgr.startCheckout("annual");
    return { api, a, timers, wait: () => a.mgr.snapshot().paymentWait };
  }

  it("asks every five seconds, and stops at yes with the sync that was waiting", async () => {
    const { api, a, timers, wait } = await buyer();
    expect(wait()).toBe("waiting");
    expect(timers.pending()).toBe(1);
    expect(timers.lastMs()).toBe(5000);
    const asked = api.accountAsked;
    await timers.runNext();
    expect(api.accountAsked).toBe(asked + 1);
    expect(wait()).toBe("waiting");
    api.syncAllowed = true;
    api.subscriptionStatus = "trialing";
    await timers.runNext();
    expect(wait()).toBeNull();
    expect(planState(a.plan.value, clock)).toBe("yes");
    expect(timers.pending()).toBe(0);
    expect(api.blobs.get("buyer@e.com")?.get("tasks")).toBeDefined();
  });

  it("goes on through errors", async () => {
    const { api, timers, wait } = await buyer();
    for (const error of [new TypeError("Failed to fetch"), new ApiError(500, "down"), new ApiError(429, "slow down")]) {
      api.accountError = error;
      await timers.runNext();
      expect(wait()).toBe("waiting");
      expect(timers.pending()).toBe(1);
    }
    api.accountError = null;
    api.syncAllowed = true;
    await timers.runNext();
    expect(wait()).toBeNull();
  });

  it("gives up after ten minutes and says so, and asking once more still works", async () => {
    const { api, a, timers, wait } = await buyer();
    clock += 10 * MINUTE;
    await timers.runNext();
    expect(wait()).toBe("over");
    expect(timers.pending()).toBe(0);
    api.syncAllowed = true;
    await a.mgr.checkPayment();
    expect(wait()).toBeNull();
    expect(a.mgr.snapshot().hasPlan).toBe(true);
  });

  it("Check again asks at once and leaves one timer behind", async () => {
    const { api, a, timers, wait } = await buyer();
    const asked = api.accountAsked;
    await a.mgr.checkPayment();
    expect(api.accountAsked).toBe(asked + 1);
    expect(timers.pending()).toBe(1);
    expect(wait()).toBe("waiting");
  });

  it("an answer that came another way ends it too", async () => {
    const { api, a, timers, wait } = await buyer();
    api.syncAllowed = true;
    await a.mgr.refreshAccount(); // the window got the focus
    expect(wait()).toBeNull();
    expect(timers.pending()).toBe(0);
  });

  it("can be called off, also while an answer is on its way", async () => {
    const { api, a, timers, wait } = await buyer();
    const release = hold(api, "getAccount");
    const round = a.mgr.checkPayment();
    await flush();
    a.mgr.cancelPaymentWait();
    release();
    await round;
    expect(wait()).toBeNull();
    expect(timers.pending()).toBe(0);
  });

  it("ends with the sign-in", async () => {
    const one = await buyer();
    await one.a.mgr.logout();
    expect(one.wait()).toBeNull();
    expect(one.timers.pending()).toBe(0);
    const two = await buyer();
    two.api.failAuthOnce = true;
    two.api.breakRefresh = true;
    await two.timers.runNext();
    expect(two.a.mgr.snapshot().signInExpired).toBe(true);
    expect(two.wait()).toBeNull();
    expect(two.timers.pending()).toBe(0);
  });

  it("doesn't wait when there is nothing to wait for", async () => {
    const api = new FakeBackend();
    api.billingEnabled = true; // free access
    const timers = makeFakeScheduler();
    const a = makeDevice(api, "A", undefined, timers.scheduler);
    a.mgr.waitForPayment(); // nobody signed in
    expect(a.mgr.snapshot().paymentWait).toBeNull();
    await a.mgr.signup("has@e.com", "pw");
    a.mgr.waitForPayment();
    expect(a.mgr.snapshot().paymentWait).toBeNull();
    expect(timers.pending()).toBe(0);
  });
});
