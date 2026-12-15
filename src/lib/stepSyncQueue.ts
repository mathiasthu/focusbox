// Ticking a step in the notes completes (or reopens) its Todoist subtask.
//
// The tick in the notes is the truth and is never undone by a failure here. A change that
// can't reach Todoist (offline, outage, rate limit, no key yet) waits in a small queue and
// is retried quietly, with growing pauses. The queue is kept in localStorage so a quit
// doesn't lose it. One entry per subtask: the latest tick wins, so tick-untick-tick while
// offline sends one request. Nothing is shown to the user; failures go to the console.

export interface StepSyncDeps {
  close(id: string, requestId: string): Promise<void>;
  reopen(id: string, requestId: string): Promise<void>;
  newRequestId(): string;
  load(): unknown;
  save(entries: StepEntry[]): void;
  /** Run `fn` after `ms`; returns a cancel function. */
  later(fn: () => void, ms: number): () => void;
  log(msg: string, detail?: unknown): void;
}

export interface StepEntry {
  id: string;
  checked: boolean;
  requestId: string;
  tries: number;
}

/** Pauses between tries; the last one repeats. */
export const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000, 600_000];
/** After this many failed tries the change is dropped (about a day of retrying). */
export const MAX_TRIES = 150;

/** Codes that retrying can't fix: the subtask is gone or the request is wrong. */
export function isPermanent(e: unknown): boolean {
  const code = String(e ?? "");
  return code === "bad_request" || (code.startsWith("http_4") && code !== "http_429" && code !== "http_408");
}

function readEntries(raw: unknown): StepEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: StepEntry[] = [];
  for (const r of raw) {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.requestId !== "string" || typeof o.checked !== "boolean") continue;
    out.push({ id: o.id, checked: o.checked, requestId: o.requestId, tries: typeof o.tries === "number" ? o.tries : 0 });
  }
  return out;
}

export class StepSyncQueue {
  private entries: StepEntry[];
  private running = false;
  private cancelTimer: (() => void) | null = null;
  private stopped = false;

  constructor(private d: StepSyncDeps) {
    this.entries = readEntries(d.load());
  }

  /** How many changes are waiting. */
  get size(): number {
    return this.entries.length;
  }

  /** Remember a tick (checked = true) or untick for a subtask, and start sending. */
  enqueue(id: string, checked: boolean): void {
    this.stopped = false;
    const i = this.entries.findIndex((e) => e.id === id);
    if (i >= 0) {
      // Same state as already queued: keep it (and its request id). Otherwise the latest wins.
      if (this.entries[i].checked === checked) return;
      this.entries[i] = { id, checked, requestId: this.d.newRequestId(), tries: 0 };
    } else {
      this.entries.push({ id, checked, requestId: this.d.newRequestId(), tries: 0 });
    }
    this.persist();
    this.kick();
  }

  /** Send whatever is waiting (app start, the Today view switched on). */
  resume(): void {
    this.stopped = false;
    this.kick();
  }

  /** Stop sending (the Today view switched off). Entries stay queued. */
  stop(): void {
    this.stopped = true;
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private persist(): void {
    this.d.save(this.entries.map((e) => ({ ...e })));
  }

  private kick(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    void this.run();
  }

  private async run(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    let wait = 0;
    try {
      for (const e of [...this.entries]) {
        if (this.stopped) return;
        try {
          await (e.checked ? this.d.close(e.id, e.requestId) : this.d.reopen(e.id, e.requestId));
          this.drop(e);
        } catch (err) {
          if (isPermanent(err) || e.tries + 1 >= MAX_TRIES) {
            this.d.log(`step ${e.checked ? "tick" : "untick"} dropped for ${e.id}`, err);
            this.drop(e);
          } else {
            const pause = BACKOFF_MS[Math.min(e.tries, BACKOFF_MS.length - 1)];
            if (this.entries.includes(e)) e.tries++;
            this.persist();
            this.d.log(`step ${e.checked ? "tick" : "untick"} for ${e.id} will be retried`, err);
            wait = wait ? Math.min(wait, pause) : pause;
          }
        }
      }
    } finally {
      this.running = false;
    }
    if (this.stopped) return;
    if (this.entries.some((x) => x.tries === 0)) {
      // Something was queued while this pass ran.
      void this.run();
    } else if (wait > 0) {
      this.cancelTimer = this.d.later(() => {
        this.cancelTimer = null;
        void this.run();
      }, wait);
    }
  }

  /** Remove an entry once sent, unless the user changed that step again while it was in flight. */
  private drop(e: StepEntry): void {
    this.entries = this.entries.filter((x) => x !== e);
    this.persist();
  }
}
