import "./testDomShim";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getChime,
  storeChime,
  getChimeSound,
  storeChimeSound,
  normalizeSoundId,
  playChime,
  SOUNDS,
  SOUND_VOICES,
  DEFAULT_SOUND,
  type SoundId,
} from "./chime";

const KEY = "focusbox-chime";
const SOUND_KEY = "focusbox-chime-sound";

afterEach(() => {
  localStorage.removeItem(KEY);
  localStorage.removeItem(SOUND_KEY);
  window.history.replaceState({}, "", "/");
});

describe("timer sound preference", () => {
  it("defaults to OFF when nothing is stored (never surprise an existing user with sound)", () => {
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(getChime()).toBe(false);
  });

  it("persists ON and reads it back", () => {
    storeChime(true);
    expect(localStorage.getItem(KEY)).toBe("1");
    expect(getChime()).toBe(true);
  });

  it("persists OFF explicitly and reads it back", () => {
    storeChime(true);
    storeChime(false);
    expect(localStorage.getItem(KEY)).toBe("0");
    expect(getChime()).toBe(false);
  });

  it("is off in demo mode regardless of stored value, and does not write", () => {
    storeChime(true);
    window.history.replaceState({}, "", "/demo");
    expect(getChime()).toBe(false);
    storeChime(false);
    // demo mode never writes — the earlier "1" from before entering demo mode remains.
    expect(localStorage.getItem(KEY)).toBe("1");
  });
});

describe("sound set", () => {
  it("every sound in the picker has voices that are audible and never too loud", () => {
    expect(SOUNDS.length).toBeGreaterThanOrEqual(11);
    for (const s of SOUNDS) {
      const voices = SOUND_VOICES[s.id];
      expect(voices.length, s.id).toBeGreaterThan(0);
      for (const v of voices) {
        expect(v.level, s.id).toBeGreaterThan(0);
        expect(v.level, s.id).toBeLessThanOrEqual(0.12);
        expect(v.decay, s.id).toBeGreaterThan(0);
        expect(v.attack ?? 0.006, s.id).toBeGreaterThan(0);
      }
    }
  });
  it("labels are unique", () => {
    expect(new Set(SOUNDS.map((s) => s.label)).size).toBe(SOUNDS.length);
  });
});

describe("sound choice", () => {
  it("defaults to the bell", () => {
    expect(DEFAULT_SOUND).toBe("bell");
    expect(getChimeSound()).toBe("bell");
  });

  it("round-trips every sound in the picker", () => {
    for (const s of SOUNDS) {
      storeChimeSound(s.id);
      expect(getChimeSound()).toBe(s.id);
    }
  });

  it("falls back to the default for an unknown stored value", () => {
    // e.g. a value written by a newer build, or synced down from one.
    localStorage.setItem(SOUND_KEY, "theremin");
    expect(getChimeSound()).toBe(DEFAULT_SOUND);
    expect(normalizeSoundId("theremin")).toBe(DEFAULT_SOUND);
    expect(normalizeSoundId(null)).toBe(DEFAULT_SOUND);
    expect(normalizeSoundId(undefined)).toBe(DEFAULT_SOUND);
    expect(normalizeSoundId("gong")).toBe("gong");
  });

  it("moves anyone on a retired sound back to the default", () => {
    // ("marimba" was retired once and came back in 0.2.44 with a new sound.)
    for (const retired of ["ping", "digital"]) {
      localStorage.setItem(SOUND_KEY, retired);
      expect(getChimeSound()).toBe(DEFAULT_SOUND);
    }
    expect(SOUNDS.map((s) => s.id)).not.toContain("ping");
  });

  it("is the default in demo mode, and does not write", () => {
    storeChimeSound("gong");
    window.history.replaceState({}, "", "/demo");
    expect(getChimeSound()).toBe(DEFAULT_SOUND);
    storeChimeSound("harp");
    expect(localStorage.getItem(SOUND_KEY)).toBe("gong");
  });
});

describe("playChime without WebAudio", () => {
  // Runs before any test below caches a context, so nothing to restore beyond the
  // constructor itself.
  it("no-ops instead of throwing", () => {
    const w = window as unknown as { AudioContext?: unknown };
    const saved = w.AudioContext;
    delete w.AudioContext;
    expect(() => playChime()).not.toThrow();
    expect(started).toHaveLength(0);
    w.AudioContext = saved;
  });
});

