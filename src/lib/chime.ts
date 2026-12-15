// "Timer sound": the preference pair (on/off + which sound) and the sounds
// themselves — short tones played when the countdown reaches zero. Default OFF —
// a focus app shouldn't start making noise on an existing user's machine without
// them asking for it.
//
// The tones are synthesised with WebAudio rather than shipped as audio files: no
// binary assets, no media paths to whitelist in the Tauri CSP, and they work
// identically in the browser preview.
import { isDemo } from "./demo";

const KEY = "focusbox-chime";
const SOUND_KEY = "focusbox-chime-sound";

export type SoundId =
  | "bell"
  | "chime"
  | "gong"
  | "bowl"
  | "harp"
  | "marimba"
  | "kalimba"
  | "piano"
  | "windchimes"
  | "temple"
  | "rise";

export const DEFAULT_SOUND: SoundId = "bell";

/** One scheduled oscillator: when it starts (seconds after the sound begins), its
 * pitch, peak level and how long it takes to fade out. Every sound below is just a
 * list of these, which keeps the sounds declarative and the renderer in one place. */
interface Voice {
  delay: number;
  hz: number;
  /** peak gain, 0–1. Sines sit around 0.1; square waves need roughly half that. */
  level: number;
  /** seconds from attack to (near) silence */
  decay: number;
  /** seconds to reach peak level. The few-ms default reads as a strike; longer
   * values swell instead (the singing bowl). Never 0 — that clicks. */
  attack?: number;
  type?: OscillatorType;
  /** optional pitch glide target, reached at the end of the decay */
  bendTo?: number;
}

// A struck bell: partials at non-integer ratios (that stretch is what stops it
// reading as a plain beep), upper ones fading first, hit twice.
function bellStrike(delay: number, gain: number): Voice[] {
  return [
    { delay, hz: 880, level: 0.1 * gain, decay: 1.5 },
    { delay, hz: 1760, level: 0.04 * gain, decay: 0.9 },
    { delay, hz: 2428.8, level: 0.017 * gain, decay: 0.55 },
  ];
}

// Three rising notes, each a soft bell — a doorbell rather than an alarm.
function chimeNote(delay: number, hz: number): Voice[] {
  return [
    { delay, hz, level: 0.09, decay: 1.3 },
    { delay, hz: hz * 2, level: 0.025, decay: 0.7 },
  ];
}

// A plucked string: bright for an instant (the 2nd and 3rd partials go first),
// then just the fundamental ringing.
function harpNote(delay: number, hz: number): Voice[] {
  return [
    { delay, hz, level: 0.075, decay: 0.9, attack: 0.004 },
    { delay, hz: hz * 2, level: 0.02, decay: 0.45, attack: 0.004 },
    { delay, hz: hz * 3, level: 0.01, decay: 0.25, attack: 0.004 },
  ];
}

// A mallet on a wooden bar: the fundamental rings briefly, and a bright partial four
// times higher is gone almost at once, which is what reads as wood.
function marimbaNote(delay: number, hz: number): Voice[] {
  return [
    { delay, hz, level: 0.11, decay: 0.7, attack: 0.002 },
    { delay, hz: hz * 4, level: 0.025, decay: 0.09, attack: 0.002 },
  ];
}

// A thumb piano tine: clean fundamental, a short metallic overtone at about 5.4x.
function kalimbaNote(delay: number, hz: number): Voice[] {
  return [
    { delay, hz, level: 0.085, decay: 1.1, attack: 0.002 },
    { delay, hz: hz * 5.4, level: 0.02, decay: 0.12, attack: 0.002 },
  ];
}

// A piano string: harmonics that die away from the top down, so the note warms as it fades.
function pianoNote(delay: number, hz: number): Voice[] {
  return [
    { delay, hz, level: 0.055, decay: 2.4, attack: 0.004 },
    { delay, hz: hz * 2, level: 0.03, decay: 1.4, attack: 0.004 },
    { delay, hz: hz * 3, level: 0.012, decay: 0.7, attack: 0.004 },
    { delay, hz: hz * 4.02, level: 0.006, decay: 0.4, attack: 0.004 },
  ];
}

