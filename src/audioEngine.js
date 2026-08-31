// Browser-only playback engine for the Phase 0 spike. This is the ONLY file
// in the project that imports @strudel/webaudio / touches an AudioContext --
// deliberately kept separate from validate.js / strudelSetup.js so that
// Phase 0 question (3) ("evaluated and queryArc'd WITHOUT routing to audio
// output") is structurally true, not just true by accident.

import {
  samples,
  initAudioOnFirstClick,
  webaudioRepl,
  soundMap,
  registerSynthSounds,
} from '@strudel/webaudio';
import { validatePattern } from './validate.js';
import { extractSoundNames, checkSoundNames } from './soundCheck.js';
import { setupStrudelCore } from './strudelSetup.js';
import { bpmToCps } from './patterns.js';

// Attached at module load time, NOT inside a click handler. initAudioOnFirstClick()
// (superdough) waits for the next `mousedown` anywhere on `document` and then
// initializes the AudioContext + AudioWorklets. If it were called lazily from
// inside a button's own click handler, the mousedown for that very click
// would already have fired by the time the handler ran (mousedown -> mouseup
// -> click), so the freshly-attached listener would silently wait for a
// SECOND click before ever resolving. Attaching it up front means the
// user's first real gesture satisfies it.
const audioUnlocked = initAudioOnFirstClick();

let replInstance;
let sampleLoadPromise;

/**
 * Lazily creates (and memoizes) the webaudio repl: unlocks the AudioContext
 * behind the first user gesture, loads a real drum-sample bank so `bank()`
 * names like "RolandTR909" / "RolandTR808" resolve to actual samples, then
 * constructs the repl. Safe to call multiple times; only does the work once.
 */
export async function getRepl(log) {
  if (replInstance) return replInstance;

  await setupStrudelCore();

  log?.('waiting for a click to unlock the AudioContext...');
  await audioUnlocked;
  log?.('AudioContext unlocked.');

  if (!sampleLoadPromise) {
    log?.('loading drum samples (github:tidalcycles/dirt-samples)...');
    sampleLoadPromise = samples('github:tidalcycles/dirt-samples');
  }
  await sampleLoadPromise;
  log?.('samples loaded.');

  // registerSynthSounds() (Task 1 of the trance retarget, PLAN.md §2) adds the
  // oscillator-backed sounds -- sawtooth/square/triangle/sine/supersaw/etc -- that a real synth
  // lead needs. This is the BROWSER half of that call; server/app.js does the equivalent for
  // server-side stage-2 validation. Without this call here, patterns using `leadSound:
  // 'supersaw'` etc. would validate fine server-side but render silently in the browser, because
  // this repl's own registry never got the oscillators registered into it.
  registerSynthSounds();
  log?.('synth sounds registered.');

  replInstance = webaudioRepl({
    onEvalError: (err) => log?.(`[eval error] ${err?.message ?? err}`),
  });
  return replInstance;
}

/**
 * Resolves and fires `onBoundary` once the scheduler crosses the next
 * integer cycle ("bar", under this project's 1-cycle-per-bar convention).
 *
 * Precision note (see PHASE0-FINDINGS.md for the full writeup): this uses a
 * plain `setTimeout`, not a sample-accurate audio callback. That is
 * intentional, not a shortcut -- Strudel's actual audio-timing precision is
 * handled downstream by Cyclist's own lookahead scheduler (every tick
 * queries a window of upcoming cycle-time and schedules Web Audio events
 * against AudioContext.currentTime, independent of when the JS that
 * triggered the query ran). What matters for a clean swap is only that this
 * callback fires *before* Cyclist's next lookahead tick queries across the
 * boundary -- not that it fires at a precise audio-sample instant itself.
 * `setPattern`/`evaluate` in @strudel/core do NOT queue the swap for the
 * next boundary on their own (confirmed by reading the Cyclist class --
 * `setPattern` just reassigns `this.pattern` synchronously); this function
 * is what supplies that queuing behavior.
 */