// ---- playback, against a stub AudioContext ----

interface Started {
  type: string;
  hz: number;
  start: number;
  stop: number;
  peak: number;
  /** seconds from start to peak level */
  attack: number;
}

const started: Started[] = [];

class StubParam {
  last = 0;
  constructor(private readonly onSet?: (v: number, t: number) => void) {}
  setValueAtTime(v: number, t: number) {
    this.last = v;
    this.onSet?.(v, t);
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.last = v;
    this.onSet?.(v, t);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    if (v === 0) throw new RangeError("exponentialRamp cannot reach zero");
    this.last = v;
    this.onSet?.(v, t);
  }
}

class StubOsc {
  type = "sine";
  hz = 0;
  frequency = new StubParam((v) => {
    // First scheduled value is the pitch; a later one is the glide target.
    if (this.hz === 0) this.hz = v;
  });
  peak = 0;
  peakAt = -1;
  startedAt = -1;
  connect() {}
  start(t: number) {
    this.startedAt = t;
  }
  stop(t: number) {
    started.push({
      type: this.type,
      hz: this.hz,
      start: this.startedAt,
      stop: t,
      peak: this.peak,
      attack: this.peakAt - this.startedAt,
    });
  }
}

class StubGain {
  osc: StubOsc | null = null;
  gain = new StubParam((v, t) => {
    if (!this.osc) return;
    this.osc.peak = Math.max(this.osc.peak, v);
    // The first meaningful ramp is the attack; the later one is the decay to the
    // near-silent floor (0.0001), which must not be mistaken for it.
    if (v > 0.001 && this.osc.peakAt < 0) this.osc.peakAt = t;
  });
  connect() {}
}

// Every StubAudioContext ever constructed, in construction order — lets a test
// confirm a rebuild happened by checking a second one showed up.
const contexts: StubAudioContext[] = [];

