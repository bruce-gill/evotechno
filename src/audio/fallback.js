// One skeletal, deterministic Strudel pattern template per `style` gene value.
//
// This is a seatbelt (PLAN.md "Decisions made by Opus without asking"), not a second
// generative engine: every template is a small hand-authored `stack(...)` shaped by the
// genome's numeric/categorical genes through plain branching and interpolation, never by
// randomness or by calling out to the LLM. Two jobs:
//   1. The retry ladder's last resort (src/... consumed by server/anthropic.js) when the LLM
//      fails validation twice and no memoised code exists for this genome hash.
//   2. The few-shot examples baked into the cached LLM prompt (src/llm/prompt.js) — showing
//      the model concrete, valid, dirt-samples-safe patterns for every style up front is cheap
//      prevention against the sample-naming trap described in PLAN.md §1.2.
//
// Retargeted to trance/EDM genome v2 (PLAN.md §2, 2026-08-28). Two genome changes ripple through
// every template here:
//   - `drumBank` -> `leadSound`: there is now a real lead/chord layer in every template (there
//     wasn't one in most of the old techno templates), voiced with `leadSound`. Four of its five
//     values (`supersaw`/`saw`/`square`/`triangle`) are SYNTH names from `registerSynthSounds()`
//     (Task 1 of this retarget — see server/app.js / src/audioEngine.js), not `dirt-samples`
//     sample names; `pluck` is a genuine `dirt-samples` sample. Both kinds resolve through the
//     same `soundMap` / stage-2 check, so no special-casing is needed here.
//   - `grit` -> `brightness`: the space/grit tail below is now a space/brightness tail. `space`
//     still drives `.room()`/`.delay()` on the drum stack; `brightness` now drives `.lpf()` (a
//     filter cutoff, in Hz) on the lead/chord layer instead of `.distort()`/`.crush()` on the
//     drums. This is a deliberate genre change (PLAN.md §2: "trance wants filter movement, not
//     distortion"), not just a rename.
//
// SAMPLE NAMES: every drum/bass name used below was confirmed present in the live `dirt-samples`
// registry (see PHASE0-FINDINGS.md / soundCheck.js) — flat names, no `.bank(...)` prefix
// anywhere in this file. That is not a style choice, it is the fix for the exact silent-failure
// trap PLAN.md §1.2 documents: `.bank("RolandTR909")` resolves to "RolandTR909_bd", which does
// not exist in this pack, and produces silence with no thrown error.
//
// FOUR-ON-THE-FLOOR (PLAN.md Task 3): every template's kick is a literal `s("bd*4")` — a kick on
// all four beats, every bar — except `dreamy`, the one style deliberately voiced as the
// chill/ambient-trance end of the spectrum with a sparser half-time kick. These templates double
// as the prompt's few-shot examples, so this is also where the model first sees what "the beat is
// sacred" and "four-on-the-floor, literally" mean in code, not just in prose.
//
// Must bundle for the browser (no Node builtins) — this module only ever returns plain
// strings, so that's true by construction. Verify with:
//   npx esbuild src/audio/fallback.js --bundle --platform=browser --outfile=/dev/null

import { GENES } from '../genome/schema.js';
import { sanitizePattern } from './sanitize.js';

/** Clamp to [0,1], defaulting missing/NaN values to 0.5 (a neutral middle). */
function clamp01(x) {
  if (typeof x !== 'number' || !isFinite(x)) return 0.5;
  return Math.max(0, Math.min(1, x));
}

/** Round to 2 decimal places for compact, deterministic code output. */
function r2(x) {
  return Math.round(x * 100) / 100;
}