// One small tube of a wind chime: high, with a stretched second partial.
function tube(delay: number, hz: number, gain: number): Voice[] {
  return [
    { delay, hz, level: 0.045 * gain, decay: 1.9 },
    { delay, hz: hz * 2.76, level: 0.012 * gain, decay: 0.6 },
  ];
}

const VOICES: Record<SoundId, Voice[]> = {
  bell: [...bellStrike(0, 1), ...bellStrike(0.34, 0.75)],
  chime: [...chimeNote(0, 659.25), ...chimeNote(0.16, 880), ...chimeNote(0.32, 1108.73)],
  // Low and dark, with dense inharmonic partials over a long tail — the deep end
  // of the set, where the bell is the bright one.
  gong: [
    { delay: 0, hz: 130.81, level: 0.1, decay: 2.6, attack: 0.012 },
    { delay: 0, hz: 193.6, level: 0.05, decay: 2 },
    { delay: 0, hz: 278.6, level: 0.035, decay: 1.4 },
    { delay: 0, hz: 418.6, level: 0.022, decay: 0.9 },
    { delay: 0, hz: 561, level: 0.015, decay: 0.55 },
  ],
  // Singing bowl: no strike at all, just a swell. The two near-identical pitches
  // beat slowly against each other, which is the shimmer a real bowl has.
  bowl: [
    { delay: 0, hz: 440, level: 0.075, decay: 2.4, attack: 0.09 },
    { delay: 0, hz: 440.9, level: 0.075, decay: 2.4, attack: 0.09 },
    { delay: 0, hz: 1174.7, level: 0.02, decay: 1.2, attack: 0.05 },
  ],
  // A fast rolled arpeggio — the notes overlap, unlike the chime's spaced ding-dong.
  harp: [
    ...harpNote(0, 440),
    ...harpNote(0.075, 554.37),
    ...harpNote(0.15, 659.25),
    ...harpNote(0.225, 880),
  ],
  marimba: [
    ...marimbaNote(0, 523.25),
    ...marimbaNote(0.13, 659.25),
    ...marimbaNote(0.26, 783.99),
    ...marimbaNote(0.42, 1046.5),
  ],
  kalimba: [
    ...kalimbaNote(0, 880),
    ...kalimbaNote(0.18, 1108.73),
    ...kalimbaNote(0.36, 1318.51),
    ...kalimbaNote(0.62, 880),
  ],
  // A soft C major chord, the notes a hair apart like a hand on the keys.
  piano: [
    ...pianoNote(0, 261.63),
    ...pianoNote(0.02, 329.63),
    ...pianoNote(0.04, 392),
    ...pianoNote(0.06, 523.25),
  ],
  // Tubes knocking in the wind: a pentatonic set in an uneven order and timing.
  windchimes: [
    ...tube(0, 1568, 1),
    ...tube(0.21, 2093, 0.8),
    ...tube(0.37, 1760, 0.9),
    ...tube(0.66, 2637.02, 0.7),
    ...tube(0.83, 2349.32, 0.8),
    ...tube(1.15, 1568, 0.6),
    ...tube(1.32, 2093, 0.5),
  ],
  // A large temple bell: deep, with a slow beat between two close pitches and
  // stretched partials that fade long before the hum.
  temple: [
    { delay: 0, hz: 196, level: 0.08, decay: 3.6, attack: 0.008 },
    { delay: 0, hz: 197.3, level: 0.06, decay: 3.4, attack: 0.008 },
    { delay: 0, hz: 392.8, level: 0.03, decay: 2.2 },
    { delay: 0, hz: 571.5, level: 0.022, decay: 1.5 },
    { delay: 0, hz: 816.6, level: 0.012, decay: 0.9 },
  ],
  // The one that is hard to miss: a gentle three-note call, twice, in soft sine tones.
  rise: [
    { delay: 0, hz: 523.25, level: 0.07, decay: 0.45 },
    { delay: 0.17, hz: 659.25, level: 0.07, decay: 0.45 },
    { delay: 0.34, hz: 783.99, level: 0.07, decay: 0.7 },
    { delay: 1.05, hz: 523.25, level: 0.07, decay: 0.45 },
    { delay: 1.22, hz: 659.25, level: 0.07, decay: 0.45 },
    { delay: 1.39, hz: 783.99, level: 0.07, decay: 0.9 },
  ],
};

