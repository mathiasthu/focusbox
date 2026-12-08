import { beforeAll, describe, expect, it } from "vitest";
import { createAccount, initCrypto } from "./crypto";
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
  async refresh(refreshToken: string): Promise<{ access_token: string }> {
    if (this.breakRefresh) throw new UnauthorizedError();
    const [kind, email] = refreshToken.split(":");
    if (kind !== "refresh" || !this.users.has(email)) throw new UnauthorizedError();
    return { access_token: this.mk("access", email) };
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
    return { access_token: this.mk("access", body.email), refresh_token: this.mk("refresh", body.email), token_type: "bearer" };
  }
  async rotateRecovery(
    token: string,
    body: { recovery_wrapped_adk: string; recovery_auth_hash: string },
  ): Promise<void> {
    const email = this.auth(token);
    const u = this.users.get(email)!;
    u.recovery_wrapped_adk = body.recovery_wrapped_adk;
    u.recovery_auth_hash = body.recovery_auth_hash;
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
    const email = this.auth(token);
    return {
      email,
      billing_enabled: this.billingEnabled,
      sync_enabled: this.billingEnabled ? this.syncAllowed : true,
      subscription_status: this.subscriptionStatus,
      current_period_end: null,
    };
  }
  async createCheckout(token: string, plan: Plan): Promise<{ url: string }> {
    this.auth(token);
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
  ctl: { failSave: boolean };
}

/** One physical install: app data + the owner marker, both shared by every account that
 * signs in on it. Two devices built with the same Install model a shared machine. */