// Chord/bass interval sets per harmonicMood, as small hand-picked deterministic sets (not a real
// scale engine — that's the LLM's job when it's rendering, not the fallback's). Matches the
// interval sets documented in src/llm/prompt.js's gene notes: `harmonic-minor` includes the
// raised 7th (11) and `lydian` the raised 4th (6), the two new moods' characteristic tones.
// Registers. `note()` is ABSOLUTE MIDI and 36 (C3) is the zero point for BOTH kinds of sound:
// an oscillator sounds the number directly (36 -> 65.4 Hz), and a sample is repitched by
// `note - 36` semitones (superdough/util.mjs `getCommonSampleInfo`). The interval sets below are
// therefore written as intervals and added to a register root -- writing them raw, as `0 3 5 7`,
// puts an oscillator at 9-12 Hz and drops a sample ~33 semitones. Both are inaudible.
//
// This was a real bug, not a hypothetical: every pitched layer in the project was silent. It hid
// because `0` is FALSY, so superdough's `note || 36` fallback sounded the root correctly while
// every other note in the same line vanished -- so it read as "thin", not as "broken".
const BASS_ROOT = 36; // C3
const CHORD_ROOT = 48; // C4
const MELODY_ROOT = 72; // C6 -- an octave above the chord layer so the hook is not masked

const CHORD_INTERVALS_BY_MOOD = {
  minor: [0, 3, 7, 10],
  'harmonic-minor': [0, 3, 7, 11],
  dorian: [0, 2, 7, 9],
  lydian: [0, 4, 7, 11],
};

const BASS_INTERVALS_BY_MOOD = {
  minor: [0, 3, 5, 7],
  'harmonic-minor': [0, 3, 7, 8],
  dorian: [0, 2, 3, 7],
  lydian: [0, 4, 7, 11],
};

/** Interval set for `harmonicMood`, transposed to `root` and rendered as MIDI numbers. */
function atRoot(intervals, root) {
  return intervals.map((i) => i + root);
}

// Four chord ROOTS per mood, as semitone offsets from the tonic -- the progression the chord
// layer walks through over the section. Every one of these moves: a chord layer that alternates
// one voicing with itself is a drone, and over ~32 bars it is the single most boring thing the
// renderer can emit. These templates double as the prompt's few-shot examples, so a static one
// here teaches the model to write static ones too (test/structure.test.js pins this).
//
// i-VI-III-VII and its relatives are the backbone of the genre; each mood gets a progression
// that shows off its characteristic degree.
const PROGRESSION_BY_MOOD = {
  minor: [0, 8, 3, 10], // i - VI - III - VII, the classic trance turnaround
  'harmonic-minor': [0, 8, 3, 7], // i - VI - III - V, the raised 7th lands in the V
  dorian: [0, 5, 10, 3], // i - IV - VII - III, the natural 6th colours the IV
  lydian: [0, 7, 2, 4], // I - V - II - III, the II is where the raised 4th sits
};

/**
 * The chord layer's mini-notation: one chord per cycle via `<...>`, each chord the mood's
 * interval set transposed to that step's root, voiced in the chord register as absolute MIDI.
 */
function chordToneText(harmonicMood) {
  const tones = CHORD_INTERVALS_BY_MOOD[harmonicMood] ?? CHORD_INTERVALS_BY_MOOD.minor;
  const roots = PROGRESSION_BY_MOOD[harmonicMood] ?? PROGRESSION_BY_MOOD.minor;
  return roots.map((r) => `[${atRoot(tones, CHORD_ROOT + r).join(',')}]`).join(' ');
}

function bassNoteText(harmonicMood) {
  const tones = BASS_INTERVALS_BY_MOOD[harmonicMood] ?? BASS_INTERVALS_BY_MOOD.minor;
  return atRoot(tones, BASS_ROOT).join(' ');
}

/**
 * A bass layer selected by `bassCharacter`, or `null` if the character is "none".
 * Returns a pattern-code fragment (a full chained expression), not a partial.
 */
function bassLayer(genome) {
  const { bassCharacter, harmonicMood, brightness } = genome;
  const b = clamp01(brightness);
  if (bassCharacter === 'none') return null;

  const notes = bassNoteText(harmonicMood);
  const [root, second] = notes.split(' ');

  if (bassCharacter === 'rolling-16th') {
    // A continuous rolling bassline — the classic trance rolling bass. Filter cutoff (Hz) rides
    // `brightness`, not distortion.
    return `note("${notes}*2").sound("jvbass").lpf(${400 + Math.round(b * 1400)}).gain(0.7)`;
  }
  if (bassCharacter === 'sub-drone') {
    return `note("<${BASS_ROOT} ${BASS_ROOT + 3}>/2").sound("bass0").gain(0.65).lpf(500)`;
  }
  if (bassCharacter === 'offbeat-stab') {
    return `note("~ ${root} ~ ${second}").sound("bass1").gain(0.7)`;
  }
  // Unknown bassCharacter (shouldn't happen if the genome validated) — fall back to sub-drone.
  return `note("<${BASS_ROOT} ${BASS_ROOT + 3}>/2").sound("bass0").gain(0.6)`;
}