export function runAtNextBarBoundary(repl, onBoundary, log) {
  const scheduler = repl.scheduler;
  const now = scheduler.now();
  const cps = scheduler.cps;
  const target = Math.ceil(now + 1e-6); // next integer cycle strictly after now
  const cyclesUntil = target - now;
  const msUntil = (cyclesUntil / cps) * 1000;
  log?.(
    `now=cycle ${now.toFixed(4)} cps=${cps.toFixed(4)} -> targeting next bar at cycle ${target} in ${msUntil.toFixed(0)}ms`,
  );
  setTimeout(() => {
    const actualNow = scheduler.now();
    log?.(`firing swap at cycle ${actualNow.toFixed(4)} (target was ${target})`);
    onBoundary(actualNow, target);
  }, msUntil);
}

/**
 * Ramps the scheduler's global cps linearly from `fromCps` to `toCps` over
 * `durationMs`, by calling `repl.setCps()` repeatedly on a timer.
 *
 * IMPORTANT (see PHASE0-FINDINGS.md): Strudel/Cyclist has no built-in "ramp
 * cps" primitive. `setCps()` is a discrete assignment (`this.cps = value`
 * inside the Cyclist class). What makes a *sequence* of these calls read as
 * a glide rather than a jump is Cyclist's own bookkeeping
 * (`num_ticks_since_cps_change` / `num_cycles_at_cps_change` /
 * `seconds_at_cps_change`, node_modules/@strudel/core/dist/index.mjs around
 * line 2987-3044): each `setCps()` call becomes a new anchor point for
 * cycle-position math computed from elapsed wall-clock time, not a
 * retroactive rewrite of cycles already committed to. So calling it
 * frequently (every ~30ms) with a small delta each time approximates a ramp
 * closely enough to be perceptually smooth -- but it is still N discrete
 * steps under the hood, not a native continuous ramp. This is the strategy
 * to judge for Phase 0 question (2), and its main limitation: it is an
 * approximation, not a guarantee.
 */
export function rampCps(repl, fromCps, toCps, durationMs, { stepMs = 30, log } = {}) {
  return new Promise((resolve) => {
    const start = performance.now();
    function tick() {
      const elapsed = performance.now() - start;
      const t = Math.min(1, elapsed / durationMs);
      const value = fromCps + (toCps - fromCps) * t;
      repl.setCps(value);
      if (t < 1) {
        setTimeout(tick, stepMs);
      } else {
        log?.(`cps ramp complete: ${fromCps.toFixed(4)} -> ${toCps.toFixed(4)}`);
        resolve();
      }
    }
    tick();
  });
}

export { bpmToCps };

/**
 * PHASE 0 DIAGNOSTIC (added by Opus while debugging "I don't hear anything").
 *
 * Silence has two indistinguishable-by-ear causes: the audio graph never
 * started, or it started fine and every sample lookup missed. This tells them
 * apart by resolving the names the patterns ACTUALLY request -- derived from
 * the patterns via queryArc, not hardcoded -- against the live registry.
 *
 * The extract+resolve step here is the prototype of the validation gate
 * PLAN.md section 5 is missing; see soundCheck.js for why it matters.
 */
export async function diagnoseSounds(log, patterns) {
  let all = [];
  try {
    const m = typeof soundMap?.get === 'function' ? soundMap.get() : soundMap;
    all = Object.keys(m ?? {});
  } catch (err) {
    log?.(`[diag] could not read soundMap: ${err?.message ?? err}`);
  }
  log?.(`[diag] registered sounds: ${all.length}`);
  if (!all.length) {
    log?.('[diag] ===> No sounds registered at all: the sample fetch itself');
    log?.('[diag]      failed (network/CORS). Check the Network tab.');
    return { ok: false };
  }

  let allOk = true;
  for (const { label, code } of patterns) {
    const res = await validatePattern(code);
    if (!res.ok) {
      allOk = false;
      log?.(`[diag] ${label}: PATTERN INVALID (${res.reason})`);
      continue;
    }
    const names = extractSoundNames(res.pattern);
    const { missing } = checkSoundNames(names);
    if (missing.length) {
      allOk = false;
      log?.(`[diag] ${label}: requests [${names.join(', ')}] -> MISSING: ${missing.join(', ')}`);
    } else {
      log?.(`[diag] ${label}: requests [${names.join(', ')}] -> all resolve OK`);
    }
  }

  log?.(allOk
    ? '[diag] ===> All sample names resolve. If still silent, the problem is audio output/device.'
    : '[diag] ===> Unresolvable sample names remain: questions 1 and 2 are NOT answerable yet.');
  return { ok: allOk };
}