interface Install {
  state: LocalSnapshot;
  owner: { value: OwnerRecord | null; failLoad: boolean };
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
): Device {
  const shared = install ?? makeInstall(local);
  const state: LocalSnapshot = shared.state;
  const ownerStore = shared.owner;
  const persist = { value: null as SyncPersist | null };
  const ctl = { failSave: false };
  const mgr = new SyncManager({
    api,
    now,
    debounceMs: 0,
    persist: {
      load: async () => persist.value,
      save: async (p) => {
        if (ctl.failSave) throw new Error("disk full");
        persist.value = p;
      },
      clear: async () => {
        persist.value = null;
      },
      newDeviceId: () => `dev-${name}`,
    },
    owner: {
      load: async () => {
        if (ownerStore.failLoad) throw new Error("store unavailable");
        return ownerStore.value;
      },
      save: async (r) => {
        ownerStore.value = r;
      },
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
  return { mgr, local: state, persist, ctl };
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
    const a = makeDevice(api, "A", { tasks: [task("t1")], notesDoc: { v: "hello" } });
    await a.mgr.signup("User@Example.com", "pw");
    expect(a.mgr.snapshot().status).toBe("idle");
    expect(a.mgr.snapshot().recoveryKey).toBeTypeOf("string"); // shown once
    expect(a.persist.value).not.toBeNull(); // session persisted

    const b = makeDevice(api, "B");
    await b.mgr.login("user@example.com", "pw");
    expect(b.mgr.snapshot().status).toBe("idle");
    expect(b.local.tasks.map((t) => t.id)).toEqual(["t1"]);
    expect(b.local.notesDoc).toEqual({ v: "hello" });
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
    const a = makeDevice(api, "A", { tasks: [task("t1")], notesDoc: { v: "secret" } });
    await a.mgr.signup("rec@e.com", "old");
    const recoveryKey = a.mgr.snapshot().recoveryKey!;

    const b = makeDevice(api, "B");
    await b.mgr.recover("rec@e.com", recoveryKey, "newpass");
    expect(b.mgr.snapshot().status).toBe("idle");
    expect(b.local.tasks.map((t) => t.id)).toEqual(["t1"]);
    expect(b.local.notesDoc).toEqual({ v: "secret" });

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
    const a = makeDevice(api, "A", { notesDoc: { v: "current" } });
    await a.mgr.signup("cf@e.com", "pw");
    const ckey = await a.mgr.seedConflictForTest({ doc: { v: "older" }, updated_at: 100 });

    const list = await a.mgr.listConflicts();
    expect(list.map((c) => c.key)).toContain(ckey);

    await a.mgr.restoreConflict(ckey);
    expect(a.local.notesDoc).toEqual({ v: "older" }); // restored into the app

    const after = await a.mgr.listConflicts();
    expect(after.map((c) => c.key)).not.toContain(ckey); // restored copy removed
    expect(after).toHaveLength(1); // the previous current note was backed up
  });

  it("discards a conflict copy", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A");
    await a.mgr.signup("cf2@e.com", "pw");
    const ckey = await a.mgr.seedConflictForTest({ doc: { v: "x" }, updated_at: 5 });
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
      notesDoc: { v: "current" },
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
    const ckey = await mgrA.seedConflictForTest({ doc: { v: "older" }, updated_at: 100 });
    await mgrA.restoreConflict(ckey);
    expect((applied as MergedSnapshot | null)?.notesDoc).toEqual({ v: "older" }); // applied into the app

    // Device B logs in fresh: the SERVER must hold the restored doc, not the stale "current".
    const b = makeDevice(api, "B");
    await b.mgr.login("async@e.com", "pw");
    expect(b.local.notesDoc).toEqual({ v: "older" });
  });

  it("deletes the account, signs out, and leaves local data intact", async () => {
    const api = new FakeBackend();
    const a = makeDevice(api, "A", { tasks: [task("keep")], notesDoc: { v: "mine" } });
    await a.mgr.signup("del@e.com", "pw");
    expect(api.users.has("del@e.com")).toBe(true);

    await a.mgr.deleteAccount();
    expect(api.users.has("del@e.com")).toBe(false); // server account gone
    expect(a.mgr.snapshot().status).toBe("signed-out");
    expect(a.persist.value).toBeNull(); // session cleared
    expect(a.local.tasks.map((t) => t.id)).toEqual(["keep"]); // local data untouched
    expect(a.local.notesDoc).toEqual({ v: "mine" });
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
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: { v: "alice notes" } });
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

    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: { v: "alice notes" } });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login("bob@example.com", "pw");

    // The shared install now shows Bob's cloud data only.
    expect(install.state.tasks.filter((t) => !t.deleted).map((t) => t.id)).toEqual(["bob-1"]);
    expect(install.state.notesDoc).not.toEqual({ v: "alice notes" });

    // And Bob's cloud account never received Alice's task.
    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.tasks.map((t) => t.id)).toEqual(["bob-1"]);
  });

  it("preserves the previous account's unsynced local data instead of wiping it", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: { v: "alice notes" } });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();
    // Alice keeps working locally after signing out — this is unsynced, unrecoverable data.
    install.state.tasks = [...install.state.tasks, task("alice-offline")];
    install.state.notesDoc = { v: "alice edited offline" };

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
    expect(install.state.notesDoc).toEqual({ v: "alice edited offline" });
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

    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: { v: "alice notes" } });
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

    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: { v: "alice notes" } });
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
    const bobsPhone = makeDevice(api, "phone", { notesDoc: { v: "bob current" } });
    await bobsPhone.mgr.signup("bob@example.com", "pw");

    // Bob signs in on a shared install where Alice's data was left behind → swap path.
    const install = makeInstall({ tasks: [task("alice-1")], notesDoc: { v: "alice notes" } });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("alice@example.com", "pw");
    await a.mgr.logout();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.login("bob@example.com", "pw");
    expect(install.state.notesDoc).toEqual({ v: "bob current" }); // Bob's own note pulled

    const ckey = await b.mgr.seedConflictForTest({ doc: { v: "restored" }, updated_at: 100 });
    await b.mgr.restoreConflict(ckey);
    expect(install.state.notesDoc).toEqual({ v: "restored" });

    await b.mgr.syncNow();
    expect(install.state.notesDoc).toEqual({ v: "restored" }); // not reverted locally

    const c = makeDevice(api, "C");
    await c.mgr.login("bob@example.com", "pw");
    expect(c.local.notesDoc).toEqual({ v: "restored" }); // and not reverted on the server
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
    const install = makeInstall({ tasks: [task("mine-1")], notesDoc: { v: "my notes" } });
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
    expect(snap.stashedOwners[0].notePreview).toBe("");
  });

  it("restoreStash brings the data back and pushes it to the signed-in account", async () => {
    const api = new FakeBackend();
    const install = makeInstall({ tasks: [task("mine-1")], notesDoc: { v: "my notes" } });
    const a = makeDevice(api, "A", undefined, undefined, install);
    await a.mgr.signup("me@example.com", "pw");
    await a.mgr.deleteAccount();

    const b = makeDevice(api, "B", undefined, undefined, install);
    await b.mgr.signup("me@example.com", "pw");
    const [stashed] = b.mgr.snapshot().stashedOwners;

    await b.mgr.restoreStash(stashed.tag);
    expect(install.state.tasks.filter((t) => !t.deleted).map((t) => t.id)).toEqual(["mine-1"]);
    expect(install.state.notesDoc).toEqual({ v: "my notes" });
    expect(b.mgr.snapshot().dataSetAsideThisSession).toBe(false);

    // It reaches the cloud, so another device sees it too.
    await b.mgr.syncNow();
    const c = makeDevice(api, "C");
    await c.mgr.login("me@example.com", "pw");
    expect(c.local.tasks.filter((t) => !t.deleted).map((t) => t.id)).toEqual(["mine-1"]);
    expect(c.local.notesDoc).toEqual({ v: "my notes" });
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

    await a.mgr.regenerateRecoveryKey();
    const replacement = a.mgr.snapshot().recoveryKey!;
    expect(replacement).not.toBe(original);
    expect(a.mgr.snapshot().recoveryKeyIsRotation).toBe(true);
    a.mgr.dismissRecoveryKey();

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
    await a.mgr.regenerateRecoveryKey();
    a.mgr.dismissRecoveryKey();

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
    const a = makeDevice(api, "A", { tasks: [task("t1")], notesDoc: { v: "real notes" } });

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