/**
 * The lead/chord layer, voiced with `leadSound` (Task 1: `supersaw`/`saw`/`square`/`triangle`
 * are synth names from `registerSynthSounds()`; `pluck` is a `dirt-samples` sample — both resolve
 * the same way). `brightness` drives `.lpf()` cutoff (Hz), never distortion (PLAN.md §2).
 */
function leadLayer(genome, { gain = 0.4 } = {}) {
  const { leadSound, harmonicMood, brightness } = genome;
  const b = clamp01(brightness);
  const chord = chordToneText(harmonicMood);
  const cutoff = 300 + Math.round(b * 3700); // 300..4000 Hz
  return `note("<${chord}>").sound("${leadSound}").lpf(${cutoff}).gain(${r2(gain)})`;
}

/** `space` (room/delay) tail applied to the drum stack. `brightness` no longer touches drums. */
function spaceTail(genome) {
  const space = clamp01(genome.space);
  const parts = [];
  if (space > 0.02) parts.push(`.room(${r2(space)})`);
  if (space > 0.3) parts.push(`.delay(${r2(space * 0.5)})`);
  return parts.join('');
}

/** The four-on-the-floor kick, per PLAN.md Task 3 — literal on every style except `dreamy`. */
function kickPattern(style) {
  return style === 'dreamy' ? 'bd ~ ~ ~ bd ~ ~ ~' : 'bd*4';
}