/** Exported for tests: every sound's voices. */
export const SOUND_VOICES = VOICES;

export const SOUNDS: { id: SoundId; label: string }[] = [
  { id: "bell", label: "Bell" },
  { id: "chime", label: "Chime" },
  { id: "gong", label: "Gong" },
  { id: "bowl", label: "Bowl" },
  { id: "harp", label: "Harp" },
  { id: "marimba", label: "Marimba" },
  { id: "kalimba", label: "Kalimba" },
  { id: "piano", label: "Piano" },
  { id: "windchimes", label: "Wind chimes" },
  { id: "temple", label: "Temple bell" },
  { id: "rise", label: "Rise" },
];

/** Falls back to the default for anything unrecognised — a stored value from a
 * newer build, a settings blob synced down from one, or one of the retired sounds
 * ("ping" / "marimba" / "digital"), which is how anyone who had picked one gets
 * moved to the bell. */
export function normalizeSoundId(value: unknown): SoundId {
  return SOUNDS.some((s) => s.id === value) ? (value as SoundId) : DEFAULT_SOUND;
}

// ---- preferences ----

export function getChime(): boolean {
  if (isDemo()) return false;
  return localStorage.getItem(KEY) === "1";
}

export function storeChime(enabled: boolean): void {
  if (isDemo()) return;
  localStorage.setItem(KEY, enabled ? "1" : "0");
}

export function getChimeSound(): SoundId {
  if (isDemo()) return DEFAULT_SOUND;
  return normalizeSoundId(localStorage.getItem(SOUND_KEY));
}

export function storeChimeSound(id: SoundId): void {
  if (isDemo()) return;
  localStorage.setItem(SOUND_KEY, id);
}

// ---- playback ----

type AudioCtor = typeof AudioContext;

let ctx: AudioContext | null = null;
let warned = false;

function newCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor: AudioCtor | undefined =
    window.AudioContext ?? (window as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function getCtx(): AudioContext | null {
  if (!ctx) ctx = newCtx();
  return ctx;
}

// WebKit caps how many AudioContexts a page may hold, so a context we're about to
// replace has to be closed, not just forgotten — otherwise a run of wedged contexts
// leaks until the browser refuses to hand out any more.
function dropCtx(ac: AudioContext): void {
  if (ctx === ac) ctx = null;
  try {
    void ac.close().catch(() => {});
  } catch {
    // Some engines can throw synchronously here too; either way the context is
    // done, so there's nothing left to clean up.
  }
}

// Without this, a wedged audio device is indistinguishable from a working one in
// devtools — playChime never throws, so silence is the only symptom.
function warnOnce(err: unknown): void {
  if (warned) return;
  warned = true;
  console.warn("Focusbox: timer sound could not be played.", err);
}

// A torn-down context throws InvalidStateError from createOscillator, and playChime
// is called from Timer's animation-frame callback, where an uncaught exception would
// take the frame with it. Catch it here so a dead context degrades to silence.
function trySchedule(ac: AudioContext, voices: Voice[]): boolean {
  try {
    schedule(ac, voices, ac.currentTime + 0.02);
    return true;
  } catch {
    return false;
  }
}

// resume() is specified to reject rather than throw on a closed context, but the
// whole point of the callers below is that playChime is called from an animation
// frame and must not throw, so don't take an engine's word for it.
function tryResume(ac: AudioContext): Promise<void> {
  try {
    return ac.resume();
  } catch (err) {
    return Promise.reject(err);
  }
}

// Last resort, called once a context has proven itself wedged or torn down: drop
// the cached context, build a fresh one, and play on that instead. This must never
// call itself and must never rebuild in a loop — a machine that can't produce a
// working context at all just falls silent rather than spinning.
function rebuildAndPlay(voices: Voice[], err?: unknown): void {
  if (ctx) dropCtx(ctx);
  const fresh = getCtx();
  if (!fresh) {
    warnOnce(err);
    return;
  }
  if (fresh.state === "running") {
    if (!trySchedule(fresh, voices)) warnOnce(err);
    return;
  }
  void tryResume(fresh).then(
    () => {
      if (!trySchedule(fresh, voices)) warnOnce(err);
    },
    (rejectErr: unknown) => warnOnce(rejectErr),
  );
}

// A small room, built once per context: two seconds of decaying stereo noise as the
// impulse, mixed in quietly. It is what turns bare sine tones into something that
// sounds like an instrument in a space. Null where convolution is unavailable.
const rooms = new WeakMap<AudioContext, AudioNode | null>();
function room(ac: AudioContext): AudioNode | null {
  if (rooms.has(ac)) return rooms.get(ac) ?? null;
  let node: AudioNode | null = null;
  try {
    const seconds = 2;
    const len = Math.floor(ac.sampleRate * seconds);
    const ir = ac.createBuffer(2, len, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    const conv = ac.createConvolver();
    conv.buffer = ir;
    const wet = ac.createGain();
    wet.gain.value = 0.28;
    conv.connect(wet);
    wet.connect(ac.destination);
    node = conv;
  } catch {
    node = null;
  }
  rooms.set(ac, node);
  return node;
}

function schedule(ac: AudioContext, voices: Voice[], t0: number) {
  const reverb = room(ac);
  for (const v of voices) {
    const at = t0 + v.delay;
    const osc = ac.createOscillator();
    osc.type = v.type ?? "sine";
    osc.frequency.setValueAtTime(v.hz, at);
    if (v.bendTo) osc.frequency.exponentialRampToValueAtTime(v.bendTo, at + v.decay);
    const g = ac.createGain();
    // Ramp up over a few ms instead of starting at full level: a hard start clicks.
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(v.level, at + (v.attack ?? 0.006));
    // exponentialRamp can't reach 0, so decay to a near-silent floor.
    g.gain.exponentialRampToValueAtTime(0.0001, at + v.decay);
    osc.connect(g);
    g.connect(ac.destination);
    if (reverb) g.connect(reverb);
    osc.start(at);
    osc.stop(at + v.decay + 0.05);
  }
}

/** Play a timer sound once. Safe to call anywhere — no-ops if WebAudio is missing. */
export function playChime(sound: SoundId = DEFAULT_SOUND): void {
  const voices = VOICES[normalizeSoundId(sound)];
  const ac = getCtx();
  if (!ac) return;
  // Notes booked onto a context that is not rendering are never heard, and nothing
  // ever comes back to play them later — so the context must be started BEFORE
  // anything is scheduled. "suspended" is not the only non-running state: WebKit on
  // Apple platforms also uses "interrupted" after the machine sleeps or another app
  // takes the audio session.
  if (ac.state === "running") {
    if (!trySchedule(ac, voices)) rebuildAndPlay(voices);
    return;
  }
  void tryResume(ac).then(
    () => {
      if (ac.state === "running") {
        if (!trySchedule(ac, voices)) rebuildAndPlay(voices);
      } else {
        rebuildAndPlay(voices);
      }
    },
    (err: unknown) => rebuildAndPlay(voices, err),
  );
}