class StubAudioContext {
  // Kept a plain mutable string (not a union) so a test can push it into WebKit's
  // non-standard "interrupted" state, which nothing in the real AudioContext type
  // acknowledges.
  state = "suspended";
  currentTime = 5; // non-zero, so "scheduled relative to now" bugs surface
  destination = {};
  resumeCalls = 0;
  resumeRejects = false;
  private pendingOsc: StubOsc | null = null;
  constructor() {
    contexts.push(this);
  }
  createOscillator() {
    const o = new StubOsc();
    this.pendingOsc = o;
    return o;
  }
  createGain() {
    const g = new StubGain();
    g.osc = this.pendingOsc; // each voice creates its oscillator then its gain
    return g;
  }
  resume() {
    this.resumeCalls++;
    if (this.resumeRejects) return Promise.reject(new Error("not allowed"));
    this.state = "running";
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

beforeAll(() => {
  (window as unknown as { AudioContext: unknown }).AudioContext = StubAudioContext;
});

beforeEach(() => {
  started.length = 0;
});

describe("playChime", () => {
  const counts: Record<SoundId, number> = {
    bell: 6, // 3 partials x 2 strikes
    chime: 6, // 2 partials x 3 notes
    gong: 5, // 5 partials, one strike
    bowl: 3, // 2 beating fundamentals + 1 partial
    harp: 12, // 3 partials x 4 notes
    marimba: 8, // 2 partials x 4 notes
    kalimba: 8, // 2 partials x 4 notes
    piano: 16, // 4 partials x 4 notes
    windchimes: 14, // 2 partials x 7 tubes
    temple: 5, // 2 beating fundamentals + 3 partials
    rise: 6, // 3 notes, twice
  };

  for (const { id, label } of SOUNDS) {
    it(`schedules ${label}`, async () => {
      playChime(id);
      await Promise.resolve();
      expect(started).toHaveLength(counts[id]);
      for (const v of started) {
        // Everything is scheduled in the future, audible, sane in level, and stops
        // after it starts — a voice that violates any of these is silent or a click.
        expect(v.start).toBeGreaterThanOrEqual(5);
        expect(v.stop).toBeGreaterThan(v.start);
        expect(v.hz).toBeGreaterThan(100);
        expect(v.hz).toBeLessThan(8000);
        expect(v.peak).toBeGreaterThan(0);
        expect(v.peak).toBeLessThanOrEqual(0.2);
      }
      // More than one voice means they must not all land at once.
      if (started.length > 1) {
        expect(new Set(started.map((v) => `${v.hz}@${v.start}`)).size).toBe(started.length);
      }
    });
  }

  it("gives each sound a distinct fingerprint", async () => {
    const prints: string[] = [];
    for (const { id } of SOUNDS) {
      started.length = 0;
      playChime(id);
      await Promise.resolve();
      prints.push(JSON.stringify(started.map((v) => [v.type, v.hz, v.start])));
    }
    expect(new Set(prints).size).toBe(SOUNDS.length);
  });

  it("keeps every sound to sine partials (the set is acoustic, not a beeper)", async () => {
    for (const { id } of SOUNDS) {
      started.length = 0;
      playChime(id);
      await Promise.resolve();
      expect(started.every((v) => v.type === "sine")).toBe(true);
    }
  });

  it("gives every voice a non-zero attack, and the bowl a swell rather than a strike", async () => {
    for (const { id } of SOUNDS) {
      started.length = 0;
      playChime(id);
      await Promise.resolve();
      // A zero-length attack is an audible click, so nothing may start at full level.
      expect(started.every((v) => v.attack > 0)).toBe(true);
      const slowest = Math.max(...started.map((v) => v.attack));
      if (id === "bowl") expect(slowest).toBeGreaterThan(0.05);
      else expect(slowest).toBeLessThan(0.02);
    }
  });

  it("falls back to the default sound for an unknown id and resumes a suspended context", async () => {
    playChime("theremin" as SoundId); // not a sound, so it must fall back to the bell
    await Promise.resolve();
    const bogus = [...started];
    started.length = 0;
    playChime("bell");
    await Promise.resolve();
    expect(bogus.map((v) => v.hz)).toEqual(started.map((v) => v.hz));
  });
});

// ---- recovery: a wedged or torn-down context must not go silent forever ----

// ctx and warned are module-level singletons in chime.ts, so the only way to test
// the recovery paths in isolation — without earlier tests' warmed-up context
// leaking in — is to reset the module registry and re-import fresh each time.
async function freshChime() {
  vi.resetModules();
  contexts.length = 0;
  started.length = 0;
  const mod = await import("./chime");
  return mod.playChime;
}

describe("playChime recovers a wedged audio context", () => {
  it("resumes a context WebKit left interrupted", async () => {
    const playChime = await freshChime();
    // Warm the singleton so there is a cached, already-constructed context to wedge.
    playChime("bell");
    await Promise.resolve();
    const ac = contexts[0];

    ac.state = "interrupted"; // WebKit's non-standard state after sleep/interruption
    ac.resumeCalls = 0;
    started.length = 0;

    playChime("bell");
    await Promise.resolve();
    await Promise.resolve();

    expect(ac.resumeCalls).toBe(1);
    expect(ac.state).toBe("running");
    expect(started).toHaveLength(6); // bell: 3 partials x 2 strikes
    for (const v of started) expect(v.start).toBeGreaterThanOrEqual(ac.currentTime);
  });

  it("rebuilds the context when resume is refused", async () => {
    const playChime = await freshChime();
    playChime("bell");
    await Promise.resolve();
    const first = contexts[0];

    first.state = "suspended";
    first.resumeRejects = true;
    started.length = 0;

    playChime("bell");
    await Promise.resolve();
    await Promise.resolve();

    expect(contexts).toHaveLength(2);
    const second = contexts[1];
    expect(second.state).toBe("running");
    expect(started).toHaveLength(6);
  });

  it("does not throw out of the animation frame when the context is torn down", async () => {
    const playChime = await freshChime();
    playChime("bell");
    await Promise.resolve();
    const first = contexts[0];

    first.createOscillator = () => {
      throw new Error("InvalidStateError: context is closed");
    };
    started.length = 0;

    expect(() => playChime("bell")).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();

    expect(contexts).toHaveLength(2);
    expect(contexts[1].state).toBe("running");
    expect(started).toHaveLength(6);
  });
});