export const FALLBACK_TEMPLATES = {
  // 1. uplifting — soaring supersaw lead, rolling bass, four-on-the-floor, minor key.
  uplifting: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*4, ~ 808oh ~ 808oh' : 'hh*4';
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(0.95),
  s("${hats}").gain(0.3),
  s("~ cp ~ cp").gain(0.5)
)${spaceTail(genome)}`;
    const lead = leadLayer(genome, { gain: 0.45 });
    const bass = bassLayer(genome);
    return bass
      ? `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`
      : `stack(\n  ${drums},\n  ${lead}\n)`;
  },

  // 2. progressive — hypnotic groove, offbeat chord stabs, plucky lead, dorian.
  progressive: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*8' : 'hh*4';
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(0.9),
  s("${hats}").gain(0.25),
  s("~ rs ~ rs ~ rs ~ rs").gain(0.35)
)${spaceTail(genome)}`;
    const lead = leadLayer(genome, { gain: 0.4 });
    const bass = bassLayer(genome);
    return bass
      ? `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`
      : `stack(\n  ${drums},\n  ${lead}\n)`;
  },

  // 3. psy — fast, dry, busy; harmonic-minor for the Eastern-tinged flavour.
  psy: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.6 ? 'hh*16' : 'hh*8';
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(0.95),
  s("${hats}").gain(0.3),
  s("~ perc ~ perc").gain(0.4)
)${spaceTail(genome)}`;
    const lead = leadLayer(genome, { gain: 0.4 });
    const bass = bassLayer(genome) ?? `note("${BASS_ROOT} ${BASS_ROOT + 3} ${BASS_ROOT + 7} ${BASS_ROOT + 8}*2").sound("jvbass").lpf(1200).gain(0.7)`;
    return `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`;
  },

  // 4. tech-trance — techno/trance hybrid: driving sub-drone bass, plain saw lead, dry space.
  'tech-trance': (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*8' : 'hh*4';
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(0.95),
  s("${hats}").gain(0.3),
  s("~ cp ~ cp").gain(0.45)
)${spaceTail(genome)}`;
    const lead = leadLayer(genome, { gain: 0.35 });
    const bass = bassLayer(genome);
    return bass
      ? `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`
      : `stack(\n  ${drums},\n  ${lead}\n)`;
  },

  // 5. anthem — hands-in-the-air peak-time moment: big supersaw stabs, minor, the most wash.
  anthem: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*4, ~ 808oh ~ 808oh' : 'hh*4';
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(0.95),
  s("${hats}").gain(0.3),
  s("~ cp ~ cp").gain(0.55)
)${spaceTail(genome)}`;
    const lead = leadLayer(genome, { gain: 0.5 });
    const bass = bassLayer(genome);
    return bass
      ? `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`
      : `stack(\n  ${drums},\n  ${lead}\n)`;
  },

  // 6. deep — mellow and warm: sparse density, soft filter, still four-on-the-floor but gentle.
  deep: (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.5 ? 'hh*4' : '~ hh ~ hh';
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(0.75),
  s("${hats}").gain(0.2),
  s("~ ~ rs ~").gain(0.3)
)${spaceTail(genome)}`;
    const lead = leadLayer(genome, { gain: 0.35 });
    const bass = bassLayer(genome);
    return bass
      ? `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`
      : `stack(\n  ${drums},\n  ${lead}\n)`;
  },

  // 7. hard-dance — the hardest, fastest style: full-density rolling bass, harsh saw lead.
  'hard-dance': (genome) => {
    const density = clamp01(genome.density);
    const hats = density > 0.6 ? 'hh*16' : 'hh*8';
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(1),
  s("${hats}").gain(0.35),
  s("~ cp ~ cp").gain(0.6)
)${spaceTail(genome)}`;
    const lead = leadLayer(genome, { gain: 0.45 });
    const bass = bassLayer(genome) ?? `note("${BASS_ROOT} ${BASS_ROOT + 3} ${BASS_ROOT + 5} ${BASS_ROOT + 7}*2").sound("jvbass").lpf(2000).gain(0.75)`;
    return `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)`;
  },

  // 8. dreamy — chill/ambient-trance: the one style with a sparser (not literal 4-on-the-floor)
  // kick per PLAN.md Task 3, no bass layer, the airy lydian mode, and the most reverb wash.
  dreamy: (genome) => {
    const space = Math.max(0.4, clamp01(genome.space));
    const drums = `stack(
  s("${kickPattern(genome.style)}").gain(0.5),
  s("~ ~ ~ ~ ~ ~ rs ~").gain(0.2)
).room(${r2(space)}).delay(${r2(space * 0.6)})`;
    const lead = leadLayer({ ...genome, harmonicMood: 'lydian' }, { gain: 0.4 });
    const bass = genome.bassCharacter === 'none' ? null : bassLayer(genome);
    return bass ? `stack(\n  ${drums},\n  ${lead},\n  ${bass}\n)` : `stack(\n  ${drums},\n  ${lead}\n)`;
  },
};

// Fail loudly at import time if the template set and the genome's style enum ever drift apart —
// cheaper than discovering it via a missing-key runtime error mid-retry-ladder.
const templateStyles = Object.keys(FALLBACK_TEMPLATES).sort();
const geneStyles = [...GENES.style.values].sort();
if (templateStyles.length !== geneStyles.length || templateStyles.some((s, i) => s !== geneStyles[i])) {
  throw new Error(
    `FALLBACK_TEMPLATES keys [${templateStyles.join(', ')}] do not match GENES.style.values [${geneStyles.join(', ')}]`,
  );
}

/**
 * Render the deterministic fallback pattern for a genome's style.
 * @param {object} genome
 * @returns {string} Strudel pattern code
 */
export function renderFallback(genome) {
  const templateFn = FALLBACK_TEMPLATES[genome.style];
  if (!templateFn) {
    throw new Error(`No fallback template for style "${genome.style}"`);
  }
  // Clamped for the same reason LLM output is: these templates map a 0..1 gene straight onto an
  // effect parameter, so space=1 yielded `.room(1)` — a reverb tail that rings past the section
  // boundary and smears the next section. The templates are also the few-shot examples in the
  // prompt, so unclamped values here actively taught the model to do the same thing.
  return sanitizePattern(templateFn(genome)).code;
}
